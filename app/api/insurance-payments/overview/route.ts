import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { compareChild, netPaidByDay, timesheetUnitsByDay } from '@/lib/remittance/compare'
import { loadTimesheetRows, remittanceUser, toPaidLine } from '@/lib/remittance/server'

export const dynamic = 'force-dynamic'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Timesheet units next to paid units for every child linked to an insurance ID,
 * including timesheet days no uploaded file covers (not paid).
 */
export async function GET(request: NextRequest) {
  if (!(await remittanceUser())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const from = request.nextUrl.searchParams.get('from') ?? ''
  const to = request.nextUrl.searchParams.get('to') ?? ''
  if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to) {
    return NextResponse.json({ error: 'Choose a start and an end date.' }, { status: 400 })
  }
  const members = await prisma.remittanceMember.findMany({
    where: { clientId: { not: null }, client: { deletedAt: null } },
    include: { client: { select: { id: true, name: true } } },
  })
  const clients = new Map(members.map((m) => [m.client!.id, m.client!.name]))
  const [lines, rows] = await Promise.all([
    prisma.remittanceLine.findMany({
      where: { memberId: { in: members.map((m) => m.memberId) }, serviceDate: { gte: from, lte: to } },
    }),
    loadTimesheetRows(from, to, Array.from(clients.keys())),
  ])
  const paidDays = netPaidByDay(lines.map(toPaidLine))
  const timesheet = timesheetUnitsByDay(rows)

  const children = Array.from(clients, ([clientId, name]) => {
    const ids = new Set(members.filter((m) => m.clientId === clientId).map((m) => m.memberId))
    const days = compareChild(
      clientId,
      paidDays.filter((d) => ids.has(d.memberId)),
      timesheet,
      true
    )
    return { clientId, name, days }
  }).sort((a, b) => a.name.localeCompare(b.name))
  return NextResponse.json({ from, to, children })
}
