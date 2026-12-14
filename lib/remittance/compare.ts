/**
 * Puts remittance lines next to timesheet hours. Pure functions, shared by the
 * upload preview, a saved statement's page and the paid-vs-timesheets view.
 *
 * Everything is per child, service day and procedure code, in 15-minute units.
 * Dollars are never compared: invoice rates differ from what the insurance pays.
 */
import { countSupervisionOnce } from '../supervisionOnce'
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

/** Timesheet units keyed "client|day|code", supervision counted once. */
export function timesheetUnitsByDay(rows: TimesheetRow[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const r of countSupervisionOnce(rows, (r) => ({ ...r, amount: r.units }))) {
    const code = codeForService(r.service)
    if (!code) continue
    const key = `${r.clientId}|${r.day}|${code}`
    out.set(key, round2((out.get(key) ?? 0) + r.units))
  }
  return out
}

export type DayStatus =
  | 'match'
  | 'not_paid'
  | 'denied'
  | 'paid_less'
  | 'paid_more'
  | 'no_timesheet'
  /** Paid on one date, timesheet on a nearby one: see `pairedDay`. */
  | 'date_differs'

export interface DayResult {
  day: string
  code: string
  paidUnits: number
  paidAmount: number
  timesheetUnits: number
  status: DayStatus
  /** What the insurance printed next to a denied line, when the day ended unpaid. */
  deniedReason: string | null
  /**
   * With status 'date_differs': the other day of the pair. On the paid side it
   * is the timesheet's date; on the timesheet side, the date it was paid under.
   */
  pairedDay?: string | null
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

/** Timesheet units the insurance has not paid for on that day. */
export function unpaidUnits(d: DayResult): number {
  if (d.status === 'date_differs') return 0
  return Math.max(0, round2(d.timesheetUnits - d.paidUnits))
}

/**
 * How far apart a payment's date and its timesheet's date may be, in days.
 * Not a week: a child usually has the same hours on the same weekday every
 * week, so a match exactly 7 days away is as likely to be chance (seen on the
 * first real statement, 2026-12-14).
 */
export const MAX_DATE_GAP_DAYS = 3

const dayNumber = (day: string) => Math.round(Date.parse(`${day}T12:00:00Z`) / 86_400_000)

/**
 * A session paid under the wrong date shows twice: "paid more" (or "paid, no
 * timesheet") on one day and "not paid" on a nearby one. Pairs those days when
 * the extra paid units are EXACTLY the units still unpaid on a day with the same
 * code, at most MAX_DATE_GAP_DAYS apart (nearest first, then the earlier day), and
 * marks both 'date_differs'. Denied days are never paired: the insurance
 * refused that date. It only points this out; nothing is changed anywhere.
 */
export function pairDateShifts(days: DayResult[]): DayResult[] {
  const out = days.map((d) => ({ ...d }))
  const extras = out
    .filter((d) => (d.status === 'paid_more' || d.status === 'no_timesheet') && d.paidUnits > d.timesheetUnits)
    .sort((a, b) => a.day.localeCompare(b.day))
  const used = new Set<DayResult>()
  for (const extra of extras) {
    const units = round2(extra.paidUnits - extra.timesheetUnits)
    const at = dayNumber(extra.day)
    const match = out
      .filter(
        (d) =>
          !used.has(d) &&
          d.code === extra.code &&
          (d.status === 'not_paid' || d.status === 'paid_less') &&
          round2(d.timesheetUnits - d.paidUnits) === units &&
          Math.abs(dayNumber(d.day) - at) <= MAX_DATE_GAP_DAYS
      )
      .sort(
        (a, b) => Math.abs(dayNumber(a.day) - at) - Math.abs(dayNumber(b.day) - at) || a.day.localeCompare(b.day)
      )[0]
    if (!match) continue
    used.add(match)
    extra.status = 'date_differs'
    extra.pairedDay = match.day
    match.status = 'date_differs'
    match.pairedDay = extra.day
  }
  return out
}

export function dayStatus(paid: number, timesheet: number, denied: boolean): DayStatus {
  if (paid === 0) return denied ? 'denied' : 'not_paid'
  if (timesheet === 0) return 'no_timesheet'
  if (paid === timesheet) return 'match'
  return paid < timesheet ? 'paid_less' : 'paid_more'
}

const sorted = (results: Map<string, DayResult>) =>
  Array.from(results.values()).sort((a, b) => a.day.localeCompare(b.day) || a.code.localeCompare(b.code))

/**
 * One child's days. With `withUnpaid`, timesheet days that no line covers are
 * listed too, as not paid, and a payment made under a nearby date is paired with
 * its timesheet (`pairDateShifts`).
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
  if (!withUnpaid) return sorted(results)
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
  return pairDateShifts(sorted(results))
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
