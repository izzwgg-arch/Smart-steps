/**
 * One supervision hour is written on two timesheets: the BCBA's and the
 * therapist's ("SV"). It happened once, is billed once (SV on a therapist's
 * timesheet is invoiced at $0) and is paid once, so anything that counts hours
 * USED must count it once. Payroll is different: both people worked that hour.
 */
export interface ServiceLine {
  clientId: string
  day: string
  service: string | null
  source: 'REGULAR' | 'BCBA'
  amount: number
}

/**
 * Drops a therapist's supervision lines on every child-day where the BCBA
 * entered supervision too. With no BCBA line the therapist's still counts.
 */
export function countSupervisionOnce<T>(rows: T[], read: (row: T) => ServiceLine): T[] {
  const bcbaDays = new Set<string>()
  for (const row of rows) {
    const l = read(row)
    if (l.service === 'Supervision' && l.source === 'BCBA' && l.amount > 0) bcbaDays.add(`${l.clientId}|${l.day}`)
  }
  return rows.filter((row) => {
    const l = read(row)
    return !(l.service === 'Supervision' && l.source === 'REGULAR' && bcbaDays.has(`${l.clientId}|${l.day}`))
  })
}
