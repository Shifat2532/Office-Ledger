-- Phase 2: stable person identity across ledgers.
-- Data-preserving: every existing member row becomes (person + membership).

ALTER TABLE "accounts" ADD COLUMN "personSeq" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "persons" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameNormalized" TEXT NOT NULL,
    "mobile" TEXT,
    "mobileNormalized" TEXT,
    "department" TEXT,
    "series" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "persons_pkey" PRIMARY KEY ("id"),
    CONSTRAINT persons_name_not_blank CHECK (length(btrim("name")) > 0),
    CONSTRAINT persons_seq_positive CHECK ("seq" > 0)
);

-- Migrate existing members -> persons (one person per member row)
ALTER TABLE "members" ADD COLUMN "personId" UUID;
WITH numbered AS (
  SELECT m.id, m."accountId", row_number() OVER (PARTITION BY m."accountId" ORDER BY m."createdAt", m.id) AS rn
  FROM "members" m
), ins AS (
  INSERT INTO "persons" ("id","accountId","seq","code","name","nameNormalized","mobile","mobileNormalized","department","series","createdAt","updatedAt")
  SELECT m.id, m."accountId", n.rn, 'M-' || lpad(n.rn::text, 5, '0'), m."name", m."nameNormalized", m."mobile", m."mobileNormalized",
         m."department", m."series", m."createdAt", m."updatedAt"
  FROM "members" m JOIN numbered n ON n.id = m.id
  RETURNING id
)
UPDATE "members" SET "personId" = id WHERE id IN (SELECT id FROM ins);
UPDATE "accounts" a SET "personSeq" = COALESCE((SELECT max(seq) FROM "persons" p WHERE p."accountId" = a.id), 0);

ALTER TABLE "members" ALTER COLUMN "personId" SET NOT NULL;
DROP INDEX "members_accountId_ledgerType_nameNormalized_idx";
DROP INDEX "members_accountId_mobileNormalized_idx";
ALTER TABLE "members" DROP CONSTRAINT members_name_not_blank;
ALTER TABLE "members" DROP COLUMN "department", DROP COLUMN "mobile", DROP COLUMN "mobileNormalized",
  DROP COLUMN "name", DROP COLUMN "nameNormalized", DROP COLUMN "series";

CREATE INDEX "persons_accountId_nameNormalized_idx" ON "persons"("accountId", "nameNormalized");
CREATE INDEX "persons_accountId_mobileNormalized_idx" ON "persons"("accountId", "mobileNormalized");
CREATE UNIQUE INDEX "persons_accountId_seq_key" ON "persons"("accountId", "seq");
CREATE UNIQUE INDEX "persons_accountId_code_key" ON "persons"("accountId", "code");
CREATE INDEX "members_personId_idx" ON "members"("personId");

ALTER TABLE "persons" ADD CONSTRAINT "persons_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "members" ADD CONSTRAINT "members_personId_fkey" FOREIGN KEY ("personId") REFERENCES "persons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------
-- Integrity rules
-- ---------------------------------------------------------------------

-- A membership must belong to the same account as its person (composite FK).
CREATE UNIQUE INDEX persons_id_account_key ON "persons" ("id", "accountId");
ALTER TABLE "members" ADD CONSTRAINT members_person_same_account
  FOREIGN KEY ("personId", "accountId") REFERENCES "persons" ("id", "accountId") ON DELETE RESTRICT;

-- At most one ACTIVE membership per person.
CREATE UNIQUE INDEX members_one_active_per_person ON "members" ("personId") WHERE "status" = 'ACTIVE';

-- A person's membership periods never overlap (history is a clean timeline).
ALTER TABLE "members" ADD CONSTRAINT members_no_overlap_per_person
  EXCLUDE USING gist (
    "personId" WITH =,
    daterange("joiningDate", COALESCE("leftDate", 'infinity'::date), '[]') WITH &&
  );

-- Closed memberships must have an end date; active ones must not.
ALTER TABLE "members" ADD CONSTRAINT members_status_left_date
  CHECK (("status" = 'ACTIVE') = ("leftDate" IS NULL));

-- Assignments must stay inside the membership period and the member's account.
CREATE FUNCTION member_assignments_validate() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  m record;
  u record;
BEGIN
  SELECT "accountId", "joiningDate", "leftDate" INTO m FROM "members" WHERE id = NEW."memberId";
  SELECT "accountId" INTO u FROM "org_units" WHERE id = NEW."orgUnitId";
  IF m."accountId" <> u."accountId" THEN
    RAISE EXCEPTION 'assignment unit belongs to another account' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."effectiveFrom" < m."joiningDate"
     OR (m."leftDate" IS NOT NULL AND (NEW."effectiveTo" IS NULL OR NEW."effectiveTo" > m."leftDate")) THEN
    RAISE EXCEPTION 'assignment outside membership period' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER member_assignments_validate
  BEFORE INSERT OR UPDATE ON "member_assignments"
  FOR EACH ROW EXECUTE FUNCTION member_assignments_validate();

-- Attendance rows must reference a member and session of the same account.
CREATE FUNCTION attendance_validate() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT "accountId" FROM "members" WHERE id = NEW."memberId")
     <> (SELECT "accountId" FROM "programme_sessions" WHERE id = NEW."sessionId") THEN
    RAISE EXCEPTION 'attendance crosses accounts' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER attendance_validate
  BEFORE INSERT OR UPDATE ON "attendance"
  FOR EACH ROW EXECUTE FUNCTION attendance_validate();
