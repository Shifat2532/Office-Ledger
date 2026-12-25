-- Flat units per ledger: every new unit belongs to one ledger (সদস্য / সাথী / কর্মী).
-- Additive except for the sibling-name index, which is replaced (no data changes):
-- unit names must now be unique per parent AND ledger, so each ledger can have its
-- own "ইউনিট ১". Existing units keep "ledgerType" = NULL (shared, as before).

ALTER TABLE "org_units" ADD COLUMN "ledgerType" "LedgerType";

-- NULLS NOT DISTINCT (PostgreSQL 15+): two shared units (ledgerType NULL) with the
-- same name under the same parent still clash, exactly as before.
CREATE UNIQUE INDEX org_units_unique_active_sibling_name_per_ledger
  ON "org_units" ("accountId", COALESCE("parentId", '00000000-0000-0000-0000-000000000000'::uuid), "ledgerType", lower(btrim("name")))
  NULLS NOT DISTINCT
  WHERE "archivedAt" IS NULL;
DROP INDEX org_units_unique_active_sibling_name;

CREATE INDEX "org_units_accountId_ledgerType_idx" ON "org_units"("accountId", "ledgerType");

-- A ledger unit sits directly under the account's root unit, has no sub-units, and
-- its ledger never changes.
CREATE FUNCTION org_units_ledger_validate() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  p record;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."ledgerType" IS DISTINCT FROM OLD."ledgerType" THEN
    RAISE EXCEPTION 'unit ledger is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' AND NEW."parentId" IS NOT NULL THEN
    SELECT "parentId", "ledgerType" INTO p FROM "org_units" WHERE id = NEW."parentId";
    IF p."ledgerType" IS NOT NULL THEN
      RAISE EXCEPTION 'a ledger unit cannot have sub-units' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."ledgerType" IS NOT NULL AND p."parentId" IS NOT NULL THEN
      RAISE EXCEPTION 'a ledger unit must be directly under the root unit' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' AND NEW."parentId" IS NULL AND NEW."ledgerType" IS NOT NULL THEN
    RAISE EXCEPTION 'the root unit belongs to all ledgers' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER org_units_ledger_validate
  BEFORE INSERT OR UPDATE ON "org_units"
  FOR EACH ROW EXECUTE FUNCTION org_units_ledger_validate();

-- A membership can only be assigned to a shared unit or a unit of its own ledger.
CREATE FUNCTION member_assignments_ledger_validate() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  ul "LedgerType";
  ml "LedgerType";
BEGIN
  SELECT "ledgerType" INTO ul FROM "org_units" WHERE id = NEW."orgUnitId";
  IF ul IS NOT NULL THEN
    SELECT "ledgerType" INTO ml FROM "members" WHERE id = NEW."memberId";
    IF ul <> ml THEN
      RAISE EXCEPTION 'assignment unit belongs to another ledger' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER member_assignments_ledger_validate
  BEFORE INSERT OR UPDATE ON "member_assignments"
  FOR EACH ROW EXECUTE FUNCTION member_assignments_ledger_validate();
