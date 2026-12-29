/**
 * A scanned Medicaid (eMedNY) statement, from several independent readings of
 * the same pages (see scanText.ts). Pure: no files, no OCR.
 *
 * Text recognition misreads a digit now and then (77.04 as 77.06, 0 as O), so
 * no single reading is trusted. A value is taken only when most readings agree
 * on it, and the whole statement only when its lines add up to the total and to
 * the number of claims printed on it. Anything else asks for another reading,
 * and in the end refuses the file rather than guess.
 */
import { countsAsPaid, type ParseResult, type RemittanceLineData, type RemittanceStatus } from './parse'

/** One printed line. `y` is its height on the upright page, in points. */
export interface ScanRow {
  y: number
  text: string
}

export interface ScanPage {
  /** One list of lines per reading; every reading covers the whole page. */
  readings: ScanRow[][]
}

export type ScanResult = ParseResult & {
  /** Another reading could still settle it. */
  retry?: boolean
}

/** Printed lines are about 7 points apart. */
const SAME_LINE = 3

/* ── Letters and digits the recognition mixes up, fixed where only one kind can stand ── */

const AS_DIGIT: Record<string, string> = {
  O: '0', Q: '0', D: '0', I: '1', L: '1', Z: '2', A: '4', S: '5', G: '6', T: '7', B: '8',
}
const AS_LETTER: Record<string, string> = {
  '0': 'O', '1': 'I', '2': 'Z', '4': 'A', '5': 'S', '6': 'G', '7': 'Z', '8': 'B',
}

const digits = (s: string) => s.replace(/[A-Z]/g, (c) => AS_DIGIT[c] ?? c)
const isLetterPlace = (i: number) => i < 2 || i === 7 // AB12345C

/* ── Votes ── */

class Votes {
  private counts = new Map<string, number>()
  add(value: string | null | undefined, weight = 1) {
    if (value != null) this.counts.set(value, (this.counts.get(value) ?? 0) + weight)
  }
  get entries() {
    return Array.from(this.counts).sort((a, b) => b[1] - a[1])
  }
  /** What more than half of the readings say, and at least two of them. */
  get settled(): string | null {
    const total = this.entries.reduce((n, [, c]) => n + c, 0)
    const best = this.entries[0]
    return best && best[1] >= 2 && best[1] * 2 > total ? best[0] : null
  }
  get unanimous() {
    return this.counts.size === 1
  }
}

const vote = (values: (string | null | undefined)[]) => {
  const v = new Votes()
  values.forEach((x) => v.add(x))
  return v
}

/* ── One reading of one line ── */

const CLAIM = /([0-9A-Z]{5})-([0-9A-Z]{9})-([0-9A-Z])-([0-9A-Z])(?![0-9A-Z])/
const AMOUNT = /-?\d[\d,]*\.\d+-?|-?\.\d+-?/g
const MONEY = /^-?[\d,]*\.\d{2}-?$/
const UNITS = /^-?[\d,]*\.\d{3}-?$/

interface Reading {
  account?: string
  id?: string
  name?: string
  claimNo?: string
  day?: string
  code?: string
  /** Nothing at all is printed where the code goes. */
  noCode?: boolean
  units?: string
  charged?: string
  paid?: string
  negative: boolean
  status?: string
  pointer: boolean
  detail: string
}

const plain = (amount: string) => String(Math.abs(Number(amount.replace(/[,-]/g, ''))))

function validDay(mm: string, dd: string, yy: string): string | undefined {
  const day = `20${yy}-${mm}-${dd}`
  const d = new Date(`${day}T12:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day ? day : undefined
}

function readLine(raw: string): Reading | null {
  const text = raw.replace(/\s+/g, ' ').trim()
  const claim = text.match(CLAIM)
  if (!claim || claim.index === undefined) return null
  const before = text.slice(0, claim.index).trim().split(' ').filter((w) => /[0-9A-Z]/.test(w))
  const after = text.slice(claim.index + claim[0].length)

  const out: Reading = {
    negative: false,
    // "CONF ORIG CLM PAID 05/07/2026": names an earlier claim, not a payment.
    pointer: /\bCONF\b|\bCLM\b/.test(after),
    detail: '',
    claimNo: digits(claim[0]),
  }
  if (before.length > 0) out.id = before[before.length - 1]
  if (before.length > 3) {
    out.account = before[1]
    out.name = before.slice(2, -1).join(' ').replace(/[^A-Z' -]/g, '').trim() || undefined
  }

  const date = after.match(/^[^0-9A-Z]*([0-9A-Z]{2})[^0-9A-Z]([0-9A-Z]{2})[^0-9A-Z]([0-9A-Z]{2})(?![0-9A-Z])/)
  if (date) out.day = validDay(digits(date[1]), digits(date[2]), digits(date[3]))
  const rest = date ? after.slice(date[0].length) : after

  const amounts = Array.from(rest.matchAll(AMOUNT))
  if (amounts.length === 3) {
    const [units, charged, paid] = amounts.map((a) => a[0])
    if (UNITS.test(units)) out.units = plain(units)
    if (MONEY.test(charged)) out.charged = plain(charged)
    if (MONEY.test(paid)) out.paid = plain(paid)
    // The minus is small and easily lost, so one on any of the three will do.
    out.negative = amounts.some((a) => a[0].includes('-'))
  }
  const beforeAmounts = amounts.length ? rest.slice(0, amounts[0].index) : rest
  const words = beforeAmounts.split(/[^0-9A-Z]+/).filter(Boolean)
  // The sheets are folded through this column, which spoils the first digits.
  // Every ABA code is 97151 to 97158, so the end of it is enough.
  const aba = words.map((w) => w.match(/^\d{0,3}15([1-8])$/)?.[1]).find(Boolean)
  out.code = aba ? `9715${aba}` : words.find((w) => /^(\d{5}|[A-Z]\d{4})$/.test(w))
  out.noCode = !!date && amounts.length === 3 && words.length === 0

  const last = amounts[amounts.length - 1]
  const tail = last ? rest.slice(last.index! + last[0].length) : rest
  const status = tail.match(/\b(PAID|DENY|ADJT|VOID|PEND)\b\s*(.*)$/)
  if (status && !out.pointer) {
    out.status = status[1]
    out.detail = status[2]
  }
  return out
}

/* ── One printed line, from all its readings ── */

interface Line {
  page: number
  readings: Reading[]
}

function linesOf(page: ScanPage, number: number): Line[] {
  const all = page.readings.flatMap((rows, pass) =>
    rows.flatMap((row) => {
      const reading = readLine(row.text)
      return reading ? [{ y: row.y, pass, reading }] : []
    })
  )
  all.sort((a, b) => a.y - b.y)
  const lines: { y: number; passes: Set<number>; readings: Reading[] }[] = []
  for (const { y, pass, reading } of all) {
    const line = lines[lines.length - 1]
    if (line && !line.passes.has(pass) && y - line.y <= SAME_LINE) {
      line.passes.add(pass)
      line.readings.push(reading)
    } else {
      lines.push({ y, passes: new Set([pass]), readings: [reading] })
    }
  }
  return lines.map((l) => ({ page: number, readings: l.readings }))
}

/** How many places differ; Infinity when the lengths do. */
function distance(a: string, b: string): number {
  if (a.length !== b.length) return Infinity
  let n = 0
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++
  return n
}

/**
 * The insurance ID of one claim. It is printed twice on every line of the
 * claim, so each of its eight places has many readings. A character of the
 * wrong kind (O where a digit stands) counts for little.
 */
function claimId(readings: Reading[]): string | null {
  const places = Array.from({ length: 8 }, () => new Votes())
  for (const r of readings) {
    // The clinic's account number is the same ID. In case it ever is not, it
    // helps only when it looks like one.
    const looksLikeId = (w?: string) => !!w && /^[A-Z]{2}\d{5}[A-Z]$/.test(w)
    const close = !!r.account && !!r.id && distance(digits(r.account), digits(r.id)) <= 2
    const words = [r.id, looksLikeId(r.account) || close ? r.account : undefined]
    for (const word of words) {
      if (word?.length !== 8) continue
      for (let i = 0; i < 8; i++) {
        const right = isLetterPlace(i) ? /[A-Z]/.test(word[i]) : /\d/.test(word[i])
        const fixed = right ? word[i] : (isLetterPlace(i) ? AS_LETTER : AS_DIGIT)[word[i]]
        places[i].add(fixed, right ? 1 : 0.25)
      }
    }
  }
  let id = ''
  for (const place of places) {
    const [best, second] = place.entries
    if (!best || best[1] < 1 || best[1] < 2 * (second?.[1] ?? 0)) return null
    id += best[0]
  }
  return id
}

/** Printed W's are narrow and often read as H, N or K; a real H is not read as W. */
function bestName(names: string[]): string {
  const votes = vote(names).entries
  if (votes.length === 0) return ''
  const total = votes.reduce((n, [, c]) => n + c, 0)
  const top = votes[0][0]
  const withW = votes.find(
    ([name, c]) =>
      name !== top &&
      (c >= 2 || c * 6 >= total) &&
      name.length === top.length &&
      Array.from(name).every((ch, i) => ch === top[i] || ch === 'W')
  )
  return (withW ?? votes[0])[0]
}

/* ── The whole statement ── */

const listOf = (items: (string | number)[]) =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`

const refuse = (error: string, retry = false): ScanResult => ({ ok: false, error, retry })

/** "NET TOTAL PAID 1,234.56 NUMBER OF CLAIMS 12", from the grand totals when they are there. */
function printedTotal(pages: ScanPage[], label: string) {
  const line = new RegExp(`${label}\\s+(-?[\\d,]*\\.\\d{2}-?)(?:\\s+NUMBER\\s+\\S+\\s+CLAIMS\\s+([0-9A-Z]+))?`)
  const collect = (from: ScanPage[]) => {
    const amount = new Votes()
    const claims = new Votes()
    for (const row of from.flatMap((p) => p.readings.flat())) {
      const m = row.text.replace(/\s+/g, ' ').match(line)
      if (!m) continue
      amount.add((m[1].includes('-') ? '-' : '') + plain(m[1]))
      if (m[2] && /^\d+$/.test(digits(m[2]))) claims.add(String(Number(digits(m[2]))))
    }
    return { amount: amount.settled, claims: claims.settled }
  }
  const grand = collect(pages.filter((p) => p.readings.some((r) => r.some((l) => /GRAND TOTALS/.test(l.text)))))
  const all = collect(pages)
  return { amount: grand.amount ?? all.amount, claims: grand.claims ?? all.claims }
}

export function parseScan(pages: ScanPage[]): ScanResult {
  const texts = pages.map((p) => p.readings.map((rows) => rows.map((r) => r.text.replace(/\s+/g, ' ')).join('\n')))
  const each = (find: RegExp) => texts.flatMap((page) => page.map((t) => t.match(find)))

  const documentNos = vote(each(/REMITTANCE NO:? *(\d{8,})/).map((m) => m?.[1]))
  const documentNo = documentNos.settled
  const statementDate = vote(
    each(/\bDATE:? *(\d{2})\/(\d{2})\/20(\d{2})/).map((m) => m && validDay(m[1], m[2], m[3]))
  ).settled
  const net = printedTotal(pages, 'NET TOTAL PAID')
  const lines = pages.flatMap((p, i) => linesOf(p, i + 1))
  if (lines.length === 0 && documentNos.entries.length === 0) {
    return refuse('This is a scan, and it is not a Medicaid (eMedNY) remittance statement that can be read.')
  }
  if (!documentNo || !statementDate || net.amount === null) {
    return refuse('The number, date or total on this scan could not be read.', true)
  }

  const own = lines.filter((l) => l.readings.filter((r) => r.pointer).length * 2 < l.readings.length)

  // Lines of one claim share its number; a line that could not settle its own
  // takes its neighbour's when that is the same but for a character or two.
  const claimNos = own.map((l) => vote(l.readings.map((r) => r.claimNo)).settled)
  own.forEach((l, i) => {
    if (claimNos[i]) return
    const near = [claimNos[i - 1], claimNos[i + 1]].find(
      (c) => c && l.readings.some((r) => r.claimNo && distance(r.claimNo, c) <= 2)
    )
    claimNos[i] = near ?? null
  })
  const byClaim = new Map<string, Reading[]>()
  own.forEach((l, i) => {
    const claimNo = claimNos[i]
    if (claimNo) byClaim.set(claimNo, [...(byClaim.get(claimNo) ?? []), ...l.readings])
  })
  const idOf = new Map(Array.from(byClaim, ([claimNo, readings]) => [claimNo, claimId(readings)]))
  const namesOf = new Map<string, string[]>()
  for (const [claimNo, readings] of Array.from(byClaim)) {
    const id = idOf.get(claimNo)
    if (id) namesOf.set(id, [...(namesOf.get(id) ?? []), ...readings.flatMap((r) => (r.name ? [r.name] : []))])
  }

  // Units, charge and payment hang together: what one unit is charged and paid
  // is the same from line to line. So where one of the three is not settled, or
  // gives a price no other line has, the reading with a usual price is right.
  const amountsOf = own.map((l) => {
    const [units, charged, paid] = (['units', 'charged', 'paid'] as const).map((k) => vote(l.readings.map((r) => r[k])))
    return { units, charged, paid }
  })
  const prices = new Map<string, number>()
  const price = (units: string, charged: string, paid: string) =>
    `${(Number(charged) / Number(units)).toFixed(3)} ${(Number(paid) / Number(units)).toFixed(3)}`
  for (const { units, charged, paid } of amountsOf) {
    if (!Number(units.settled) || charged.settled === null || paid.settled === null) continue
    const key = price(units.settled!, charged.settled, paid.settled)
    prices.set(key, (prices.get(key) ?? 0) + 1)
  }
  const usual = (u: string, c: string, p: string) =>
    Number(u) > 0 && Number(p) > 0 && (prices.get(price(u, c, p)) ?? 0) >= 2
  const settleAmounts = ({ units, charged, paid }: (typeof amountsOf)[number]): [string, string, string] | null => {
    const all = (v: Votes) => v.entries.map(([value]) => value)
    const fitting = (options: (v: Votes) => string[]) =>
      options(units).flatMap((u) =>
        options(charged).flatMap((c) =>
          options(paid)
            .filter((p) => usual(u, c, p))
            .map((p): [string, string, string] => [u, c, p])
        )
      )
    const known = fitting((v) => (v.settled !== null ? [v.settled] : all(v)))
    if (known.length === 1) return known[0]
    if (units.settled === null || charged.settled === null || paid.settled === null) return null
    // Nothing paid, or an unusual price: right unless one other reading has a usual price.
    const other = Number(paid.settled) > 0 ? fitting(all) : []
    return other.length === 1 ? other[0] : [units.settled, charged.settled, paid.settled]
  }

  // A code on the fold of the paper may be clear in one reading only. That is
  // enough when every other line of the claim has the same code.
  const codes = own.map((l) => vote(l.readings.map((r) => r.code)))
  const codeOf = (i: number): string | null => {
    if (codes[i].settled !== null) return codes[i].settled
    const only = codes[i].unanimous ? codes[i].entries[0][0] : null
    const others = own.flatMap((_, j) => (j !== i && claimNos[j] === claimNos[i] ? [codes[j].settled] : []))
    return only !== null && others.length >= 2 && others.every((c) => c === only) ? only : null
  }

  const unread: number[] = [] // the page of each line that is not settled
  const settled: (RemittanceLineData & { page: number; sure: boolean })[] = []
  own.forEach((l, i) => {
    const pick = (get: (r: Reading) => string | undefined) => vote(l.readings.map(get))
    const claimNo = claimNos[i]
    const memberId = claimNo && idOf.get(claimNo)
    // No service is later than its claim, or years before it.
    const sent = claimNo ? claimDay(claimNo) : ''
    const serviceDate = pick((r) =>
      r.day && r.day <= sent && Number(sent.slice(0, 4)) - Number(r.day.slice(0, 4)) <= 2 ? r.day : undefined
    ).settled
    const status = pick((r) => r.status).settled as RemittanceStatus | null
    // Only a denied line may have no code.
    const code = codeOf(i) ?? (status === 'DENY' && l.readings.every((r) => r.noCode) ? '' : null)
    const amounts = settleAmounts(amountsOf[i])
    if (!claimNo || !memberId || !serviceDate || code === null || !status || !amounts) {
      unread.push(l.page)
      return
    }
    const [units, charged, paid] = amounts.map(Number)
    const counted = l.readings.filter((r) => r.units !== undefined)
    const sign = counted.filter((r) => r.negative).length * 2 > counted.length ? -1 : 1
    settled.push({
      memberId,
      memberName: bestName(namesOf.get(memberId) ?? []),
      claimNo,
      serviceDate,
      code,
      units: sign * units,
      charged: sign * charged,
      paid: sign * paid,
      status,
      detail: detailOf(status, l.readings),
      page: l.page,
      sure: amountsOf[i].units.unanimous && counted.length > 2,
    })
  })

  // Units are not part of any printed total, so units at a charge per unit that
  // no other line has count only when every reading agrees on them.
  const rate = (l: { units: number; charged: number }) => (l.charged / l.units).toFixed(3)
  const rates = vote(settled.map(rate)).entries
  settled.forEach((l) => {
    if (l.units && l.charged && !l.sure && rates.some(([r, times]) => times === 1 && r === rate(l))) unread.push(l.page)
  })

  // No claim bills one service twice on one day, so of two such lines one was
  // misread. Dates and codes are in no printed total either.
  const billed = new Set<string>()
  settled.forEach((l) => {
    const key = [l.claimNo, l.serviceDate, l.code, l.status, Math.sign(l.units)].join(' ')
    if (billed.has(key)) unread.push(l.page)
    billed.add(key)
  })

  const cents = (n: number) => Math.round(n * 100)
  const counting = settled.filter((l) => countsAsPaid(l.status))
  const sum = counting.reduce((n, l) => n + cents(l.paid), 0)
  const denied = printedTotal(pages, 'TOTAL DENY').claims
  const deniedLines = settled.filter((l) => l.status === 'DENY').length
  const complete =
    sum === cents(Number(net.amount)) &&
    (net.claims === null || Number(net.claims) === counting.length) &&
    (denied === null || Number(denied) === deniedLines)

  if (unread.length > 0 || !complete) {
    const missing = missingPages(texts)
    // Lines we saw but could not read are not a missing page.
    const seen = counting.length + unread.length
    if (missing.length > 0 && net.claims !== null && seen < Number(net.claims)) {
      return refuse(
        `This scan is not complete: page ${listOf(missing)} of the statement ${missing.length > 1 ? 'are' : 'is'} not in it. ` +
          'Scan both sides of every sheet and upload it again. Nothing was taken from this file.',
        // The page may be there with its number misread.
        lines.length > 0
      )
    }
    if (unread.length > 0) {
      const where = Array.from(new Set(unread)).sort((a, b) => a - b)
      return refuse(
        `${unread.length} line(s) on page ${listOf(where)} of this scan could not be read for certain, so nothing was ` +
          'taken from this file. A sharper scan may work.',
        true
      )
    }
    return refuse(
      `The lines read from this scan add up to $${(sum / 100).toFixed(2)} for ${counting.length} claims, but it prints ` +
        `$${Number(net.amount).toFixed(2)}${net.claims ? ` for ${net.claims}` : ''}, so nothing was taken from this file.`,
      true
    )
  }

  return {
    ok: true,
    statement: {
      payer: 'MEDICAID',
      documentNo,
      statementDate,
      netPaid: Number(net.amount),
      lines: settled.map(({ page: _page, sure: _sure, ...line }) => line),
    },
  }
}

/** A claim number starts with the day it was sent (25079 = day 79 of 2025). No service is later. */
function claimDay(claimNo: string): string {
  const d = new Date(Date.UTC(2000 + Number(claimNo.slice(0, 2)), 0, Number(claimNo.slice(2, 5)), 12))
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10)
}

function detailOf(status: RemittanceStatus, readings: Reading[]): string {
  if (status === 'ADJT' || status === 'VOID') {
    const day = vote(readings.map((r) => r.detail.match(/PD (\d{2}\/\d{2}\/\d{4})/)?.[1])).settled
    return day ? `ORIG PD ${day}` : ''
  }
  return vote(readings.map((r) => (r.detail.match(/\b\d{5}\b/g) ?? []).join(' '))).settled ?? ''
}

/** Page numbers printed on the sheets, looking for a gap. */
function missingPages(texts: string[][]): number[] {
  const seen = new Set(
    texts.flatMap((page) => {
      const n = vote(page.map((t) => t.match(/\bPAGE: *0?(\d{1,2})\b/)?.[1])).settled
      return n ? [Number(n)] : []
    })
  )
  const last = Math.max(0, ...Array.from(seen))
  return Array.from({ length: last }, (_, i) => i + 1).filter((n) => !seen.has(n))
}
