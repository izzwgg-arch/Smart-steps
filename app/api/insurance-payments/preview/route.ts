import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { readStatement, remittanceUser, reviewStatement } from '@/lib/remittance/server'

export const dynamic = 'force-dynamic'

/** Reads an uploaded Medicaid or MVP PDF and compares it with timesheets. Saves nothing. */
export async function POST(request: NextRequest) {
  if (!(await remittanceUser())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const form = await request.formData()
    const read = await readStatement(form.get('file'))
    if (read.reading) return NextResponse.json({ reading: true }, { status: 202 })
    if (!read.ok) return NextResponse.json({ error: read.error }, { status: 400 })

    const { statement } = read
    // The person changed which child an ID is: compare with that child instead.
    let choices: Record<string, string | null> = {}
    try {
      choices = JSON.parse(String(form.get('links') ?? '{}')) ?? {}
    } catch {}
    const [existing, review] = await Promise.all([
      prisma.remittanceStatement.findUnique({
        where: { documentNo: statement.documentNo },
        select: { id: true },
      }),
      reviewStatement(statement, choices),
    ])
    return NextResponse.json({
      payer: statement.payer,
      documentNo: statement.documentNo,
      statementDate: statement.statementDate,
      netPaid: statement.netPaid,
      lineCount: statement.lines.length,
      scanned: read.scanned ?? false,
      savedId: existing?.id ?? null,
      ...review,
    })
  } catch (error) {
    console.error('[insurance-payments/preview] failed', error)
    return NextResponse.json({ error: 'The file could not be read. Nothing was saved.' }, { status: 500 })
  }
}
