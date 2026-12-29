/**
 * Reads what an insurance paid, from its PDF's text lines (see pdfText.ts).
 * Two layouts are known: an eMedNY (New York Medicaid) remittance statement,
 * and a claim's "Claim Details" page printed from the MVP provider portal.
 * A scanned statement has no text in it; scanParse.ts reads that.
 *
 * A Medicaid statement lists one line per child, service day and procedure code:
 *
 *   01 AB12345C DOE AB12345C 26301-000000001-3-0 10/18/26 97153 16.000 400.00 154.08 PAID
 *
 * Units are 15 minutes. A corrected claim prints twice with status ADJT: the
 * old numbers as negatives ("16.000-"), then the new ones, so adding every
 * line of every statement gives what was really paid in the end.
 *
 * An MVP page is one claim for one child, with one row per service day. The
 * two dates (from, to) are printed above and below their row.
 */

export type RemittanceStatus = 'PAID' | 'DENY' | 'ADJT' | 'VOID' | 'PEND'
export type Payer = 'MEDICAID' | 'MVP'

export interface RemittanceLineData {
  memberId: string
  memberName: string
  claimNo: string
  /** YYYY-MM-DD */
  serviceDate: string
  /** Procedure (CPT) code; '' on a denied claim that printed none. */
  code: string
  /** Negative on the reversed half of a correction. */
  units: number
  charged: number
  paid: number
  status: RemittanceStatus
  /** Whatever follows the status: denial codes, "ORIG PD 10/21/2026". */
  detail: string
}

export interface ParsedRemittance {
  payer: Payer
  /** Medicaid's remittance number, or MVP's claim number. */
  documentNo: string
  /** YYYY-MM-DD: the statement's own date, or the date of MVP's check. */
  statementDate: string
  netPaid: number
  lines: RemittanceLineData[]
}

export type ParseResult =
  | { ok: true; statement: ParsedRemittance }
  | { ok: false; error: string }

const fail = (error: string): ParseResult => ({ ok: false, error })

function amount(text: string): number {
  const value = Number(text.replace(/[,-]/g, ''))
  return text.includes('-') ? -value : value
}

const cents = (n: number) => Math.round(n * 100)

/** "MM/DD/YYYY" match groups as YYYY-MM-DD. */
const isoDate = (m: RegExpMatchArray | null | undefined) => (m ? `${m[3]}-${m[1]}-${m[2]}` : null)

/** Lines whose units and dollars count. Denied and pending lines paid nothing. */
export function countsAsPaid(status: string): boolean {
  return status === 'PAID' || status === 'ADJT' || status === 'VOID'
}

/** The PDF holds pictures of the pages and (almost) no text: see scanText.ts. */
export const isScan = (textLines: string[]) => textLines.join('').replace(/\s/g, '').length < 300

export function parseRemittance(textLines: string[]): ParseResult {
  const text = textLines.join('\n')
  if (/MVP Health Care/i.test(text) && /Claim Details/i.test(text)) return parseMvpClaim(textLines, text)
  if (/REMITTANCE NO/.test(text)) return parseMedicaid(textLines, text)
  return fail('This is not a Medicaid (eMedNY) remittance statement or an MVP Claim Details page.')
}

/** Never take numbers that were not all read, or that disagree with the insurance's own total. */
function checked(statement: ParsedRemittance, unread: number): ParseResult {
  if (unread > 0) {
    return fail(`${unread} line(s) could not be read, so nothing was taken from this file.`)
  }
  const sum = statement.lines.filter((l) => countsAsPaid(l.status)).reduce((n, l) => n + cents(l.paid), 0)
  if (sum !== cents(statement.netPaid)) {
    const added = (sum / 100).toFixed(2)
    const printed = statement.netPaid.toFixed(2)
    return fail(
      `The lines add up to $${added} but the total printed is $${printed}, so nothing was taken from this file.`
    )
  }
  return { ok: true, statement }
}

/* ── Medicaid (eMedNY) ── */

/**
 * Under a claim denied as a duplicate, the statement names the earlier claim it
 * collided with: no code, zero units, "CONF ORIG CLM PAID 05/07/2026". It is a
 * pointer, not a payment.
 */
const POINTER = /\s0?\.0+\s+0?\.00\s+0?\.00\s+CONF\b/
const CLAIM_NO = /\b\d{5}-\d{9}-\d-\d\b/
const AMOUNT = '-?[\\d,]*\\.\\d+-?'
const LINE = new RegExp(
  '^\\d{2}\\s+\\S+\\s+(\\S.*?)\\s+([A-Z]{2}\\d{5}[A-Z])\\s+(\\d{5}-\\d{9}-\\d-\\d)\\s+' +
    '(\\d{2})/(\\d{2})/(\\d{2})\\s+(?:([A-Z0-9]{5})\\s+)?' +
    `(${AMOUNT})\\s+(${AMOUNT})\\s+(${AMOUNT})\\s+` +
    '(PAID|DENY|ADJT|VOID|PEND)\\b\\s*(.*)$'
)

function parseMedicaid(textLines: string[], text: string): ParseResult {
  const documentNo = text.match(/REMITTANCE NO:?\s*(\d+)/)?.[1]
  const statementDate = isoDate(text.match(/\bDATE:?\s*(\d{2})\/(\d{2})\/(\d{4})/))
  const totals = Array.from(text.matchAll(new RegExp(`NET TOTAL PAID\\s+(${AMOUNT})`, 'g')))
  if (!documentNo || !statementDate || totals.length === 0) {
    return fail('This Medicaid statement is missing its number, date or total.')
  }

  const lines: RemittanceLineData[] = []
  let unread = 0
  for (const raw of textLines) {
    if (!CLAIM_NO.test(raw) || POINTER.test(raw)) continue
    const m = raw.trim().match(LINE)
    // A paid line must say which service it paid for.
    if (!m || (!m[7] && countsAsPaid(m[11]))) {
      unread++
      continue
    }
    lines.push({
      memberName: m[1],
      memberId: m[2],
      claimNo: m[3],
      serviceDate: `20${m[6]}-${m[4]}-${m[5]}`,
      code: m[7] ?? '',
      units: amount(m[8]),
      charged: amount(m[9]),
      paid: amount(m[10]),
      status: m[11] as RemittanceStatus,
      detail: m[12].trim(),
    })
  }

  const netPaid = amount(totals[totals.length - 1][1])
  return checked({ payer: 'MEDICAID', documentNo, statementDate, netPaid, lines }, unread)
}

/* ── MVP provider portal, "Claim Details" ── */

const MONEY = '\\$([\\d,]+\\.\\d{2})'
/**
 * "1 97153 - 12 6 $210.00 $57.78 $0.00 $0.00 $0.00 $0.00 $0.00 $57.78": row,
 * code, revenue code, place of service, units, charge, allowed, five
 * deductions, paid.
 */
const MVP_ROW = new RegExp(
  '^(\\d+)\\s+([A-Z0-9]{5})\\s+\\S+\\s+\\d{1,2}\\s+(\\d+(?:\\.\\d+)?)\\s+' +
    `${MONEY}(?:\\s+\\$[\\d,]+\\.\\d{2}){6}\\s+${MONEY}$`
)
const MVP_ROW_START = /^\d+\s+[A-Z0-9]{5}\s.*\$/
const DATE_ONLY = /^(\d{2})\/(\d{2})\/(\d{4})$/

function parseMvpClaim(textLines: string[], text: string): ParseResult {
  const head = text.match(/Claim Number:\s*(\S+) for (.+?) for service dates/)
  const memberId = text.match(/MVP ID:\s*(\d+)/)?.[1]
  const net = text.match(new RegExp(`Net Claim Paid:\\s*${MONEY}`))?.[1]
  if (!head || !memberId || !net) {
    return fail('This MVP page is missing the claim number, the MVP ID or the amount paid.')
  }
  const status = text.match(/\bStatus:\s*(.+)/)?.[1] ?? ''
  if (!/^Finalized/i.test(status)) {
    return fail(`MVP has not finished this claim (status: ${status || 'none'}). Upload it once it is finalized.`)
  }
  if (/revers|void/i.test(status)) {
    return fail(`MVP reversed this claim (status: ${status}), so nothing was taken from this file.`)
  }
  const statementDate =
    isoDate(text.match(/Check Date:\s*(\d{2})\/(\d{2})\/(\d{4})/)) ??
    isoDate(text.match(/Receipt Date:\s*(\d{2})\/(\d{2})\/(\d{4})/))
  if (!statementDate) return fail('This MVP page has no check date.')

  const lines: RemittanceLineData[] = []
  let unread = 0
  textLines.forEach((raw, i) => {
    if (!MVP_ROW_START.test(raw)) return
    const m = raw.match(MVP_ROW)
    const from = isoDate(textLines[i - 1]?.match(DATE_ONLY))
    const to = isoDate(textLines[i + 1]?.match(DATE_ONLY))
    // Rows are numbered from 1, so a gap means a page is missing. A row that
    // covers several days cannot be split into days.
    if (!m || !from || from !== to || Number(m[1]) !== lines.length + unread + 1) {
      unread++
      return
    }
    const paid = amount(m[5])
    lines.push({
      memberId,
      memberName: head[2].trim(),
      claimNo: head[1],
      serviceDate: from,
      code: m[2],
      units: Number(m[3]),
      charged: amount(m[4]),
      paid,
      status: paid > 0 ? 'PAID' : 'DENY',
      detail: paid > 0 ? '' : 'Paid $0.00',
    })
  })
  if (lines.length + unread === 0) return fail('No service days were found on this MVP page.')

  return checked({ payer: 'MVP', documentNo: head[1], statementDate, netPaid: amount(net), lines }, unread)
}
