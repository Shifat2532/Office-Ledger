-- Extensions required by the integrity constraints below
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- CreateEnum
CREATE TYPE "OrgLevel" AS ENUM ('SHAKHA', 'THANA', 'WARD', 'UPOSHAKHA');

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('ACCOUNT_OWNER', 'UNIT_ADMIN');

-- CreateEnum
CREATE TYPE "LedgerType" AS ENUM ('SODOSSO', 'SATHI', 'KORMI');

-- CreateEnum
CREATE TYPE "MemberStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'PROMOTED');

-- CreateEnum
CREATE TYPE "ProgrammeStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "AttendanceStatus" AS ENUM ('PRESENT', 'LEAVE', 'ABSENT', 'LATE');

-- CreateEnum
CREATE TYPE "NoteKind" AS ENUM ('KORMOSUCHI', 'PORAMORSHO', 'SIDDHANTO');

-- CreateTable
CREATE TABLE "accounts" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "rootLevel" "OrgLevel" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "username" TEXT NOT NULL,
    "displayName" TEXT,
    "passwordHash" TEXT NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'ACCOUNT_OWNER',
    "scopeOrgUnitId" UUID NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "failedLogins" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_sessions" (
    "id" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip" TEXT,
    "userAgent" TEXT,

    CONSTRAINT "auth_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "org_units" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "parentId" UUID,
    "level" "OrgLevel" NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "org_units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "org_unit_closure" (
    "ancestorId" UUID NOT NULL,
    "descendantId" UUID NOT NULL,
    "depth" INTEGER NOT NULL,

    CONSTRAINT "org_unit_closure_pkey" PRIMARY KEY ("ancestorId","descendantId")
);

-- CreateTable
CREATE TABLE "members" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "ledgerType" "LedgerType" NOT NULL,
    "name" TEXT NOT NULL,
    "nameNormalized" TEXT NOT NULL,
    "mobile" TEXT,
    "mobileNormalized" TEXT,
    "department" TEXT,
    "series" TEXT,
    "joiningDate" DATE NOT NULL,
    "leftDate" DATE,
    "status" "MemberStatus" NOT NULL DEFAULT 'ACTIVE',
    "statusReason" TEXT,
    "promotedFromId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "member_assignments" (
    "id" UUID NOT NULL,
    "memberId" UUID NOT NULL,
    "orgUnitId" UUID NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "member_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "programmes" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "ledgerType" "LedgerType" NOT NULL,
    "name" TEXT NOT NULL,
    "status" "ProgrammeStatus" NOT NULL DEFAULT 'ACTIVE',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "programmes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "programme_sessions" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "programmeId" UUID NOT NULL,
    "ledgerType" "LedgerType" NOT NULL,
    "orgUnitId" UUID NOT NULL,
    "heldOn" DATE NOT NULL,
    "title" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "programme_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance" (
    "id" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "memberId" UUID NOT NULL,
    "status" "AttendanceStatus" NOT NULL,
    "orgUnitIdSnapshot" UUID NOT NULL,
    "recordedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "monthly_reports" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "ledgerType" "LedgerType" NOT NULL,
    "orgUnitId" UUID NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "lockedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "monthly_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notes" (
    "id" UUID NOT NULL,
    "sessionId" UUID,
    "monthlyReportId" UUID,
    "kind" "NoteKind" NOT NULL,
    "content" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_batches" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "ledgerType" "LedgerType" NOT NULL,
    "preview" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "import_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" BIGSERIAL NOT NULL,
    "accountId" UUID,
    "userId" UUID,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT,
    "before" JSONB,
    "after" JSONB,
    "ip" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");

-- CreateIndex
CREATE INDEX "users_accountId_idx" ON "users"("accountId");

-- CreateIndex
CREATE INDEX "auth_sessions_userId_idx" ON "auth_sessions"("userId");

-- CreateIndex
CREATE INDEX "auth_sessions_expiresAt_idx" ON "auth_sessions"("expiresAt");

-- CreateIndex
CREATE INDEX "org_units_accountId_parentId_idx" ON "org_units"("accountId", "parentId");

-- CreateIndex
CREATE INDEX "org_unit_closure_descendantId_idx" ON "org_unit_closure"("descendantId");

-- CreateIndex
CREATE UNIQUE INDEX "members_promotedFromId_key" ON "members"("promotedFromId");

-- CreateIndex
CREATE INDEX "members_accountId_ledgerType_status_idx" ON "members"("accountId", "ledgerType", "status");

-- CreateIndex
CREATE INDEX "members_accountId_ledgerType_nameNormalized_idx" ON "members"("accountId", "ledgerType", "nameNormalized");

-- CreateIndex
CREATE INDEX "members_accountId_mobileNormalized_idx" ON "members"("accountId", "mobileNormalized");

-- CreateIndex
CREATE INDEX "member_assignments_orgUnitId_effectiveFrom_idx" ON "member_assignments"("orgUnitId", "effectiveFrom");

-- CreateIndex
CREATE INDEX "member_assignments_memberId_idx" ON "member_assignments"("memberId");

-- CreateIndex
CREATE INDEX "programmes_accountId_ledgerType_status_idx" ON "programmes"("accountId", "ledgerType", "status");

-- CreateIndex
CREATE INDEX "programme_sessions_accountId_ledgerType_heldOn_idx" ON "programme_sessions"("accountId", "ledgerType", "heldOn");

-- CreateIndex
CREATE INDEX "programme_sessions_programmeId_heldOn_idx" ON "programme_sessions"("programmeId", "heldOn");

-- CreateIndex
CREATE INDEX "attendance_memberId_idx" ON "attendance"("memberId");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_sessionId_memberId_key" ON "attendance"("sessionId", "memberId");

-- CreateIndex
CREATE UNIQUE INDEX "monthly_reports_accountId_ledgerType_orgUnitId_year_month_key" ON "monthly_reports"("accountId", "ledgerType", "orgUnitId", "year", "month");

-- CreateIndex
CREATE INDEX "notes_sessionId_idx" ON "notes"("sessionId");

-- CreateIndex
CREATE INDEX "notes_monthlyReportId_idx" ON "notes"("monthlyReportId");

-- CreateIndex
CREATE INDEX "import_batches_accountId_status_idx" ON "import_batches"("accountId", "status");

-- CreateIndex
CREATE INDEX "audit_logs_accountId_createdAt_idx" ON "audit_logs"("accountId", "createdAt");

-- CreateIndex
CREATE INDEX "audit_logs_entity_entityId_idx" ON "audit_logs"("entity", "entityId");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_scopeOrgUnitId_fkey" FOREIGN KEY ("scopeOrgUnitId") REFERENCES "org_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_units" ADD CONSTRAINT "org_units_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_units" ADD CONSTRAINT "org_units_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "org_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_unit_closure" ADD CONSTRAINT "org_unit_closure_ancestorId_fkey" FOREIGN KEY ("ancestorId") REFERENCES "org_units"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_unit_closure" ADD CONSTRAINT "org_unit_closure_descendantId_fkey" FOREIGN KEY ("descendantId") REFERENCES "org_units"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "members" ADD CONSTRAINT "members_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "members" ADD CONSTRAINT "members_promotedFromId_fkey" FOREIGN KEY ("promotedFromId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_assignments" ADD CONSTRAINT "member_assignments_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_assignments" ADD CONSTRAINT "member_assignments_orgUnitId_fkey" FOREIGN KEY ("orgUnitId") REFERENCES "org_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "programmes" ADD CONSTRAINT "programmes_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "programme_sessions" ADD CONSTRAINT "programme_sessions_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "programme_sessions" ADD CONSTRAINT "programme_sessions_programmeId_fkey" FOREIGN KEY ("programmeId") REFERENCES "programmes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "programme_sessions" ADD CONSTRAINT "programme_sessions_orgUnitId_fkey" FOREIGN KEY ("orgUnitId") REFERENCES "org_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "programme_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_orgUnitIdSnapshot_fkey" FOREIGN KEY ("orgUnitIdSnapshot") REFERENCES "org_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "monthly_reports" ADD CONSTRAINT "monthly_reports_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "monthly_reports" ADD CONSTRAINT "monthly_reports_orgUnitId_fkey" FOREIGN KEY ("orgUnitId") REFERENCES "org_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notes" ADD CONSTRAINT "notes_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "programme_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notes" ADD CONSTRAINT "notes_monthlyReportId_fkey" FOREIGN KEY ("monthlyReportId") REFERENCES "monthly_reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =====================================================================
-- Integrity constraints not expressible in Prisma schema
-- =====================================================================

-- Level ordering helper: SHAKHA=1 .. UPOSHAKHA=4
CREATE FUNCTION org_level_rank(l "OrgLevel") RETURNS int
  LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE l WHEN 'SHAKHA' THEN 1 WHEN 'THANA' THEN 2 WHEN 'WARD' THEN 3 ELSE 4 END
$$;

-- Names must be non-blank everywhere
ALTER TABLE "org_units"  ADD CONSTRAINT org_units_name_not_blank  CHECK (length(btrim("name")) > 0);
ALTER TABLE "members"    ADD CONSTRAINT members_name_not_blank    CHECK (length(btrim("name")) > 0);
ALTER TABLE "programmes" ADD CONSTRAINT programmes_name_not_blank CHECK (length(btrim("name")) > 0);
ALTER TABLE "accounts"   ADD CONSTRAINT accounts_name_not_blank   CHECK (length(btrim("name")) > 0);

-- Exactly one root unit per account
CREATE UNIQUE INDEX org_units_one_root_per_account
  ON "org_units" ("accountId") WHERE "parentId" IS NULL;

-- Active sibling names are unique (case-insensitive, whitespace-trimmed)
CREATE UNIQUE INDEX org_units_unique_active_sibling_name
  ON "org_units" ("accountId", COALESCE("parentId", '00000000-0000-0000-0000-000000000000'::uuid), lower(btrim("name")))
  WHERE "archivedAt" IS NULL;

-- Programme names unique per account+ledger (case-insensitive)
CREATE UNIQUE INDEX programmes_unique_name
  ON "programmes" ("accountId", "ledgerType", lower(btrim("name")));

-- Org tree trigger: validates hierarchy and maintains the closure table.
CREATE FUNCTION org_units_before_write() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  p record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."parentId" IS DISTINCT FROM OLD."parentId"
       OR NEW."level" <> OLD."level"
       OR NEW."accountId" <> OLD."accountId" THEN
      RAISE EXCEPTION 'org unit parent/level/account are immutable' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."parentId" IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT "accountId", "level", "archivedAt" INTO p FROM "org_units" WHERE id = NEW."parentId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'parent org unit not found' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF p."accountId" <> NEW."accountId" THEN
    RAISE EXCEPTION 'parent org unit belongs to another account' USING ERRCODE = 'check_violation';
  END IF;
  IF org_level_rank(NEW."level") <> org_level_rank(p."level") + 1 THEN
    RAISE EXCEPTION 'invalid level % under %', NEW."level", p."level" USING ERRCODE = 'check_violation';
  END IF;
  IF p."archivedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'cannot add a unit under an archived unit' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER org_units_validate
  BEFORE INSERT OR UPDATE ON "org_units"
  FOR EACH ROW EXECUTE FUNCTION org_units_before_write();

CREATE FUNCTION org_units_closure_after_insert() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "org_unit_closure" ("ancestorId", "descendantId", "depth")
  VALUES (NEW.id, NEW.id, 0);
  IF NEW."parentId" IS NOT NULL THEN
    INSERT INTO "org_unit_closure" ("ancestorId", "descendantId", "depth")
    SELECT c."ancestorId", NEW.id, c."depth" + 1
    FROM "org_unit_closure" c WHERE c."descendantId" = NEW."parentId";
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER org_units_closure_ins
  AFTER INSERT ON "org_units"
  FOR EACH ROW EXECUTE FUNCTION org_units_closure_after_insert();

-- Member date sanity
ALTER TABLE "members" ADD CONSTRAINT members_left_after_join
  CHECK ("leftDate" IS NULL OR "leftDate" >= "joiningDate");

-- Assignment periods: valid range and no overlap per member
ALTER TABLE "member_assignments" ADD CONSTRAINT member_assignments_valid_range
  CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom");
ALTER TABLE "member_assignments" ADD CONSTRAINT member_assignments_no_overlap
  EXCLUDE USING gist (
    "memberId" WITH =,
    daterange("effectiveFrom", COALESCE("effectiveTo", 'infinity'::date), '[]') WITH &&
  );

-- Monthly report month range
ALTER TABLE "monthly_reports" ADD CONSTRAINT monthly_reports_month_range
  CHECK ("month" BETWEEN 1 AND 12 AND "year" BETWEEN 2000 AND 2100);

-- A note belongs to exactly one parent
ALTER TABLE "notes" ADD CONSTRAINT notes_exactly_one_parent
  CHECK (("sessionId" IS NULL) <> ("monthlyReportId" IS NULL));
