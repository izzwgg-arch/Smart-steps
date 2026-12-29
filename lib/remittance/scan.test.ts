// Run: npm run test:remittance. Every name, ID and number here is made up.
import assert from 'node:assert/strict'
import test from 'node:test'
import { parseScan, type ScanPage } from './scanParse'
import { withPdfjs } from './pdfText'
import { rowsOf } from './scanText'

const TOTAL = 'NET TOTAL PAID 731.88 NUMBER OF CLAIMS 4'
const LINES = [
  '01 AA10000A WEXLER AA10000A 26301-000000001-3-0 10/18/26 97153 16.000 400.00 308.16 PAID',
  '02 AA10000A WEXLER AA10000A 26301-000000001-3-0 10/19/26 97155 4.000 100.00 77.04 PAID',
  '03 AA10000A WEXLER AA10000A 26301-000000001-3-0 10/20/26 97155 4.000 100.00 77.04 PAID',
  '01 BB20000B SAMPLE BB20000B 26302-000000002-3-0 10/19/26 97153 14.000 350.00 269.64 PAID',
  '02 BB20000B SAMPLE BB20000B 26302-000000002-3-0 10/20/26 4.000 100.00 0.00 DENY 00705',
]
const HEAD = ['PAGE: 1', 'DATE: 11/02/2026', 'REMITTANCE NO: 99000000001']

/** One reading: the true page with some of its text changed. */
const reading = (changes: [string, string][] = [], lines = LINES, total = TOTAL) =>
  [...HEAD, ...lines, total].map((text, i) => ({
    y: 50 + i * 7,
    text: changes.reduce((t, [from, to]) => t.replace(from, to), text),
  }))
const scan = (...readings: ReturnType<typeof reading>[]): ScanPage[] => [{ readings }]

test('scan: agreeing readings give every line', () => {
  const r = parseScan(scan(reading(), reading()))
  assert.ok(r.ok)
  assert.equal(r.statement.documentNo, '99000000001')
  assert.equal(r.statement.statementDate, '2026-11-02')
  assert.equal(r.statement.netPaid, 731.88)
  assert.equal(r.statement.lines.length, 5)
  assert.deepEqual(r.statement.lines[0], {
    memberId: 'AA10000A',
    memberName: 'WEXLER',
    claimNo: '26301-000000001-3-0',
    serviceDate: '2026-10-18',
    code: '97153',
    units: 16,
    charged: 400,
    paid: 308.16,
    status: 'PAID',
    detail: '',
  })
  assert.equal(r.statement.lines[4].status, 'DENY')
  assert.equal(r.statement.lines[4].code, '')
})

test('scan: one reading is never enough', () => {
  const r = parseScan(scan(reading()))
  assert.equal(r.ok, false)
  assert.equal(r.retry, true)
})

test('scan: a date read two ways asks for another reading, and the third decides', () => {
  const wrong = reading([['10/18/26', '10/16/26']])
  const two = parseScan(scan(reading(), wrong))
  assert.equal(two.ok, false)
  assert.equal(two.retry, true)
  const three = parseScan(scan(reading(), wrong, reading()))
  assert.ok(three.ok)
  assert.equal(three.statement.lines[0].serviceDate, '2026-10-18')
})

test('scan: letters for digits, a spoiled code and a misread amount are put right', () => {
  const r = parseScan(
    scan(
      reading([['AA10000A 26301', 'AAIOOOOA 263O1'], ['97153 16', '/153 16'], ['WEXLER', 'HEXLER']]),
      reading([['100.00 77.04', '100.00 77.06'], ['WEXLER', 'HEXLER']]),
      reading([['100.00 77.04', '100.00 77.06']]),
      reading()
    )
  )
  assert.ok(r.ok)
  assert.equal(r.statement.lines[0].memberId, 'AA10000A')
  assert.equal(r.statement.lines[0].memberName, 'WEXLER')
  assert.equal(r.statement.lines[0].code, '97153')
  assert.deepEqual(r.statement.lines.map((l) => l.paid), [308.16, 77.04, 77.04, 269.64, 0])
})

test('scan: a code clear in one reading counts only when the rest of the claim has it', () => {
  const spoiled = reading([['10/20/26 97155', '10/20/26 1']])
  // Lines 1 and 2 of that claim have different codes, so one reading decides nothing.
  assert.equal(parseScan(scan(reading(), spoiled, spoiled)).ok, false)
  const same = (r: ReturnType<typeof reading>) => r.map((row) => ({ ...row, text: row.text.replace('10/18/26 97153', '10/18/26 97155') }))
  const r = parseScan(scan(same(reading()), same(spoiled), same(spoiled)))
  assert.ok(r.ok)
  assert.equal(r.statement.lines[2].code, '97155')
})

test('scan: refused when the lines do not add up, or there are too few of them', () => {
  assert.equal(parseScan(scan(...Array(3).fill(reading([], LINES, TOTAL.replace('731.88', '731.86'))))).ok, false)
  assert.equal(parseScan(scan(...Array(3).fill(reading([], LINES, TOTAL.replace('CLAIMS 4', 'CLAIMS 5'))))).ok, false)
  assert.equal(parseScan(scan(...Array(3).fill(reading([], LINES.slice(1))))).ok, false)
})

test('scan: a page that was not scanned is named', () => {
  const last = [...HEAD, TOTAL].map((text, i) => ({ y: 50 + i * 7, text: text.replace('PAGE: 1', 'PAGE: 3') }))
  const first = HEAD.map((text, i) => ({ y: 50 + i * 7, text }))
  const r = parseScan([{ readings: [first, first] }, { readings: [last, last] }])
  assert.ok(!r.ok)
  assert.match(r.error, /page 2 of the statement is not in it/)
})

test('scan: something else than a statement is refused at once', () => {
  const page = [{ y: 50, text: 'DEAR PROVIDER' }]
  const r = parseScan(scan(page, page))
  assert.equal(r.ok, false)
  assert.ok(!r.retry)
})

test('scan: a tilted line recognised in two halves is one line again', () => {
  const word = (text: string, left: number, y: number, height = 5) => ({
    text, left, right: left + text.length * 5, y: y - left * 0.01, height,
  })
  const line = (y: number, n: number) => [word(`A${n}`, 50, y), word(`B${n}`, 200, y), word(`C${n}`, 400, y)]
  const rows = rowsOf([
    line(100, 1),
    line(107, 2).slice(0, 2),
    line(107, 2).slice(2),
    line(114, 3).map((w, i) => (i === 1 ? { ...w, text: 'B333', y: w.y + 4, height: 13 } : w)), // on a fold
    [word('.', 300, 110, 1)], // a speck
  ])
  assert.deepEqual(rows.map((r) => r.text), ['A1 B1 C1', 'A2 B2 C2', 'A3 B333 C3'])
})

test('pdf.js reads one file at a time, also after one that failed', async () => {
  const order: string[] = []
  const use = (name: string, fail = false) =>
    withPdfjs(async () => {
      order.push(`${name} in`)
      await new Promise((done) => setTimeout(done, 5))
      order.push(`${name} out`)
      if (fail) throw new Error(name)
      return name
    })
  const results = await Promise.allSettled([use('a', true), use('b'), use('c')])
  assert.deepEqual(results.map((r) => r.status), ['rejected', 'fulfilled', 'fulfilled'])
  assert.deepEqual(order, ['a in', 'a out', 'b in', 'b out', 'c in', 'c out'])
})
