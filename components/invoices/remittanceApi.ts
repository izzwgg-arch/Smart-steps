/**
 * Talks to /api/insurance-payments and says plainly what went wrong when an
 * answer cannot be read, instead of blaming the internet connection.
 *
 * 2026-12-10: every EOB a staff member uploaded reached the server and was read (200 in
 * the nginx log), yet the page said "could not be sent": the answer never
 * arrived as JSON on their computer. The office computers run an internet filter
 * (Meshimer) that has replaced this clinic's app answers with its own page
 * before. Now the page shows what was received, so it can be fixed at the filter.
 */

export interface Answer<T> {
  ok: boolean
  status: number
  body: T & { error?: string }
}

/** Shown when the server could not be reached at all. */
export const NO_ANSWER = 'Smart Steps did not answer. Check the internet connection and try again.'

/** Readable words of whatever came back instead (a filter's block page, an error page). */
function readable(text: string) {
  return text
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
}

/** What a person sees when something replaced Smart Steps' answer on the way to this computer. */
export function blockedMessage(status: number, type: string, text: string) {
  const said = readable(text)
  const what = /meshimer|restricted|blocked/i.test(said)
    ? 'The internet filter on this computer blocked it.'
    : 'Something on this computer or its internet connection changed it.'
  return (
    `Smart Steps answered, but this computer received something else (${status}${type ? `, ${type}` : ''}). ${what}` +
    (said ? ` It said: "${said}"` : '')
  )
}

export async function readReply<T>(res: Response): Promise<Answer<T>> {
  const text = await res.text()
  try {
    const body = JSON.parse(text)
    if (body && typeof body === 'object') return { ok: res.ok, status: res.status, body }
  } catch {}
  throw new Error(blockedMessage(res.status, (res.headers.get('content-type') ?? '').split(';')[0], text))
}

/** fetch + read. Throws an Error whose message is ready to show. */
export async function callApi<T>(url: string, init?: RequestInit): Promise<Answer<T>> {
  let res: Response
  try {
    res = await fetch(url, { cache: 'no-store', ...init })
  } catch {
    throw new Error(NO_ANSWER)
  }
  return readReply<T>(res)
}

/** The server's own error text, or a fallback. */
export const errorText = (body: { error?: unknown } | null | undefined, fallback: string) =>
  (body && typeof body.error === 'string' && body.error) || fallback
