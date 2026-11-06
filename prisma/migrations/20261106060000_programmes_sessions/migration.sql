-- Phase 3: programme management, sessions, and the (dormant) historical-correction architecture.

CREATE TYPE "CorrectionStatus" AS ENUM ('REQUESTED', 'APPROVED', 'APPLIED', 'REJECTED');

-- Programmes: owning unit (backfilled to the account root), description, archive timestamp
ALTER TABLE "programmes" ADD COLUMN "archivedAt" TIMESTAMP(3), ADD COLUMN "description" TEXT, ADD COLUMN "orgUnitId" UUID;
UPDATE "programmes" p SET "orgUnitId" = (SELECT u.id FROM "org_units" u WHERE u."accountId" = p."accountId" AND u."parentId" IS NULL);
ALTER TABLE "programmes" ALTER COLUMN "orgUnitId" SET NOT NULL;
ALTER TABLE "programmes" ADD CONSTRAINT "programmes_orgUnitId_fkey" FOREIGN KEY ("orgUnitId") REFERENCES "org_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "programmes" ADD CONSTRAINT programmes_archived_consistent CHECK (("status" = 'ARCHIVED') = ("archivedAt" IS NOT NULL));

-- Sessions: programme-name snapshot (backfilled), no accidental duplicate per programme/unit/day
ALTER TABLE "programme_sessions" ADD COLUMN "programmeName" TEXT NOT NULL DEFAULT '';
UPDATE "programme_sessions" s SET "programmeName" = p."name" FROM "programmes" p WHERE p.id = s."programmeId";
CREATE UNIQUE INDEX "programme_sessions_programmeId_orgUnitId_heldOn_key" ON "programme_sessions"("programmeId", "orgUnitId", "heldOn");

-- Users: capability list (no API grants anything yet)
ALTER TABLE "users" ADD COLUMN "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Reporting-oriented index
CREATE INDEX "attendance_sessionId_status_idx" ON "attendance"("sessionId", "status");

-- Historical corrections (dormant)
CREATE TABLE "history_corrections" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "ledgerType" "LedgerType",
    "fromDate" DATE NOT NULL,
    "toDate" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "CorrectionStatus" NOT NULL DEFAULT 'REQUESTED',
    "requestedById" UUID NOT NULL,
    "approvedById" UUID,
    "approvedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "appliedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "history_corrections_pkey" PRIMARY KEY ("id"),
    CONSTRAINT history_corrections_range CHECK ("toDate" >= "fromDate"),
    CONSTRAINT history_corrections_reason CHECK (length(btrim("reason")) >= 10),
    -- four-eyes principle: approver must differ from requester
    CONSTRAINT history_corrections_four_eyes CHECK ("approvedById" IS NULL OR "approvedById" <> "requestedById"),
    CONSTRAINT history_corrections_approval CHECK (("status" IN ('APPROVED','APPLIED')) = ("approvedById" IS NOT NULL AND "approvedAt" IS NOT NULL) OR "status" = 'REJECTED')
);
CREATE INDEX "history_corrections_accountId_status_idx" ON "history_corrections"("accountId", "status");
ALTER TABLE "history_corrections" ADD CONSTRAINT "history_corrections_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Sessions must use a programme of the same account and ledger, and a unit of the same account.
CREATE FUNCTION programme_sessions_validate() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  p record;
BEGIN
  SELECT "accountId", "ledgerType" INTO p FROM "programmes" WHERE id = NEW."programmeId";
  IF p."accountId" <> NEW."accountId" OR p."ledgerType" <> NEW."ledgerType" THEN
    RAISE EXCEPTION 'session programme mismatch' USING ERRCODE = 'check_violation';
  END IF;
  IF (SELECT "accountId" FROM "org_units" WHERE id = NEW."orgUnitId") <> NEW."accountId" THEN
    RAISE EXCEPTION 'session unit belongs to another account' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER programme_sessions_validate
  BEFORE INSERT OR UPDATE ON "programme_sessions"
  FOR EACH ROW EXECUTE FUNCTION programme_sessions_validate();

-- A programme's ledger and account never change (sessions depend on them).
CREATE FUNCTION programmes_immutable() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."ledgerType" <> OLD."ledgerType" OR NEW."accountId" <> OLD."accountId" THEN
    RAISE EXCEPTION 'programme ledger/account are immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER programmes_immutable
  BEFORE UPDATE ON "programmes"
  FOR EACH ROW EXECUTE FUNCTION programmes_immutable();
