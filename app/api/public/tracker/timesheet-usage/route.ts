import { NextRequest, NextResponse } from 'next/server'
import { timingSafeEqual } from 'crypto'
import { prisma } from '@/lib/prisma'
import { normalizeInsuranceCodesServiceType } from '@/lib/insuranceCodes/normalizeServiceType'
import { netPaidByDay } from '@/lib/remittance/compare'
import { toPaidLine } from '@/lib/remittance/server'
import { countSupervisionOnce } from '@/lib/supervisionOnce'

/**
 * Read-only timesheet hours for the Smart Steps ABA Tracker (a separate app on a
 * separate server). The Tracker's Authorizations pages use this to count hours
 * used, invoiced and paid against each child's insurance authorization.
 *
 * Lives under /api/public so the session middleware lets it through; it is
 * protected by a shared secret instead (`TRACKER_API_TOKEN`, sent as
 * `Authorization: Bearer <token>`). With no token configured the route is off.
 *
 * GET ?from=YYYY-MM-DD&to=YYYY-MM-DD[&clientIds=a,b]
 *
 * Rows are aggregated per (client, service day, service type, invoice) so the
 * payload stays small and never carries signatures, notes or provider names.
 * Service types use the same normalization as this app's Insurance Codes page:
 * regular timesheet lines "DR"/"DC" -> DirectCare, "SV" -> Supervision; BCBA
 * lines by their written type (Supervision, Parent Training, ...). Supervision
 * entered by both the BCBA and the therapist is sent once (the BCBA's line).
 *
 * `paidDays` is what the insurance really paid, from the uploaded Medicaid / MVP
 * files (Invoices > Insurance payments): one entry per client, service day and
 * CPT code, corrections already applied. Zero units = it was denied.
 */

const CLINIC_TZ = 'America/New_York'
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: CLINIC_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const clinicDay = (d: Date) => dayFormat.format(d) // en-CA gives YYYY-MM-DD

function tokenOk(request: NextRequest): boolean {
  const expected = process.env.TRACKER_API_TOKEN
  if (!expected || expected.length < 24) return false
  const header = request.headers.get('authorization') || ''
  const given = header.startsWith('Bearer ') ? header.slice(7) : ''
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

const num = (v: unknown) => {
  if (v === null || v === undefined) return 0
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

export async function GET(request: NextRequest) {
  if (!tokenOk(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const sp = request.nextUrl.searchParams
  const from = sp.get('from') || ''
  const to = sp.get('to') || ''
  if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to) {
    return NextResponse.json({ error: 'from and to must be YYYY-MM-DD, from <= to' }, { status: 400 })
  }
  const clientIds = (sp.get('clientIds') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  try {
    // Entry dates are stored as clinic-midnight instants; widen the window by a
    // day on each side and filter on the clinic day afterwards.
    const gte = new Date(`${from}T00:00:00Z`)
    gte.setUTCDate(gte.getUTCDate() - 1)
    const lte = new Date(`${to}T23:59:59Z`)
    lte.setUTCDate(lte.getUTCDate() + 1)

    const [clients, entries] = await Promise.all([
      prisma.client.findMany({
        where: { deletedAt: null },
        select: { id: true, name: true, active: true },
        orderBy: { name: 'asc' },
      }),
      prisma.timesheetEntry.findMany({
        where: {
          date: { gte, lte },
          timesheet: {
            deletedAt: null,
            ...(clientIds.length ? { clientId: { in: clientIds } } : {}),
          },
        },
        select: {
          date: true,
          minutes: true,
          units: true,
          notes: true,
          timesheetId: true,
          timesheet: {
            select: { clientId: true, isBCBA: true, serviceType: true, invoiceId: true },
          },
        },
      }),
    ])

    const remittanceLines = await prisma.remittanceLine.findMany({
      where: { serviceDate: { gte: from, lte: to } },
    })
    const members = await prisma.remittanceMember.findMany({
      where: { clientId: clientIds.length ? { in: clientIds } : { not: null } },
    })
    const clientOf = new Map(members.map((m) => [m.memberId, m.clientId]))
    const paidDays = netPaidByDay(
      remittanceLines.filter((l) => clientOf.get(l.memberId)).map(toPaidLine)
    ).map((d) => ({ c: clientOf.get(d.memberId), d: d.day, code: d.code, u: d.units, a: d.amount }))

    const invoiceIds = Array.from(
      new Set(entries.map((e) => e.timesheet.invoiceId).filter((v): v is string => !!v))
    )

    const [invoices, invoiceLines, payments] = invoiceIds.length
      ? await Promise.all([
          prisma.invoice.findMany({
            where: { id: { in: invoiceIds } },
            select: {
              id: true,
              invoiceNumber: true,
              status: true,
              startDate: true,
              endDate: true,
              totalAmount: true,
              paidAmount: true,
              deletedAt: true,
            },
          }),
          prisma.invoiceEntry.groupBy({
            by: ['invoiceId', 'timesheetId'],
            where: { invoiceId: { in: invoiceIds } },
            _max: { rate: true },
          }),
          prisma.payment.groupBy({
            by: ['invoiceId'],
            where: { invoiceId: { in: invoiceIds }, deletedAt: null },
            _max: { paymentDate: true },
          }),
        ])
      : [[], [], []]

    // An invoice that was deleted or voided does not count as billed.
    const liveInvoice = new Map(
      invoices.filter((i) => !i.deletedAt && i.status !== 'VOID').map((i) => [i.id, i])
    )
    const lastPaid = new Map(payments.map((p) => [p.invoiceId, p._max.paymentDate]))

    // Dollar rate per (invoice, timesheet). Supervision on a therapist's
    // timesheet is invoiced at $0 (lib/billing.ts), so it gets no dollars below.
    const rateFor = new Map<string, number>()
    for (const line of invoiceLines) {
      rateFor.set(`${line.invoiceId}|${line.timesheetId}`, num(line._max.rate))
    }

    type Row = { c: string; d: string; s: string; m: number; u: number; a: number | null; i: string | null }
    const rows = new Map<string, Row>()
    const lines = entries.map((e) => {
      const source: 'BCBA' | 'REGULAR' = e.timesheet.isBCBA ? 'BCBA' : 'REGULAR'
      const service = normalizeInsuranceCodesServiceType(source, e.notes || e.timesheet.serviceType) || 'Unknown'
      return { e, d: clinicDay(e.date), source, service }
    })
    const counted = countSupervisionOnce(lines, (l) => ({
      clientId: l.e.timesheet.clientId,
      day: l.d,
      service: l.service,
      source: l.source,
      amount: num(l.e.minutes),
    }))
    for (const { e, d, source, service } of counted) {
      if (d < from || d > to) continue
      const ts = e.timesheet
      const invoiceId = ts.invoiceId && liveInvoice.has(ts.invoiceId) ? ts.invoiceId : null
      const units = num(e.units)
      const free = source === 'REGULAR' && service === 'Supervision'
      const rate = invoiceId && !free ? rateFor.get(`${invoiceId}|${e.timesheetId}`) : undefined
      const key = `${ts.clientId}|${d}|${service}|${invoiceId || ''}`
      let row = rows.get(key)
      if (!row) {
        row = { c: ts.clientId, d, s: service, m: 0, u: 0, a: invoiceId ? 0 : null, i: invoiceId }
        rows.set(key, row)
      }
      row.m += num(e.minutes)
      row.u += units
      if (row.a !== null && rate !== undefined) row.a += units * rate
    }

    const outRows = Array.from(rows.values()).map((r) => ({
      ...r,
      u: Math.round(r.u * 100) / 100,
      a: r.a === null ? null : Math.round(r.a * 100) / 100,
    }))

    const invoicesOut: Record<string, unknown> = {}
    liveInvoice.forEach((inv, id) => {
      const paidAt = lastPaid.get(id)
      invoicesOut[id] = {
        number: inv.invoiceNumber,
        status: inv.status,
        from: clinicDay(inv.startDate),
        to: clinicDay(inv.endDate),
        total: num(inv.totalAmount),
        paid: num(inv.paidAmount),
        lastPaymentDate: paidAt ? clinicDay(paidAt) : null,
      }
    })

    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      from,
      to,
      clients,
      invoices: invoicesOut,
      rows: outRows,
      paidDays,
    })
  } catch (error) {
    console.error('[tracker/timesheet-usage] failed', error)
    return NextResponse.json({ error: 'Failed to load timesheet usage' }, { status: 500 })
  }
}
