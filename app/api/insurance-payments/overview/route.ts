import { NextRequest, NextResponse } from 'next/server'
import { loadOverview, remittanceUser } from '@/lib/remittance/server'

export const dynamic = 'force-dynamic'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Timesheet units next to paid units for every child linked to an insurance ID,
 * including timesheet days no uploaded file covers (not paid).
 */
export async function GET(request: NextRequest) {
  if (!(await remittanceUser())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const from = request.nextUrl.searchParams.get('from') ?? ''
  const to = request.nextUrl.searchParams.get('to') ?? ''
  if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to) {
    return NextResponse.json({ error: 'Choose a start and an end date.' }, { status: 400 })
  }
  return NextResponse.json({ from, to, children: await loadOverview(from, to) })
}
