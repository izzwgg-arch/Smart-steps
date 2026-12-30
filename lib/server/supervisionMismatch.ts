import { prisma } from '@/lib/prisma'
import { parseDateOnly, toDateOnlyString } from '@/lib/insuranceCodes/dateOnly'
import { normalizeInsuranceCodesServiceType } from '@/lib/insuranceCodes/normalizeServiceType'
import { findSvMismatches, type SvEntry, type SvMismatchDetail, type SvSheet } from '@/lib/supervisionMismatch'

/**
 * Computes supervision (SV) mismatches for the given timesheets: supervision
 * times that do not appear, with exactly the same client, date and times, on
 * both the therapist's timesheet (SV entry) and the BCBA's supervision
 * timesheet. Rejected and deleted timesheets count for nothing — neither as
 * a counterpart nor as flagged sheets.
 */
export async function getSupervisionMismatches(
  timesheetIds: string[]
): Promise<Record<string, SvMismatchDetail[]>> {
  if (timesheetIds.length === 0) return {}

  const sheetsRaw = await prisma.timesheet.findMany({
    where: { id: { in: timesheetIds }, deletedAt: null, status: { not: 'REJECTED' } },
    select: {
      id: true,
      clientId: true,
      isBCBA: true,
      serviceType: true,
      startDate: true,
      endDate: true,
      entries: { select: { date: true } },
    },
  })
  if (sheetsRaw.length === 0) return {}

  // Some sheets hold entries dated outside their own header dates, so each
  // sheet's range is stretched to cover the entries it actually has.
  const sheets: SvSheet[] = sheetsRaw.map((s) => {
    const days = [s.startDate, s.endDate, ...s.entries.map((e) => e.date)].map(toDateOnlyString).sort()
    return {
      id: s.id,
      clientId: s.clientId,
      isBCBA: s.isBCBA,
      serviceType: s.serviceType,
      startDate: days[0],
      endDate: days[days.length - 1],
    }
  })

  const clientIds = Array.from(new Set(sheets.map((s) => s.clientId)))
  // Whole days, because stored dates carry different times of day (some headers
  // are UTC midnight, entries are New York midnight).
  const windowStart = parseDateOnly(sheets.reduce((min, s) => (s.startDate < min ? s.startDate : min), sheets[0].startDate))
  const windowEnd = parseDateOnly(sheets.reduce((max, s) => (s.endDate > max ? s.endDate : max), sheets[0].endDate))
  windowEnd.setDate(windowEnd.getDate() + 1)

  // Both sides' candidate supervision entries for these clients in the window.
  // Regular sheets mark supervision per entry (notes "SV"); BCBA sheets mark it
  // at sheet level (serviceType) or per entry (a service type stored in notes),
  // so every BCBA entry is fetched and normalized below, as calcUsage does.
  const entriesRaw = await prisma.timesheetEntry.findMany({
    where: {
      date: { gte: windowStart, lt: windowEnd },
      timesheet: {
        deletedAt: null,
        status: { not: 'REJECTED' },
        clientId: { in: clientIds },
      },
      OR: [
        { timesheet: { isBCBA: true } },
        { notes: { equals: 'SV', mode: 'insensitive' } },
      ],
    },
    select: {
      timesheetId: true,
      date: true,
      startTime: true,
      endTime: true,
      notes: true,
      timesheet: { select: { clientId: true, isBCBA: true, serviceType: true } },
    },
  })

  const entries: SvEntry[] = []
  for (const e of entriesRaw) {
    const source = e.timesheet.isBCBA ? 'BCBA' : 'REGULAR'
    const serviceType = normalizeInsuranceCodesServiceType(source, e.notes || e.timesheet.serviceType)
    if (serviceType !== 'Supervision') continue
    entries.push({
      timesheetId: e.timesheetId,
      clientId: e.timesheet.clientId,
      source,
      date: toDateOnlyString(e.date),
      startTime: e.startTime,
      endTime: e.endTime,
    })
  }

  return findSvMismatches(sheets, entries)
}
