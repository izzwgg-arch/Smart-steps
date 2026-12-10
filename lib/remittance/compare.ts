/**
 * Puts remittance lines next to timesheet hours. Pure functions, shared by the
 * upload preview, a saved statement's page and the paid-vs-timesheets view.
 *
 * Everything is per child, service day and procedure code, in 15-minute units.
 * Dollars are never compared: invoice rates differ from what the insurance pays.
 */
import { countsAsPaid } from './parse'

export interface PaidLine {
  memberId: string
  memberName: string
  serviceDate: string
  code: string
  units: number
  paid: number
  status: string
  detail: string
}

export interface TimesheetRow {
  clientId: string
  day: string
  service: string
  source: 'REGULAR' | 'BCBA'
  units: number
}

export const CODE_LABELS: Record<string, string> = {
  '97151': 'Assessment / treatment planning',
  '97153': 'Direct therapy',
  '97155': 'Supervision',
  '97156': 'Parent training',
}

const CODE_SERVICES: Record<string, string[]> = {
  '97151': ['Assessment', 'TreatmentPlanning'],
  '97153': ['DirectCare'],
  '97155': ['Supervision'],
  '97156': ['ParentTraining'],
}

export function codeForService(service: string): string | null {
  return Object.keys(CODE_SERVICES).find((code) => CODE_SERVICES[code].includes(service)) ?? null
}

const round2 = (n: number) => Math.round(n * 100) / 100

/**
 * Timesheet units keyed "client|day|code". The same supervision hour is written
 * on both the BCBA's and the therapist's timesheet and billed once, so when
 * both have it only the BCBA's counts.
 */
export function timesheetUnitsByDay(rows: TimesheetRow[]): Map<string, number> {
  const bySource = new Map<string, { BCBA: number; REGULAR: number }>()
  for (const r of rows) {
    const code = codeForService(r.service)
    if (!code) continue
    const key = `${r.clientId}|${r.day}|${code}`
    const entry = bySource.get(key) ?? { BCBA: 0, REGULAR: 0 }
    entry[r.source] += r.units
    bySource.set(key, entry)
  }
  const out = new Map<string, number>()
  bySource.forEach((v, key) => {
    const supervision = key.endsWith('|97155')
    out.set(key, round2(supervision ? v.BCBA || v.REGULAR : v.BCBA + v.REGULAR))
  })
  return out
}

export type DayStatus = 'match' | 'not_paid' | 'denied' | 'paid_less' | 'paid_more' | 'no_timesheet'

export interface DayResult {
  day: string
  code: string
  paidUnits: number
  paidAmount: number
  timesheetUnits: number
  status: DayStatus
  /** What the insurance printed next to a denied line, when the day ended unpaid. */
  deniedReason: string | null
}

export interface DayPaid {
  memberId: string
  day: string
  code: string
  units: number
  amount: number
  deniedReason: string | null
}

/** Adds up lines per member, day and code; corrections cancel out. */
export function netPaidByDay(lines: PaidLine[]): DayPaid[] {
  const map = new Map<string, DayPaid>()
  for (const l of lines) {
    if (!l.code) continue
    const key = `${l.memberId}|${l.serviceDate}|${l.code}`
    let day = map.get(key)
    if (!day) {
      day = { memberId: l.memberId, day: l.serviceDate, code: l.code, units: 0, amount: 0, deniedReason: null }
      map.set(key, day)
    }
    if (countsAsPaid(l.status)) {
      day.units += l.units
      day.amount += l.paid
    } else if (l.status === 'DENY') {
      day.deniedReason = l.detail || 'Denied'
    }
  }
  // Below zero means the claim being reversed is on a statement that was never
  // uploaded; nothing is paid for that day either way.
  return Array.from(map.values()).map((d) => ({
    ...d,
    units: Math.max(0, round2(d.units)),
    amount: Math.max(0, round2(d.amount)),
  }))
}

export function dayStatus(paid: number, timesheet: number, denied: boolean): DayStatus {
  if (paid === 0) return denied ? 'denied' : 'not_paid'
  if (timesheet === 0) return 'no_timesheet'
  if (paid === timesheet) return 'match'
  return paid < timesheet ? 'paid_less' : 'paid_more'
}

/**
 * One child's days. With `withUnpaid`, timesheet days that no line covers are
 * listed too, as not paid.
 */
export function compareChild(
  clientId: string,
  paidDays: DayPaid[],
  timesheet: Map<string, number>,
  withUnpaid: boolean
): DayResult[] {
  const results = new Map<string, DayResult>()
  const merged = new Map<string, { units: number; amount: number; deniedReason: string | null }>()
  for (const p of paidDays) {
    // A child can have had more than one insurance ID.
    const key = `${p.day}|${p.code}`
    const m = merged.get(key) ?? { units: 0, amount: 0, deniedReason: null }
    m.units += p.units
    m.amount += p.amount
    m.deniedReason = p.deniedReason ?? m.deniedReason
    merged.set(key, m)
  }
  merged.forEach((p, key) => {
    const [day, code] = key.split('|')
    const ts = timesheet.get(`${clientId}|${key}`) ?? 0
    const status = dayStatus(p.units, ts, !!p.deniedReason)
    results.set(key, {
      day,
      code,
      paidUnits: round2(p.units),
      paidAmount: round2(p.amount),
      timesheetUnits: ts,
      status,
      deniedReason: status === 'denied' ? p.deniedReason : null,
    })
  })
  if (withUnpaid) {
    timesheet.forEach((units, full) => {
      const [c, day, code] = full.split('|')
      const key = `${day}|${code}`
      if (c !== clientId || units === 0 || results.has(key)) return
      results.set(key, {
        day,
        code,
        paidUnits: 0,
        paidAmount: 0,
        timesheetUnits: units,
        status: 'not_paid',
        deniedReason: null,
      })
    })
  }
  return Array.from(results.values()).sort((a, b) => a.day.localeCompare(b.day) || a.code.localeCompare(b.code))
}

/**
 * Which child an insurance ID most likely is. Medicaid prints only a last name,
 * and two children can share one, so the days decide: the child whose
 * timesheets have the same units on the same days. MVP prints the full name.
 * A person always confirms.
 */
export function suggestClient(
  memberName: string,
  paidDays: DayPaid[],
  timesheet: Map<string, number>,
  clients: { id: string; name: string }[]
): { clientId: string; matchedDays: number; totalDays: number } | null {
  const days = paidDays.filter((d) => d.units > 0)
  const words = memberName.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const scored = clients
    .map((c) => ({
      id: c.id,
      hits: days.filter((d) => timesheet.get(`${c.id}|${d.day}|${d.code}`) === d.units).length,
      named: words.length > 0 && words.every((w) => c.name.toLowerCase().split(/\s+/).includes(w)),
    }))
    .sort((a, b) => b.hits - a.hits || Number(b.named) - Number(a.named))
  const [best, second] = scored
  if (!best) return null

  const result = { clientId: best.id, matchedDays: best.hits, totalDays: days.length }
  const clearlyAhead = !second || best.hits > second.hits
  if (best.hits >= 3 && best.hits >= days.length * 0.6 && clearlyAhead) return result

  const named = scored.filter((s) => s.named)
  if (named.length === 1) {
    return { clientId: named[0].id, matchedDays: named[0].hits, totalDays: days.length }
  }
  if (named.length > 1 && named[0].hits > 0 && named[0].hits > named[1].hits) {
    return { clientId: named[0].id, matchedDays: named[0].hits, totalDays: days.length }
  }
  return null
}
