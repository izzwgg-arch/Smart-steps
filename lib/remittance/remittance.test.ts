// Run: npm run test:remittance. Every name, ID and number here is made up.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  compareChild,
  netPaidByDay,
  suggestClient,
  timesheetUnitsByDay,
  type PaidLine,
  type TimesheetRow,
} from './compare'
import { parseRemittance } from './parse'

const FILLER = 'NOTICE: THIS COMMUNICATION AND ANY ATTACHMENTS MAY CONTAIN INFORMATION THAT IS PRIVILEGED. '.repeat(5)

const medicaid = (lines: string[], total: string) => [
  'TO: SAMPLE PROVIDER DATE: 11/02/2026',
  'REMITTANCE NO: 99000000001',
  FILLER,
  ...lines,
  `NET TOTAL PAID ${total} NUMBER OF CLAIMS ${lines.length}`,
]

const mvp = (rows: string[], net: string, status = 'Finalized/Payment-The claim/line has been paid.') => [
  '12/10/26, 11:33 AM Claim Details - MVP Health Care Provider Portal',
  'Claim Number: M00000000001 for SAM SAMPLE for service dates of 11/08/2026-11/09/2026',
  'MVP ID: 80000000000 Allowed: $154.08',
  `Net Claim Paid: ${net}`,
  'Receipt Date: 11/16/2026',
  'Check Date: 11/29/2026',
  `Status: ${status}`,
  FILLER,
  ...rows,
]
const mvpRow = (n: number, day: string, units: number, paid: string, to = day) => [
  day,
  `${n} 97153 - 12 ${units} $210.00 ${paid} $0.00 $0.00 $0.00 $0.00 $0.00 ${paid}`,
  to,
]

test('Medicaid: paid, denied and corrected lines', () => {
  const r = parseRemittance(
    medicaid(
      [
        '01 AA00000A SAMPLE AA00000A 26301-000000001-3-0 10/18/26 97153 16.000 400.00 154.08 PAID',
        '02 AA00000A SAMPLE AA00000A 26301-000000001-3-0 10/19/26 97155 4.000 100.00 0.00 DENY 00705',
        '00 AA00000A SAMPLE AA00000A 26127-000000009-3-0 10/19/26 0.000 0.00 0.00 CONF ORIG CLM PAID 05/07/2026',
        '01 BB00000B DE SAMPLE BB00000B 26308-000000002-3-1 10/21/26 97153 18.000- 350.00- 173.34- ADJT ORIG PD 11/04/2026',
        '01 BB00000B DE SAMPLE BB00000B 26308-000000002-3-2 10/21/26 97153 14.000 350.00 134.82 ADJT ORIG PD 11/04/2026',
      ],
      '115.56'
    )
  )
  assert.ok(r.ok)
  assert.equal(r.statement.payer, 'MEDICAID')
  assert.equal(r.statement.documentNo, '99000000001')
  assert.equal(r.statement.statementDate, '2026-11-02')
  assert.equal(r.statement.lines.length, 4)
  assert.equal(r.statement.lines[0].serviceDate, '2026-10-18')
  assert.equal(r.statement.lines[2].memberName, 'DE SAMPLE')
  assert.equal(r.statement.lines[2].units, -18)
})

test('nothing is taken when a line is unreadable or the total is off', () => {
  const good = '01 AA00000A SAMPLE AA00000A 26301-000000001-3-0 10/18/26 97153 16.000 400.00 154.08 PAID'
  const noCode = '02 AA00000A SAMPLE AA00000A 26301-000000001-3-0 10/19/26 4.000 100.00 0.00 PAID'
  assert.equal(parseRemittance(medicaid([good], '154.09')).ok, false)
  assert.equal(parseRemittance(medicaid([good, noCode], '154.08')).ok, false)
  assert.equal(parseRemittance(['x']).ok, false)
  assert.equal(parseRemittance([FILLER]).ok, false)
})

test('MVP: one claim page', () => {
  const r = parseRemittance(
    mvp([...mvpRow(1, '11/08/2026', 6, '$57.78'), ...mvpRow(2, '11/09/2026', 10, '$96.30')], '$154.08')
  )
  assert.ok(r.ok)
  assert.equal(r.statement.payer, 'MVP')
  assert.equal(r.statement.documentNo, 'M00000000001')
  assert.equal(r.statement.statementDate, '2026-11-29')
  assert.deepEqual(
    r.statement.lines.map((l) => [l.memberId, l.memberName, l.serviceDate, l.units, l.paid, l.status]),
    [
      ['80000000000', 'SAM SAMPLE', '2026-11-08', 6, 57.78, 'PAID'],
      ['80000000000', 'SAM SAMPLE', '2026-11-09', 10, 96.3, 'PAID'],
    ]
  )
})

test('MVP: a missing page, a row over several days, or an open claim is refused', () => {
  const row1 = mvpRow(1, '11/08/2026', 6, '$57.78')
  assert.equal(parseRemittance(mvp(mvpRow(2, '11/09/2026', 10, '$96.30'), '$96.30')).ok, false)
  assert.equal(parseRemittance(mvp(mvpRow(1, '11/08/2026', 6, '$57.78', '11/09/2026'), '$57.78')).ok, false)
  assert.equal(parseRemittance(mvp(row1, '$57.78', 'Pending/In Process')).ok, false)
  assert.equal(parseRemittance(mvp(row1, '$57.78', 'Finalized/Reversal')).ok, false)
})

const line = (over: Partial<PaidLine>): PaidLine => ({
  memberId: 'AA00000A',
  memberName: 'SAMPLE',
  serviceDate: '2026-10-18',
  code: '97153',
  units: 16,
  paid: 154.08,
  status: 'PAID',
  detail: '',
  ...over,
})
const sheet = (over: Partial<TimesheetRow>): TimesheetRow => ({
  clientId: 'c1',
  day: '2026-10-18',
  service: 'DirectCare',
  source: 'REGULAR',
  units: 16,
  ...over,
})

test('corrections cancel out, whatever order the files come in', () => {
  const lines = [
    line({ units: 14, paid: 134.82, status: 'ADJT' }),
    line({ units: -18, paid: -173.34, status: 'ADJT' }),
    line({ units: 18, paid: 173.34 }),
  ]
  const [day] = netPaidByDay(lines)
  assert.deepEqual([day.units, day.amount], [14, 134.82])
  // The reversal of a payment that was never uploaded is not a negative payment.
  assert.equal(netPaidByDay([line({ units: -18, paid: -173.34, status: 'VOID' })])[0].units, 0)
})

test('supervision written on both timesheets counts once', () => {
  const units = timesheetUnitsByDay([
    sheet({ service: 'Supervision', source: 'REGULAR', units: 4 }),
    sheet({ service: 'Supervision', source: 'BCBA', units: 4 }),
    sheet({ day: '2026-10-19', service: 'Supervision', source: 'REGULAR', units: 8 }),
    sheet({ units: 10 }),
    sheet({ units: 6 }),
  ])
  assert.equal(units.get('c1|2026-10-18|97155'), 4)
  assert.equal(units.get('c1|2026-10-19|97155'), 8)
  assert.equal(units.get('c1|2026-10-18|97153'), 16)
})

test('each day gets the right status', () => {
  const day = (n: number) => `2026-10-${n}`
  const paid = netPaidByDay([
    line({ serviceDate: day(18) }),
    line({ serviceDate: day(19), units: 10 }),
    line({ serviceDate: day(20), units: 20 }),
    line({ serviceDate: day(21) }),
    line({ serviceDate: day(22), paid: 0, status: 'DENY', detail: '00705' }),
    // Denied as a duplicate of a claim that was paid: still paid.
    line({ serviceDate: day(23) }),
    line({ serviceDate: day(23), paid: 0, status: 'DENY', detail: '00705' }),
  ])
  const units = timesheetUnitsByDay([18, 19, 20, 22, 23, 25].map((n) => sheet({ day: day(n) })))
  const statuses = (all: boolean) => compareChild('c1', paid, units, all).map((d) => d.status)
  const onFile = ['match', 'paid_less', 'paid_more', 'no_timesheet', 'denied', 'match']
  assert.deepEqual(statuses(false), onFile)
  // The 21st (paid, no timesheet) and the 25th (timesheet, not paid) hold the
  // same hours, but four days apart is too far to call them one session.
  assert.deepEqual(statuses(true), [...onFile, 'not_paid'])
})

test('two children with one last name are told apart by their days', () => {
  const clients = [
    { id: 'c1', name: 'Anna Sample' },
    { id: 'c2', name: 'Ben Sample' },
    { id: 'c3', name: 'Cora Other' },
  ]
  const days = [18, 19, 20].map((n) => `2026-10-${n}`)
  const units = timesheetUnitsByDay([
    ...days.map((day) => sheet({ clientId: 'c1', day, units: 12 })),
    ...days.map((day) => sheet({ clientId: 'c2', day, units: 16 })),
  ])
  const paid = netPaidByDay(days.map((serviceDate) => line({ serviceDate })))
  assert.equal(suggestClient('SAMPLE', paid, units, clients)?.clientId, 'c2')
  // No timesheets to go by: a shared last name is not enough, a unique or full name is.
  assert.equal(suggestClient('SAMPLE', paid, new Map(), clients), null)
  assert.equal(suggestClient('OTHER', paid, new Map(), clients)?.clientId, 'c3')
  assert.equal(suggestClient('ANNA SAMPLE', paid, new Map(), clients)?.clientId, 'c1')
})

test('report: not-paid days, denied lines, and paid days with no timesheet go to the right sheets', async () => {
  const { buildUnpaidReport } = await import('./report')
  const day = (d: string, code: string, ts: number, paid: number, status: any, deniedReason: string | null = null) => ({
    day: d, code, timesheetUnits: ts, paidUnits: paid, paidAmount: paid * 10, status, deniedReason,
  })
  const sheets = buildUnpaidReport(
    [
      {
        clientId: 'c1',
        name: 'Sample Child',
        days: [
          day('2026-09-01', '97153', 16, 16, 'match'),
          day('2026-09-02', '97153', 16, 0, 'not_paid'),
          day('2026-09-03', '97155', 4, 2, 'paid_less'),
          day('2026-09-04', '97156', 4, 0, 'denied', 'Duplicate claim'),
          day('2026-09-05', '97151', 0, 8, 'no_timesheet'),
        ],
      },
    ],
    '2026-09-01',
    '2026-09-30'
  )
  const [summary, notPaid, check] = sheets
  assert.deepEqual(sheets.map((s) => s.name), ['Summary', 'Not paid', 'Paid, check timesheet'])
  assert.deepEqual(
    notPaid.rows.slice(1).map((r) => [r[1], r[3], r[8], r[11], r[12]]),
    [
      ['09/02/2026', '97153', 4, 'No payment on file', ''],
      ['09/03/2026', '97155', 0.5, 'Paid less than timesheet', ''],
      ['09/04/2026', '97156', 1, 'Denied', 'Duplicate claim'],
    ]
  )
  assert.deepEqual(check.rows.slice(1).map((r) => [r[1], r[3], r[9]]), [['09/05/2026', '97151', 'Paid, but no timesheet for this day']])
  const total = summary.rows[summary.rows.length - 1]
  assert.deepEqual(total.slice(3, 6), [10, 6.5, 5.5]) // hours: timesheet, paid, not paid
})

test('report: an empty period says so instead of showing a bare header', async () => {
  const { buildUnpaidReport } = await import('./report')
  const [, notPaid, check] = buildUnpaidReport([], '2026-09-01', '2026-09-30')
  assert.equal(notPaid.rows[1][0], 'Everything on the timesheets in these dates was paid.')
  assert.equal(check.rows[1][0], 'Every paid day has a matching timesheet.')
})

test('date shift: a payment under a nearby date pairs with the unpaid timesheet of the same hours', async () => {
  const { pairDateShifts, unpaidUnits } = await import('./compare')
  const d = (day: string, code: string, ts: number, paid: number, status: any) =>
    ({ day, code, timesheetUnits: ts, paidUnits: paid, paidAmount: paid * 10, status, deniedReason: null }) as any
  const out = pairDateShifts([
    d('2026-09-01', '97153', 16, 0, 'not_paid'),
    d('2026-09-03', '97153', 0, 16, 'no_timesheet'),
    d('2026-09-10', '97155', 4, 0, 'not_paid'),
    d('2026-09-12', '97155', 4, 8, 'paid_more'),
  ])
  assert.deepEqual(
    out.map((x) => [x.day, x.status, x.pairedDay]),
    [
      ['2026-09-01', 'date_differs', '2026-09-03'],
      ['2026-09-03', 'date_differs', '2026-09-01'],
      ['2026-09-10', 'date_differs', '2026-09-12'],
      ['2026-09-12', 'date_differs', '2026-09-10'],
    ]
  )
  assert.equal(out.reduce((n, x) => n + unpaidUnits(x), 0), 0)
})

test('date shift: never pairs different hours, a different code, a denied day, or days too far apart', async () => {
  const { pairDateShifts } = await import('./compare')
  const d = (day: string, code: string, ts: number, paid: number, status: any) =>
    ({ day, code, timesheetUnits: ts, paidUnits: paid, paidAmount: 0, status, deniedReason: null }) as any
  const out = pairDateShifts([
    d('2026-09-01', '97153', 12, 0, 'not_paid'), // different hours
    d('2026-09-02', '97155', 16, 0, 'not_paid'), // different code
    d('2026-09-03', '97153', 16, 0, 'denied'), // insurance refused that date
    d('2026-09-12', '97153', 16, 0, 'not_paid'), // a week away: same weekday, likely chance
    d('2026-09-05', '97153', 0, 16, 'no_timesheet'),
  ])
  assert.ok(out.every((x) => x.status !== 'date_differs'))
})

test('date shift: the nearest day wins, and each unpaid day pairs once', async () => {
  const { pairDateShifts } = await import('./compare')
  const d = (day: string, ts: number, paid: number, status: any) =>
    ({ day, code: '97153', timesheetUnits: ts, paidUnits: paid, paidAmount: 0, status, deniedReason: null }) as any
  const out = pairDateShifts([
    d('2026-09-03', 16, 0, 'not_paid'),
    d('2026-09-04', 16, 0, 'not_paid'),
    d('2026-09-05', 0, 16, 'no_timesheet'),
    d('2026-09-06', 0, 16, 'no_timesheet'),
  ])
  const pair = Object.fromEntries(out.map((x) => [x.day, x.pairedDay ?? null]))
  assert.equal(pair['2026-09-05'], '2026-09-04')
  assert.equal(pair['2026-09-06'], '2026-09-03')
})

test('compareChild pairs across the timesheet map; the report counts the pair as paid, not as not paid', async () => {
  const { compareChild } = await import('./compare')
  const { buildUnpaidReport } = await import('./report')
  const ts = new Map([['c1|2026-09-01|97153', 16]])
  const days = compareChild('c1', [{ memberId: 'M', day: '2026-09-02', code: '97153', units: 16, amount: 300, deniedReason: null }], ts, true)
  assert.deepEqual(days.map((x) => [x.day, x.status]), [['2026-09-01', 'date_differs'], ['2026-09-02', 'date_differs']])
  const [summary, notPaid, check] = buildUnpaidReport([{ clientId: 'c1', name: 'Sample Child', days }], '2026-09-01', '2026-09-30')
  assert.equal(notPaid.rows[1][0], 'Everything on the timesheets in these dates was paid.')
  assert.equal(check.rows.length, 3)
  assert.match(String(check.rows[1][9]), /probably paid under 09\/02\/2026/)
  assert.equal(summary.rows[summary.rows.length - 1][5], 0) // hours not paid
})
