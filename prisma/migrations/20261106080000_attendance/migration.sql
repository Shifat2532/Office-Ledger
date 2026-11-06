-- Phase 4: attendance concurrency, append-only change history, stronger integrity.

CREATE SEQUENCE attendance_version_seq;
ALTER TABLE "attendance" ADD COLUMN "updatedById" UUID,
  ADD COLUMN "version" BIGINT NOT NULL DEFAULT nextval('attendance_version_seq'::regclass);

CREATE TABLE "attendance_events" (
    "id" BIGSERIAL NOT NULL,
    "accountId" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "memberId" UUID NOT NULL,
    "fromStatus" "AttendanceStatus",
    "toStatus" "AttendanceStatus",
    "changedById" UUID,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "attendance_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT attendance_events_change CHECK ("fromStatus" IS DISTINCT FROM "toStatus")
);
CREATE INDEX "attendance_events_sessionId_memberId_changedAt_idx" ON "attendance_events"("sessionId", "memberId", "changedAt");
CREATE INDEX "attendance_events_accountId_changedAt_idx" ON "attendance_events"("accountId", "changedAt");

-- Every insert/update/delete of attendance is recorded. The acting user comes from
-- the transaction-local setting app.user_id (set by the service layer).
CREATE FUNCTION attendance_record_event() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  acct uuid;
  actor uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT "accountId" INTO acct FROM "programme_sessions" WHERE id = OLD."sessionId";
    INSERT INTO "attendance_events" ("accountId","sessionId","memberId","fromStatus","toStatus","changedById")
    VALUES (acct, OLD."sessionId", OLD."memberId", OLD."status", NULL, actor);
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."status" = OLD."status" THEN
    RETURN NEW;
  END IF;
  SELECT "accountId" INTO acct FROM "programme_sessions" WHERE id = NEW."sessionId";
  INSERT INTO "attendance_events" ("accountId","sessionId","memberId","fromStatus","toStatus","changedById")
  VALUES (acct, NEW."sessionId", NEW."memberId", CASE WHEN TG_OP = 'UPDATE' THEN OLD."status" END, NEW."status", actor);
  RETURN NEW;
END $$;
CREATE TRIGGER attendance_record_event
  AFTER INSERT OR UPDATE OR DELETE ON "attendance"
  FOR EACH ROW EXECUTE FUNCTION attendance_record_event();

-- The history table is append-only.
CREATE FUNCTION attendance_events_append_only() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'attendance_events is append-only' USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER attendance_events_append_only
  BEFORE UPDATE OR DELETE ON "attendance_events"
  FOR EACH ROW EXECUTE FUNCTION attendance_events_append_only();

-- Attendance integrity: same account, same ledger, membership active on the session
-- date, and the unit snapshot equals the member's assignment on that date.
CREATE OR REPLACE FUNCTION attendance_validate() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  m record;
  s record;
BEGIN
  SELECT "accountId", "ledgerType", "joiningDate", "leftDate" INTO m FROM "members" WHERE id = NEW."memberId";
  SELECT "accountId", "ledgerType", "heldOn" INTO s FROM "programme_sessions" WHERE id = NEW."sessionId";
  IF m."accountId" <> s."accountId" THEN
    RAISE EXCEPTION 'attendance crosses accounts' USING ERRCODE = 'check_violation';
  END IF;
  IF m."ledgerType" <> s."ledgerType" THEN
    RAISE EXCEPTION 'attendance ledger mismatch' USING ERRCODE = 'check_violation';
  END IF;
  IF s."heldOn" < m."joiningDate" OR (m."leftDate" IS NOT NULL AND s."heldOn" > m."leftDate") THEN
    RAISE EXCEPTION 'member not active on session date' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "member_assignments" a
    WHERE a."memberId" = NEW."memberId" AND a."orgUnitId" = NEW."orgUnitIdSnapshot"
      AND a."effectiveFrom" <= s."heldOn" AND (a."effectiveTo" IS NULL OR a."effectiveTo" >= s."heldOn")
  ) THEN
    RAISE EXCEPTION 'attendance unit snapshot does not match assignment' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."sessionId" <> OLD."sessionId" OR NEW."memberId" <> OLD."memberId") THEN
    RAISE EXCEPTION 'attendance session/member are immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
