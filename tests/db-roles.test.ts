import { afterAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { ownerDb } from "./helpers";
import { createSession } from "@/server/services/sessions";
import { createProgramme } from "@/server/services/programmes";
import { createMember } from "@/server/services/members";
import { saveAttendance } from "@/server/services/attendance";
import { makeAccount } from "./helpers";
import { todayISO } from "@/lib/dates";

/*
 * Direct-SQL proof that the application role "ledger_app" (scripts/ops/db-roles.sql)
 * cannot change history, drop or alter tables, disable triggers or perform any
 * database-level privileged operation. Runs with TEST_AS_APP_ROLE=1 (the role is
 * created for the run by tests/global-setup.ts); skipped otherwise.
 */
const APP_URL = process.env.TEST_APP_DATABASE_URL;
const app = APP_URL ? new PrismaClient({ datasourceUrl: APP_URL }) : null;
afterAll(async () => app?.$disconnect());

const DENIED = /permission denied|must be owner|must be superuser|must be a member|insufficient privilege|only roles with/i;
async function refused(sql: string) {
  try {
    await app!.$executeRawUnsafe(sql);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    expect(msg, sql).toMatch(DENIED);
    return;
  }
  throw new Error(`ledger_app was allowed to run: ${sql}`);
}

async function withHistory() {
  const a = await makeAccount();
  const m = await createMember(a.ctx, "SATHI", { orgUnitId: a.rootUnitId, name: "ইতিহাস পরীক্ষা", joiningDate: "2026-01-01" });
  const p = await createProgramme(a.ctx, "SATHI", { name: "বৈঠক" });
  const s = await createSession(a.ctx, "SATHI", { programmeId: p.id, heldOn: todayISO() });
  await saveAttendance(a.ctx, s.id, { changes: [{ memberId: m.id, status: "PRESENT", expectedVersion: null }] });
  return a;
}

describe.skipIf(!APP_URL)("ledger_app: least privilege (direct SQL)", () => {
  it("is a plain login role: not superuser, cannot create roles/databases, no replication, no RLS bypass", async () => {
    const [r] = await ownerDb.$queryRaw<{ rolsuper: boolean; rolcreaterole: boolean; rolcreatedb: boolean; rolreplication: boolean; rolbypassrls: boolean; rolcanlogin: boolean }[]>`
      SELECT rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname = 'ledger_app'`;
    expect(r).toEqual({ rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolreplication: false, rolbypassrls: false, rolcanlogin: true });
    const [who] = await app!.$queryRaw<{ u: string }[]>`SELECT current_user AS u`;
    expect(who!.u).toBe("ledger_app");
  });

  it("cannot rewrite or erase attendance history or the audit log", async () => {
    await withHistory();
    const before = await ownerDb.$queryRaw<{ ev: bigint; au: bigint }[]>`SELECT (SELECT count(*) FROM attendance_events) ev, (SELECT count(*) FROM audit_logs) au`;
    await refused(`UPDATE "attendance_events" SET "toStatus" = 'ABSENT'`);
    await refused(`DELETE FROM "attendance_events"`);
    await refused(`TRUNCATE "attendance_events"`);
    await refused(`UPDATE "audit_logs" SET "action" = 'x'`);
    await refused(`DELETE FROM "audit_logs"`);
    await refused(`TRUNCATE "audit_logs"`);
    const after = await ownerDb.$queryRaw<{ ev: bigint; au: bigint }[]>`SELECT (SELECT count(*) FROM attendance_events) ev, (SELECT count(*) FROM audit_logs) au`;
    expect(after).toEqual(before);
    expect(Number(after[0]!.ev)).toBeGreaterThan(0);
  });

  it("cannot disable or drop triggers, alter or drop tables, or create objects", async () => {
    await refused(`ALTER TABLE "attendance_events" DISABLE TRIGGER ALL`);
    await refused(`ALTER TABLE "attendance" DISABLE TRIGGER ALL`);
    await refused(`SET session_replication_role = replica`); // would silently skip every trigger
    await refused(`DROP TRIGGER IF EXISTS attendance_events_append_only ON "attendance_events"`);
    await refused(`DROP TABLE "attendance"`);
    await refused(`ALTER TABLE "attendance" ADD COLUMN x int`);
    await refused(`ALTER TABLE "members" DROP CONSTRAINT IF EXISTS members_one_active_per_person`);
    await refused(`CREATE TABLE evil (id int)`);
    await refused(`CREATE FUNCTION evil() RETURNS int LANGUAGE sql AS 'select 1'`);
    const triggers = await ownerDb.$queryRaw<{ n: bigint }[]>`SELECT count(*) n FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'D'`;
    expect(Number(triggers[0]!.n)).toBe(0); // nothing got disabled
  });

  it("cannot touch migration bookkeeping, sequences beyond nextval, or grant itself rights", async () => {
    await refused(`INSERT INTO "_prisma_migrations" (id, checksum, migration_name, started_at, applied_steps_count) VALUES ('x','x','x',now(),0)`);
    await refused(`DELETE FROM "_prisma_migrations"`);
    await refused(`SELECT setval('attendance_version_seq', 1)`);
    // A non-owner GRANT only produces a WARNING in PostgreSQL, so check the effect instead.
    await app!.$executeRawUnsafe(`GRANT UPDATE, DELETE ON "attendance_events" TO ledger_app`).catch(() => {});
    const [p] = await ownerDb.$queryRaw<{ u: boolean; d: boolean }[]>`
      SELECT has_table_privilege('ledger_app', 'attendance_events', 'UPDATE') u, has_table_privilege('ledger_app', 'attendance_events', 'DELETE') d`;
    expect(p).toEqual({ u: false, d: false });
  });

  it("cannot escalate, run OS commands, read server files or password hashes", async () => {
    await refused(`ALTER ROLE ledger_app SUPERUSER`);
    await refused(`CREATE ROLE evil LOGIN`);
    await refused(`CREATE DATABASE evil`);
    await refused(`COPY "attendance" TO PROGRAM 'id'`);
    await refused(`COPY "attendance" FROM '/etc/passwd'`);
    await refused(`SELECT pg_read_file('/etc/passwd')`);
    await refused(`SELECT lo_import('/etc/passwd')`);
    await refused(`SELECT rolpassword FROM pg_authid`);
    await refused(`ALTER SYSTEM SET log_statement = 'none'`);
    const [o] = await ownerDb.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    await refused(`SELECT pg_terminate_backend(${o!.pid})`);
  });

  it("can still do everything the application needs: read, write rows, append history and audit", async () => {
    const a = await withHistory();
    const [r] = await app!.$queryRaw<{ ev: bigint; au: bigint }[]>`
      SELECT (SELECT count(*) FROM attendance_events WHERE "accountId" = ${a.accountId}::uuid) ev,
             (SELECT count(*) FROM audit_logs WHERE "accountId" = ${a.accountId}::uuid) au`;
    expect(Number(r!.ev)).toBeGreaterThan(0);
    expect(Number(r!.au)).toBeGreaterThan(0);
    await app!.$executeRaw`INSERT INTO audit_logs ("accountId", action, entity) VALUES (${a.accountId}::uuid, 'test.append', 'test')`;
    await app!.$queryRaw`SELECT nextval('attendance_version_seq')`;
    await app!.$queryRaw`SELECT count(*) FROM "_prisma_migrations"`;
  });
});
