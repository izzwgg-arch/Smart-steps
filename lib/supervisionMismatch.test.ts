// Run: npm run test:sv-mismatch. Every ID here is made up.
import assert from 'node:assert/strict'
import test from 'node:test'
import { findSvMismatches, type SvEntry, type SvSheet } from './supervisionMismatch'

const regularSheet = (over: Partial<SvSheet> = {}): SvSheet => ({
  id: 'ts-reg',
  clientId: 'client-1',
  isBCBA: false,
  serviceType: null,
  startDate: '2026-12-15',
  endDate: '2026-12-19',
  ...over,
})

const bcbaSheet = (over: Partial<SvSheet> = {}): SvSheet => ({
  id: 'ts-bcba',
  clientId: 'client-1',
  isBCBA: true,
  serviceType: 'Supervision',
  startDate: '2026-12-15',
  endDate: '2026-12-19',
  ...over,
})

const sv = (over: Partial<SvEntry> = {}): SvEntry => ({
  timesheetId: 'ts-reg',
  clientId: 'client-1',
  source: 'REGULAR',
  date: '2026-12-16',
  startTime: '14:00',
  endTime: '15:00',
  ...over,
})

const bcbaSv = (over: Partial<SvEntry> = {}): SvEntry =>
  sv({ timesheetId: 'ts-bcba', source: 'BCBA', ...over })

test('matching times on both sides flag nothing', () => {
  const result = findSvMismatches([regularSheet(), bcbaSheet()], [sv(), bcbaSv()])
  assert.deepEqual(result, {})
})

test('therapist SV with no BCBA entry flags both sheets', () => {
  const result = findSvMismatches([regularSheet(), bcbaSheet()], [sv()])
  assert.deepEqual(result['ts-reg'], [
    { date: '2026-12-16', startTime: '14:00', endTime: '15:00', missingOn: 'BCBA' },
  ])
  // The BCBA's supervision sheet covering that client and day shows it too.
  assert.deepEqual(result['ts-bcba'], [
    { date: '2026-12-16', startTime: '14:00', endTime: '15:00', missingOn: 'BCBA' },
  ])
})

test('BCBA supervision with no therapist SV flags both sheets', () => {
  const result = findSvMismatches([regularSheet(), bcbaSheet()], [bcbaSv()])
  assert.deepEqual(result['ts-bcba'], [
    { date: '2026-12-16', startTime: '14:00', endTime: '15:00', missingOn: 'REGULAR' },
  ])
  assert.deepEqual(result['ts-reg'], [
    { date: '2026-12-16', startTime: '14:00', endTime: '15:00', missingOn: 'REGULAR' },
  ])
})

test('different times are two mismatches, not one', () => {
  const result = findSvMismatches(
    [regularSheet(), bcbaSheet()],
    [sv({ endTime: '14:30' }), bcbaSv()]
  )
  assert.deepEqual(result['ts-reg'], [
    { date: '2026-12-16', startTime: '14:00', endTime: '14:30', missingOn: 'BCBA' },
    { date: '2026-12-16', startTime: '14:00', endTime: '15:00', missingOn: 'REGULAR' },
  ])
  assert.deepEqual(result['ts-bcba'], [
    { date: '2026-12-16', startTime: '14:00', endTime: '14:30', missingOn: 'BCBA' },
    { date: '2026-12-16', startTime: '14:00', endTime: '15:00', missingOn: 'REGULAR' },
  ])
})

test('another client or another week does not flag a sheet', () => {
  const result = findSvMismatches(
    [regularSheet()],
    [
      bcbaSv({ clientId: 'client-2' }),
      bcbaSv({ date: '2026-12-25' }),
    ]
  )
  assert.deepEqual(result, {})
})

test('a match from any therapist clears the BCBA entry', () => {
  // Two regular sheets for the client; only one holds the SV — that is fine.
  const other = regularSheet({ id: 'ts-reg-2' })
  const result = findSvMismatches(
    [regularSheet(), other, bcbaSheet()],
    [sv({ timesheetId: 'ts-reg-2' }), bcbaSv()]
  )
  assert.deepEqual(result, {})
})

test('a non-supervision BCBA sheet is not flagged for coverage, but its own stray entry is', () => {
  const assessment = bcbaSheet({ id: 'ts-bcba-assess', serviceType: 'Assessment' })
  // Lone therapist SV: must not flag the assessment sheet.
  assert.deepEqual(findSvMismatches([assessment], [sv()]), {})
  // A per-entry Supervision note on the assessment sheet still counts.
  const stray = bcbaSv({ timesheetId: 'ts-bcba-assess', startTime: '09:00', endTime: '10:00' })
  assert.deepEqual(findSvMismatches([assessment], [stray]), {
    'ts-bcba-assess': [
      { date: '2026-12-16', startTime: '09:00', endTime: '10:00', missingOn: 'REGULAR' },
    ],
  })
})

test('a BCBA sheet that stores the service type per entry is flagged for a missing SV', () => {
  const untyped = bcbaSheet({ serviceType: null })
  const result = findSvMismatches([regularSheet(), untyped], [sv()])
  const expected = [{ date: '2026-12-16', startTime: '14:00', endTime: '15:00', missingOn: 'BCBA' }]
  assert.deepEqual(result['ts-bcba'], expected)
  assert.deepEqual(result['ts-reg'], expected)
  assert.deepEqual(findSvMismatches([regularSheet(), untyped], [sv(), bcbaSv()]), {})
})
