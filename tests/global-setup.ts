import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";

function loadEnv() {
  if (!existsSync(".env")) return;
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*"?(.*?)"?\s*$/);
    if (m && process.env[m[1]!] === undefined) process.env[m[1]!] = m[2];
  }
}

export default function setup() {
  loadEnv();
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL must be set to run tests");
  if (url === process.env.DATABASE_URL) throw new Error("TEST_DATABASE_URL must differ from DATABASE_URL");
  execSync("npx prisma migrate deploy", {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: url },
  });
  if (process.env.TEST_AS_APP_ROLE === "1") applyAppRole(url);
}

/*
 * TEST_AS_APP_ROLE=1 runs every test with the application code connected as the
 * least-privilege role "ledger_app" (scripts/ops/db-roles.sql), exactly like production.
 * The role is created by the cluster administrator (local peer auth: runuser -u postgres)
 * with a fresh random password for this run.
 */
function applyAppRole(url: string) {
  const u = new URL(url);
  const dbName = u.pathname.slice(1);
  const password = randomBytes(24).toString("hex");
  const sql = readFileSync("scripts/ops/db-roles.sql");
  const env = { ...process.env, APP_DB_PASSWORD: password };
  // Creating a role needs the cluster administrator (local peer authentication).
  const cmd = `runuser -u postgres -- psql -X -q -v ON_ERROR_STOP=1 -d "${dbName}"`;
  execSync(cmd, { input: sql, env, stdio: ["pipe", "ignore", "inherit"] });
  u.username = "ledger_app";
  u.password = password;
  process.env.TEST_APP_DATABASE_URL = u.toString();
  console.log(`[tests] application code runs as ledger_app on ${dbName}`);
}
