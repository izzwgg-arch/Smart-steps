/**
 * The downloadable "what was not paid" report for the paid-vs-timesheets view.
 * Pure: it lays out rows; the route turns them into an Excel file.
 *
 * Three sheets:
 *  - Summary: per child and service, timesheet hours, paid hours, hours not paid.
 *  - Not paid: every day where the timesheets show more than was paid
 *    (nothing on file, denied, or paid less), and every denied line.
 *  - Paid, check timesheet: days paid with no timesheet, or paid more than it,
 *    and both days of a payment made under a nearby date ("Date differs").
 */
import { CODE_LABELS, unpaidUnits, type DayResult, type DayStatus } from './compare'

export interface OverviewChild {
  clientId: string
  name: string
  days: DayResult[]
}

type Cell = string | number
type Sheet = { name: string; rows: Cell[][] }

const WHAT_HAPPENED: Record<DayStatus, string> = {
  match: 'Paid in full',
  not_paid: 'No payment on file',
  denied: 'Denied',
  paid_less: 'Paid less than timesheet',
  paid_more: 'Paid more than timesheet',
  no_timesheet: 'Paid, but no timesheet for this day',
  date_differs: 'Date differs',
}

/** For a paired day: which date the other half is on. */
function whatHappened(d: DayResult): string {
  if (d.status !== 'date_differs' || !d.pairedDay) return WHAT_HAPPENED[d.status]
  return d.paidUnits > d.timesheetUnits
    ? `Paid on this date, but the timesheet is on ${usDay(d.pairedDay)} (probably the same session)`
    : `Timesheet on this date was probably paid under ${usDay(d.pairedDay)}`
}

const r2 = (n: number) => Math.round(n * 100) / 100
const hrs = (units: number) => r2(units / 4)
const usDay = (d: string) => `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}`
const serviceName = (code: string) => CODE_LABELS[code] ?? code

export function isNotPaid(d: DayResult): boolean {
  return d.status !== 'date_differs' && (d.status === 'denied' || unpaidUnits(d) > 0)
}

export function isCheckTimesheet(d: DayResult): boolean {
  return d.status === 'no_timesheet' || d.status === 'paid_more' || d.status === 'date_differs'
}

export function buildUnpaidReport(children: OverviewChild[], from: string, to: string): Sheet[] {
  const period = `Service days ${usDay(from)} to ${usDay(to)}`
  const byName = [...children].sort((a, b) => a.name.localeCompare(b.name))

  const summary: Cell[][] = [
    ['Insurance payments: what was not paid'],
    [period],
    ['"Not paid" means no uploaded insurance file shows a payment for those hours. If a file was never uploaded, its days show as not paid.'],
    [],
    ['Child', 'Service', 'Code', 'Timesheet hours', 'Paid hours', 'Hours not paid', 'Amount paid', 'Days not paid', 'Days denied'],
  ]
  let total = { ts: 0, paid: 0, unpaid: 0, amount: 0 }
  for (const child of byName) {
    const codes = Array.from(new Set(child.days.map((d) => d.code))).sort()
    for (const code of codes) {
      const days = child.days.filter((d) => d.code === code)
      const sum = (f: (d: DayResult) => number) => r2(days.reduce((n, d) => n + f(d), 0))
      const ts = sum((d) => d.timesheetUnits)
      const paid = sum((d) => d.paidUnits)
      const unpaid = sum(unpaidUnits)
      const amount = sum((d) => d.paidAmount)
      total = { ts: total.ts + ts, paid: total.paid + paid, unpaid: total.unpaid + unpaid, amount: total.amount + amount }
      summary.push([
        child.name,
        serviceName(code),
        code,
        hrs(ts),
        hrs(paid),
        hrs(unpaid),
        amount,
        days.filter((d) => unpaidUnits(d) > 0).length,
        days.filter((d) => d.status === 'denied').length,
      ])
    }
  }
  summary.push([], ['Total', '', '', hrs(total.ts), hrs(total.paid), hrs(total.unpaid), r2(total.amount)])

  const dayHeader = [
    'Child',
    'Date',
    'Service',
    'Code',
    'Timesheet hours',
    'Timesheet units',
    'Paid hours',
    'Paid units',
  ]
  const notPaid: Cell[][] = [
    [...dayHeader, 'Hours not paid', 'Units not paid', 'Amount paid', 'What happened', 'Insurance reason'],
  ]
  const check: Cell[][] = [[...dayHeader, 'Amount paid', 'What happened']]
  for (const child of byName) {
    for (const d of [...child.days].sort((a, b) => a.day.localeCompare(b.day) || a.code.localeCompare(b.code))) {
      const base: Cell[] = [
        child.name,
        usDay(d.day),
        serviceName(d.code),
        d.code,
        hrs(d.timesheetUnits),
        d.timesheetUnits,
        hrs(d.paidUnits),
        d.paidUnits,
      ]
      if (isNotPaid(d)) {
        const u = unpaidUnits(d)
        notPaid.push([...base, hrs(u), u, d.paidAmount, whatHappened(d), d.deniedReason ?? ''])
      } else if (isCheckTimesheet(d)) {
        check.push([...base, d.paidAmount, whatHappened(d)])
      }
    }
  }
  if (notPaid.length === 1) notPaid.push(['Everything on the timesheets in these dates was paid.'])
  if (check.length === 1) check.push(['Every paid day has a matching timesheet.'])

  return [
    { name: 'Summary', rows: summary },
    { name: 'Not paid', rows: notPaid },
    { name: 'Paid, check timesheet', rows: check },
  ]
}
