import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { createAuditLog } from '@/lib/audit'
import { canRemoveStatement, remittanceUser, reviewStatement, toPaidLine } from '@/lib/remittance/server'

export const dynamic = 'force-dynamic'

export async function GET(_request: NextRequest, { params }: { params: { id: string } }) {
  if (!(await remittanceUser())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const s = await prisma.remittanceStatement.findUnique({
    where: { id: params.id },
    include: { lines: { orderBy: { position: 'asc' } } },
  })
  if (!s) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const review = await reviewStatement({ documentNo: s.documentNo, lines: s.lines.map(toPaidLine) })
  return NextResponse.json({
    payer: s.payer,
    documentNo: s.documentNo,
    statementDate: s.statementDate,
    netPaid: Number(s.netPaid),
    lineCount: s.lines.length,
    savedId: s.id,
    ...review,
  })
}

/** Takes a saved file back out. Uploading the PDF again restores it. */
export async function DELETE(_request: NextRequest, { params }: { params: { id: string } }) {
  const user = await remittanceUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const s = await prisma.remittanceStatement.findUnique({ where: { id: params.id } })
  if (!s) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!canRemoveStatement(user, s)) {
    return NextResponse.json({ error: 'Only an admin can remove a file someone else uploaded.' }, { status: 403 })
  }
  await prisma.remittanceStatement.delete({ where: { id: s.id } })
  await createAuditLog({
    action: 'DELETE',
    entityType: 'RemittanceStatement',
    entityId: s.id,
    userId: user.id,
    oldValues: { payer: s.payer, documentNo: s.documentNo, netPaid: Number(s.netPaid) },
  })
  return NextResponse.json({ ok: true })
}
