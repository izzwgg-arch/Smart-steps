/** Database side of the insurance payments feature. */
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
import { parseRemittance, type ParseResult } from './parse'
import { isPdf, pdfTextLines } from './pdfText'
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

export async function readStatement(file: unknown): Promise<ParseResult & { fileName: string }> {
  if (!(file instanceof File)) return { ok: false, error: 'Choose a PDF file.', fileName: '' }
  const fileName = file.name.slice(0, 200)
  if (file.size > MAX_STATEMENT_BYTES) return { ok: false, error: 'This file is larger than 10 MB.', fileName }
  const buf = new Uint8Array(await file.arrayBuffer())
  if (!isPdf(buf)) return { ok: false, error: 'This file is not a PDF.', fileName }
  try {
    return { ...parseRemittance(await pdfTextLines(buf)), fileName }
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
