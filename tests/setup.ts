import { readFileSync, existsSync } from "node:fs";
import { beforeEach } from "vitest";

if (existsSync(".env")) {
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*"?(.*?)"?\s*$/);
    if (m && process.env[m[1]!] === undefined) process.env[m[1]!] = m[2];
  }
}
// The application code (@/server/db) uses DATABASE_URL. In TEST_AS_APP_ROLE mode that is the
// least-privilege ledger_app role; test fixtures that must bypass the app (TRUNCATE, direct
// corruption for integrity tests) use ownerDb from ./helpers, which is always the owner.
process.env.DATABASE_URL = process.env.TEST_APP_DATABASE_URL || process.env.TEST_DATABASE_URL;
process.env.APP_ORIGIN = "http://localhost:3000";
process.env.ALLOW_SIGNUP = "true"; // individual tests switch it off

beforeEach(async () => {
  const { ownerDb } = await import("./helpers");
  const { resetRateLimits } = await import("@/server/rate-limit");
  resetRateLimits();
  await ownerDb.$executeRawUnsafe(`
    TRUNCATE TABLE "audit_logs", "notes", "attendance_events", "attendance", "monthly_reports", "programme_sessions",
      "history_corrections", "programmes", "member_assignments", "members", "persons", "import_batches", "auth_sessions", "users",
      "org_unit_closure", "org_units", "accounts" RESTART IDENTITY CASCADE`);
});
