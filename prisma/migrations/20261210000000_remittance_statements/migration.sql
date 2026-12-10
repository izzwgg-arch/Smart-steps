-- Insurance remittances (Medicaid, MVP): what was paid per child, day and code.
-- Three new tables; no existing table or row is changed. Safe to run twice.

CREATE TABLE IF NOT EXISTS "RemittanceStatement" (
    "id" TEXT NOT NULL,
    "payer" TEXT NOT NULL,
    "documentNo" TEXT NOT NULL,
    "statementDate" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "netPaid" DECIMAL(12,2) NOT NULL,
    "uploadedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RemittanceStatement_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "RemittanceLine" (
    "id" TEXT NOT NULL,
    "statementId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "memberId" TEXT NOT NULL,
    "memberName" TEXT NOT NULL,
    "claimNo" TEXT NOT NULL,
    "serviceDate" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "units" DECIMAL(10,3) NOT NULL,
    "charged" DECIMAL(10,2) NOT NULL,
    "paid" DECIMAL(10,2) NOT NULL,
    "status" TEXT NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '',
    CONSTRAINT "RemittanceLine_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "RemittanceMember" (
    "memberId" TEXT NOT NULL,
    "clientId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RemittanceMember_pkey" PRIMARY KEY ("memberId")
);

CREATE UNIQUE INDEX IF NOT EXISTS "RemittanceStatement_documentNo_key" ON "RemittanceStatement"("documentNo");
CREATE INDEX IF NOT EXISTS "RemittanceLine_statementId_idx" ON "RemittanceLine"("statementId");
CREATE INDEX IF NOT EXISTS "RemittanceLine_memberId_serviceDate_idx" ON "RemittanceLine"("memberId", "serviceDate");
CREATE INDEX IF NOT EXISTS "RemittanceLine_serviceDate_idx" ON "RemittanceLine"("serviceDate");
CREATE INDEX IF NOT EXISTS "RemittanceMember_clientId_idx" ON "RemittanceMember"("clientId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RemittanceLine_statementId_fkey') THEN
    ALTER TABLE "RemittanceLine" ADD CONSTRAINT "RemittanceLine_statementId_fkey"
      FOREIGN KEY ("statementId") REFERENCES "RemittanceStatement"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RemittanceMember_clientId_fkey') THEN
    ALTER TABLE "RemittanceMember" ADD CONSTRAINT "RemittanceMember_clientId_fkey"
      FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
