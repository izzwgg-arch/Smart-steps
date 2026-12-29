/** Database side of the insurance payments feature. */
import { createHash } from 'node:crypto'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getUserPermissions } from '@/lib/permissions'
import { prisma } from '@/lib/prisma'
import { normalizeInsuranceCodesServiceType } from '@/lib/insuranceCodes/normalizeServiceType'
import {
  MAX_DATE_GAP_DAYS,
  compareChild,
  netPaidByDay,
  suggestClient,
  timesheetUnitsByDay,
  type DayResult,
  type PaidLine,
  type TimesheetRow,
} from './compare'
import { isScan, parseRemittance, type ParseResult } from './parse'
import { isPdf, pdfTextLines } from './pdfText'
import { parseScan } from './scanParse'
import { MAX_READINGS, openScan } from './scanText'
import type { OverviewChild } from './report'

export const MAX_STATEMENT_BYTES = 10 * 1024 * 1024

export interface RemittanceUser {
  id: string
  isAdmin: boolean
}

/** Admins, and anyone whose role has "Record payments" (`invoices.payment`). */
export async function remittanceUser(): Promise<RemittanceUser | null> {
  const session = await getServerSession(authOptions)
  if (!session?.user) return null
  const { id, role } = session.user
  if (role === 'ADMIN' || role === 'SUPER_ADMIN') return { id, isAdmin: true }
  const permissions = await getUserPermissions(id)
  return permissions['invoices.payment']?.canView === true ? { id, isAdmin: false } : null
}

/** Admins can take out any saved file, others only one they uploaded. */
export const canRemoveStatement = (user: RemittanceUser, statement: { uploadedBy: string }) =>
  user.isAdmin || statement.uploadedBy === user.id

/**
 * Reading a scan takes a minute, and the same file is sent again when a child is
 * chosen and when it is saved, so what was read is remembered for a while (in
 * memory only, by the file's exact content).
 */
interface ScanMemory {
  read: Map<string, { at: number; result: Promise<ParseResult> }>
  last: Promise<unknown>
}
// On globalThis, so that every route shares it.
const scans = ((globalThis as { remittanceScans?: ScanMemory }).remittanceScans ??= {
  read: new Map(),
  last: Promise.resolve(),
})
const REMEMBER_MS = 60 * 60 * 1000
/** Answer before the web server in front gives up on us (120 s); the browser then asks again. */
const WAIT_MS = 50 * 1000
/** A scan that is stuck must not keep the next one waiting for ever. */
const GIVE_UP_MS = 8 * 60 * 1000

function readScan(buf: Uint8Array): Promise<ParseResult> {
  const now = Date.now()
  scans.read.forEach((scan, key) => {
    if (now - scan.at > REMEMBER_MS) scans.read.delete(key)
  })
  const key = createHash('sha256').update(buf).digest('hex')
  const known = scans.read.get(key)
  if (known) return known.result

  // One at a time: each uses several processor cores.
  const result = scans.last.then(async (): Promise<ParseResult> => {
    const scan = await openScan(buf)
    const read = async (): Promise<ParseResult> => {
      await scan.readAgain()
      for (let readings = 2; ; readings++) {
        await scan.readAgain()
        const parsed = parseScan(scan.pages)
        if (parsed.ok) return { ok: true, statement: parsed.statement }
        if (!parsed.retry || readings >= MAX_READINGS) return { ok: false, error: parsed.error }
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const giveUp = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Reading the scan took too long')), GIVE_UP_MS)
    })
    try {
      return await Promise.race([read(), giveUp])
    } finally {
      clearTimeout(timer)
      await scan.close()
    }
  })
  scans.last = result.catch(() => undefined)
  scans.read.set(key, { at: now, result })
  // Something went wrong on our side: the next try starts over.
  result.catch(() => scans.read.delete(key))
  return result
}

export type StatementRead = ParseResult & {
  fileName: string
  scanned?: boolean
  /** A scan that is still being read: send the same file again to get the rest. */
  reading?: boolean
}

export async function readStatement(file: unknown): Promise<StatementRead> {
  if (!(file instanceof File)) return { ok: false, error: 'Choose a PDF file.', fileName: '' }
  const fileName = file.name.slice(0, 200)
  if (file.size > MAX_STATEMENT_BYTES) return { ok: false, error: 'This file is larger than 10 MB.', fileName }
  const buf = new Uint8Array(await file.arrayBuffer())
  if (!isPdf(buf)) return { ok: false, error: 'This file is not a PDF.', fileName }
  try {
    const lines = await pdfTextLines(buf)
    if (isScan(lines)) {
      const read = await Promise.race([readScan(buf), new Promise<null>((done) => setTimeout(done, WAIT_MS, null))])
      if (read) return { ...read, fileName, scanned: true }
      return { ok: false, error: 'This scan is still being read. Try again in a minute.', fileName, reading: true }
    }
    return { ...parseRemittance(lines), fileName }
  } catch (error) {
    console.error('[remittance] could not open PDF:', error instanceof Error ? error.message : error)
    return { ok: false, error: 'This PDF could not be opened.', fileName }
  }
}

const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

function shiftDay(day: string, by: number): string {
  const d = new Date(`${day}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + by)
  return d.toISOString().slice(0, 10)
}

export async function loadTimesheetRows(from: string, to: string, clientIds?: string[]): Promise<TimesheetRow[]> {
  // Entry dates are clinic-midnight instants: read a day extra on each side,
  // then keep by clinic day.
  const gte = new Date(`${from}T00:00:00Z`)
  gte.setUTCDate(gte.getUTCDate() - 1)
  const lte = new Date(`${to}T23:59:59Z`)
  lte.setUTCDate(lte.getUTCDate() + 1)
  const entries = await prisma.timesheetEntry.findMany({
    where: {
      date: { gte, lte },
      timesheet: { deletedAt: null, ...(clientIds ? { clientId: { in: clientIds } } : {}) },
    },
    select: {
      date: true,
      units: true,
      notes: true,
      timesheet: { select: { clientId: true, isBCBA: true, serviceType: true } },
    },
  })
  const rows: TimesheetRow[] = []
  for (const e of entries) {
    const day = dayFormat.format(e.date)
    if (day < from || day > to) continue
    const source = e.timesheet.isBCBA ? 'BCBA' : 'REGULAR'
    const service = normalizeInsuranceCodesServiceType(source, e.notes || e.timesheet.serviceType)
    if (!service) continue
    rows.push({ clientId: e.timesheet.clientId, day, service, source, units: Number(e.units) })
  }
  return rows
}

type DbLine = {
  memberId: string
  memberName: string
  serviceDate: string
  code: string
  units: unknown
  paid: unknown
  status: string
  detail: string
}

export const toPaidLine = (l: DbLine): PaidLine => ({
  memberId: l.memberId,
  memberName: l.memberName,
  serviceDate: l.serviceDate,
  code: l.code,
  units: Number(l.units),
  paid: Number(l.paid),
  status: l.status,
  detail: l.detail,
})

export interface ReviewChild {
  memberId: string
  memberName: string
  clientId: string | null
  /** saved: chosen before. suggested: our guess, to be confirmed. */
  link: 'saved' | 'suggested' | 'none'
  matchedDays: number
  totalDays: number
  units: number
  paid: number
  days: DayResult[]
}

export interface Review {
  children: ReviewChild[]
  clients: { id: string; name: string; active: boolean }[]
}

/**
 * One statement next to the timesheets. A day's paid units include every other
 * saved statement, so a correction or a repaid denial reads as it ended up.
 * `choices` overrides the saved / suggested child per insurance ID.
 */
export async function reviewStatement(
  statement: { documentNo: string; lines: PaidLine[] },
  choices: Record<string, string | null> = {}
): Promise<Review> {
  const memberIds = Array.from(new Set(statement.lines.map((l) => l.memberId)))
  const serviceDays = statement.lines.map((l) => l.serviceDate).sort()
  const clients = await prisma.client.findMany({
    where: { deletedAt: null },
    select: { id: true, name: true, active: true },
    orderBy: { name: 'asc' },
  })
  if (serviceDays.length === 0) return { children: [], clients }

  // A few days either side, so a payment made under a nearby date can be paired
  // with its timesheet (see pairDateShifts). Only the statement's own days show.
  const from = shiftDay(serviceDays[0], -MAX_DATE_GAP_DAYS)
  const to = shiftDay(serviceDays[serviceDays.length - 1], MAX_DATE_GAP_DAYS)
  const [links, otherLines, rows] = await Promise.all([
    prisma.remittanceMember.findMany({ where: { memberId: { in: memberIds } } }),
    prisma.remittanceLine.findMany({
      where: {
        memberId: { in: memberIds },
        serviceDate: { gte: from, lte: to },
        statement: { documentNo: { not: statement.documentNo } },
      },
    }),
    loadTimesheetRows(from, to),
  ])
  const timesheet = timesheetUnitsByDay(rows)
  const linkOf = new Map(links.map((l) => [l.memberId, l.clientId]))

  const children = memberIds.map((memberId): ReviewChild => {
    const own = statement.lines.filter((l) => l.memberId === memberId)
    const ownDays = netPaidByDay(own)
    const onStatement = new Set(ownDays.map((d) => `${d.day}|${d.code}`))
    const netAll = netPaidByDay([...otherLines.filter((l) => l.memberId === memberId).map(toPaidLine), ...own])
    const net = netAll.filter((d) => onStatement.has(`${d.day}|${d.code}`))

    let clientId: string | null = null
    let link: ReviewChild['link'] = 'none'
    const guess = suggestClient(own[0].memberName, net, timesheet, clients)
    if (memberId in choices) {
      clientId = choices[memberId]
      link = 'saved'
    } else if (linkOf.has(memberId)) {
      clientId = linkOf.get(memberId) ?? null
      link = 'saved'
    } else if (guess) {
      clientId = guess.clientId
      link = 'suggested'
    }

    const counted = own.filter((l) => l.status !== 'DENY' && l.status !== 'PEND')
    const days = clientId
      ? compareChild(clientId, netAll, timesheet, true).filter((d) => onStatement.has(`${d.day}|${d.code}`))
      : compareChild('', net, new Map(), false)
    return {
      memberId,
      memberName: own[0].memberName,
      clientId,
      link,
      matchedDays: days.filter((d) => d.status === 'match').length,
      totalDays: days.length,
      units: Math.round(counted.reduce((n, l) => n + l.units, 0) * 100) / 100,
      paid: Math.round(counted.reduce((n, l) => n + l.paid, 0) * 100) / 100,
      days,
    }
  })
  children.sort((a, b) => a.memberName.localeCompare(b.memberName) || a.memberId.localeCompare(b.memberId))
  return { children, clients }
}

/**
 * Timesheet units next to paid units for every child linked to an insurance ID,
 * including timesheet days no uploaded file covers (not paid). Shared by the
 * paid-vs-timesheets view and its downloadable report, so the two always agree.
 */
export async function loadOverview(from: string, to: string): Promise<OverviewChild[]> {
  const members = await prisma.remittanceMember.findMany({
    where: { clientId: { not: null }, client: { deletedAt: null } },
    include: { client: { select: { id: true, name: true } } },
  })
  const clients = new Map(members.map((m) => [m.client!.id, m.client!.name]))
  // A few days either side so a pair across the edge of the range is still found.
  const wideFrom = shiftDay(from, -MAX_DATE_GAP_DAYS)
  const wideTo = shiftDay(to, MAX_DATE_GAP_DAYS)
  const [lines, rows] = await Promise.all([
    prisma.remittanceLine.findMany({
      where: { memberId: { in: members.map((m) => m.memberId) }, serviceDate: { gte: wideFrom, lte: wideTo } },
    }),
    loadTimesheetRows(wideFrom, wideTo, Array.from(clients.keys())),
  ])
  const paidDays = netPaidByDay(lines.map(toPaidLine))
  const timesheet = timesheetUnitsByDay(rows)

  return Array.from(clients, ([clientId, name]) => {
    const ids = new Set(members.filter((m) => m.clientId === clientId).map((m) => m.memberId))
    const days = compareChild(
      clientId,
      paidDays.filter((d) => ids.has(d.memberId)),
      timesheet,
      true
    ).filter((d) => d.day >= from && d.day <= to)
    return { clientId, name, days }
  }).sort((a, b) => a.name.localeCompare(b.name))
}
