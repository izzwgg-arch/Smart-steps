/**
 * A supervision hour must appear on BOTH timesheets with the same times:
 * the therapist's regular timesheet (an entry with notes "SV") and the
 * BCBA's supervision timesheet (isBCBA, serviceType "Supervision", or the
 * service type stored per entry in notes). Entries are matched exactly by
 * client + service date + startTime + endTime. Anything unmatched flags
 * every timesheet involved: the sheet holding the lone entry, and the
 * counterpart sheets of the other kind that cover that client and day.
 *
 * Pure matching logic lives here (shared with the client for display);
 * the database wrapper is lib/server/supervisionMismatch.ts.
 */

export interface SvSheet {
  id: string
  clientId: string
  isBCBA: boolean
  /** Sheet-level service type (BCBA sheets). Null on sheets that store it per entry, which is how the form saves them. */
  serviceType: string | null
  /** YYYY-MM-DD, inclusive. */
  startDate: string
  endDate: string
}

export interface SvEntry {
  timesheetId: string
  clientId: string
  source: 'REGULAR' | 'BCBA'
  /** YYYY-MM-DD service date. */
  date: string
  /** HH:mm */
  startTime: string
  /** HH:mm */
  endTime: string
}

export interface SvMismatchDetail {
  date: string
  startTime: string
  endTime: string
  /** The side the entry is MISSING from. */
  missingOn: 'REGULAR' | 'BCBA'
}

const key = (e: { clientId: string; date: string; startTime: string; endTime: string }) =>
  `${e.clientId}|${e.date}|${e.startTime}|${e.endTime}`

/**
 * entries: every supervision entry (both sides) for the clients and date
 * window the given sheets span — already filtered to supervision only.
 * Returns the mismatch details per sheet id; a sheet with none is clean.
 */
export function findSvMismatches(sheets: SvSheet[], entries: SvEntry[]): Record<string, SvMismatchDetail[]> {
  const regularKeys = new Set<string>()
  const bcbaKeys = new Set<string>()
  for (const e of entries) {
    ;(e.source === 'BCBA' ? bcbaKeys : regularKeys).add(key(e))
  }

  const unmatched = entries.filter((e) =>
    e.source === 'BCBA' ? !regularKeys.has(key(e)) : !bcbaKeys.has(key(e))
  )

  const result: Record<string, SvMismatchDetail[]> = {}
  for (const sheet of sheets) {
    const seen = new Set<string>()
    const details: SvMismatchDetail[] = []
    const add = (e: SvEntry, missingOn: 'REGULAR' | 'BCBA') => {
      const k = `${key(e)}|${missingOn}`
      if (seen.has(k)) return
      seen.add(k)
      details.push({ date: e.date, startTime: e.startTime, endTime: e.endTime, missingOn })
    }

    // A BCBA sheet typed as something other than supervision only matters for
    // entries it holds itself. A sheet with no type stores the type per entry,
    // so it can carry supervision and must be checked for missing hours.
    const isSupervisionSheet = sheet.isBCBA
      ? !sheet.serviceType || sheet.serviceType === 'Supervision'
      : true

    for (const e of unmatched) {
      if (e.timesheetId === sheet.id) {
        // This sheet's own entry has no exact counterpart on the other side.
        add(e, e.source === 'BCBA' ? 'REGULAR' : 'BCBA')
      } else if (
        isSupervisionSheet &&
        e.clientId === sheet.clientId &&
        e.source === (sheet.isBCBA ? 'REGULAR' : 'BCBA') &&
        e.date >= sheet.startDate &&
        e.date <= sheet.endDate
      ) {
        // The other side has a supervision time this sheet should carry.
        add(e, sheet.isBCBA ? 'BCBA' : 'REGULAR')
      }
    }

    if (details.length) {
      details.sort((a, b) =>
        a.date === b.date ? a.startTime.localeCompare(b.startTime) : a.date.localeCompare(b.date)
      )
      result[sheet.id] = details
    }
  }
  return result
}

/** One line per mismatch, for tooltips and the approval confirm. */
export function describeSvMismatch(d: SvMismatchDetail): string {
  const where = d.missingOn === 'BCBA' ? 'no matching BCBA supervision entry' : 'no matching SV entry on a timesheet'
  return `${d.date}: ${d.startTime}–${d.endTime} has ${where}`
}
