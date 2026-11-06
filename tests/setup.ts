import { readFileSync, existsSync } from "node:fs";
import { beforeEach } from "vitest";

if (existsSync(".env")) {
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*"?(.*?)"?\s*$/);
    if (m && process.env[m[1]!] === undefined) process.env[m[1]!] = m[2];
  }
}
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.APP_ORIGIN = "http://localhost:3000";
process.env.ALLOW_SIGNUP = "true"; // individual tests switch it off

beforeEach(async () => {
  const { db } = await import("@/server/db");
  const { resetRateLimits } = await import("@/server/rate-limit");
  resetRateLimits();
  await db.$executeRawUnsafe(`
    TRUNCATE TABLE "audit_logs", "notes", "attendance_events", "attendance", "monthly_reports", "programme_sessions",
      "history_corrections", "programmes", "member_assignments", "members", "persons", "import_batches", "auth_sessions", "users",
      "org_unit_closure", "org_units", "accounts" RESTART IDENTITY CASCADE`);
});
