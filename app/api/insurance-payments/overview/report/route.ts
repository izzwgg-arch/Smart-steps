import { NextRequest, NextResponse } from 'next/server'
import * as XLSX from 'xlsx'
import { buildUnpaidReport } from '@/lib/remittance/report'
import { loadOverview, remittanceUser } from '@/lib/remittance/server'

export const dynamic = 'force-dynamic'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** The paid-vs-timesheets view as an Excel file: what was not paid, per day. */
export async function GET(request: NextRequest) {
  if (!(await remittanceUser())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const from = request.nextUrl.searchParams.get('from') ?? ''
  const to = request.nextUrl.searchParams.get('to') ?? ''
  if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to) {
    return NextResponse.json({ error: 'Choose a start and an end date.' }, { status: 400 })
  }
  try {
    const workbook = XLSX.utils.book_new()
    for (const sheet of buildUnpaidReport(await loadOverview(from, to), from, to)) {
      const ws = XLSX.utils.aoa_to_sheet(sheet.rows)
      const widths: number[] = []
      for (const row of sheet.rows.slice(sheet.name === 'Summary' ? 4 : 0)) {
        row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 8, Math.min(40, String(cell).length + 2))))
      }
      ws['!cols'] = widths.map((wch) => ({ wch }))
      XLSX.utils.book_append_sheet(workbook, ws, sheet.name)
    }
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })
    return new NextResponse(buffer, {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="insurance-not-paid-${from}-to-${to}.xlsx"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (error) {
    console.error('[insurance-payments/overview/report] failed', error)
    return NextResponse.json({ error: 'The report could not be made.' }, { status: 500 })
  }
}
