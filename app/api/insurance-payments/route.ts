import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { createAuditLog } from '@/lib/audit'
import { canRemoveStatement, readStatement, remittanceUser } from '@/lib/remittance/server'

export const dynamic = 'force-dynamic'

export async function GET() {
  const user = await remittanceUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const [statements, members, denied] = await Promise.all([
    prisma.remittanceStatement.findMany({ orderBy: [{ statementDate: 'desc' }, { createdAt: 'desc' }] }),
    prisma.remittanceLine.groupBy({
      by: ['statementId', 'memberId'],
      _min: { serviceDate: true, memberName: true },
      _max: { serviceDate: true },
      _count: true,
    }),
    prisma.remittanceLine.groupBy({ by: ['statementId'], where: { status: 'DENY' }, _count: true }),
  ])
  const deniedOf = new Map(denied.map((d) => [d.statementId, d._count]))
  return NextResponse.json({
    statements: statements.map((s) => {
      const own = members.filter((m) => m.statementId === s.id)
      const starts = own.map((m) => m._min.serviceDate ?? '').sort()
      const ends = own.map((m) => m._max.serviceDate ?? '').sort()
      return {
        id: s.id,
        payer: s.payer,
        documentNo: s.documentNo,
        statementDate: s.statementDate,
        netPaid: Number(s.netPaid),
        childCount: own.length,
        childName: own.length === 1 ? own[0]._min.memberName : null,
        lineCount: own.reduce((n, m) => n + m._count, 0),
        deniedCount: deniedOf.get(s.id) ?? 0,
        from: starts[0] ?? null,
        to: ends[ends.length - 1] ?? null,
        canRemove: canRemoveStatement(user, s),
      }
    }),
  })
}

/**
 * Saves a reviewed file. The PDF is sent again and read again here, so the
 * stored numbers come from the document and never from the browser. `links` is
 * { insuranceId: clientId | null }, one choice for every ID in the file.
 */
export async function POST(request: NextRequest) {
  const user = await remittanceUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const form = await request.formData()
    const read = await readStatement(form.get('file'))
    if (!read.ok) return NextResponse.json({ error: read.error }, { status: 400 })
    const { statement, fileName } = read

    let links: Record<string, unknown>
    try {
      links = JSON.parse(String(form.get('links') ?? '{}')) ?? {}
    } catch {
      return NextResponse.json({ error: 'Choose a child for every name.' }, { status: 400 })
    }
    const memberIds = Array.from(new Set(statement.lines.map((l) => l.memberId)))
    const chosen = memberIds.map((id) => ({ memberId: id, clientId: links[id] }))
    if (chosen.some((c) => c.clientId !== null && typeof c.clientId !== 'string')) {
      return NextResponse.json({ error: 'Choose a child for every name.' }, { status: 400 })
    }
    const clientIds = Array.from(new Set(chosen.map((c) => c.clientId).filter((v): v is string => !!v)))
    const found = await prisma.client.count({ where: { id: { in: clientIds }, deletedAt: null } })
    if (found !== clientIds.length) {
      return NextResponse.json({ error: 'One of the chosen children no longer exists.' }, { status: 400 })
    }

    const saved = await prisma.$transaction(async (tx) => {
      const created = await tx.remittanceStatement.create({
        data: {
          payer: statement.payer,
          documentNo: statement.documentNo,
          statementDate: statement.statementDate,
          fileName,
          netPaid: statement.netPaid,
          uploadedBy: user.id,
        },
      })
      await tx.remittanceLine.createMany({
        data: statement.lines.map((l, position) => ({ ...l, position, statementId: created.id })),
      })
      for (const c of chosen) {
        const clientId = (c.clientId as string | null) || null
        await tx.remittanceMember.upsert({
          where: { memberId: c.memberId },
          create: { memberId: c.memberId, clientId },
          update: { clientId },
        })
      }
      return created
    })

    await createAuditLog({
      action: 'PAYMENT',
      entityType: 'RemittanceStatement',
      entityId: saved.id,
      userId: user.id,
      newValues: {
        payer: statement.payer,
        documentNo: statement.documentNo,
        netPaid: statement.netPaid,
        lines: statement.lines.length,
      },
    })
    return NextResponse.json({ id: saved.id }, { status: 201 })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return NextResponse.json({ error: 'This one was already saved.' }, { status: 409 })
    }
    console.error('[insurance-payments] save failed', error)
    return NextResponse.json({ error: 'Saving failed. Nothing was saved.' }, { status: 500 })
  }
}
