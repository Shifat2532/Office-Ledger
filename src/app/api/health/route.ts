import { db } from "@/server/db";

/*
 * Liveness + readiness for Docker, the reverse proxy and uptime monitors.
 * Public and unauthenticated, so it reveals nothing beyond up/down: no error text,
 * no hostnames, no counts of user data.
 *   200 → app up, database reachable, no failed or unfinished migration
 *   503 → database unreachable/slow, or a migration FAILED (Prisma stores its error in `logs`)
 * A migration that is still running (deploy in progress) reports "running" with 200, so
 * the reverse proxy keeps sending traffic to the old app while the new schema is applied.
 */
export const dynamic = "force-dynamic";

const DB_TIMEOUT_MS = 2000;
const startedAt = Date.now();

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))]);
}

export async function GET() {
  let database: "ok" | "unavailable" = "ok";
  let migrations: "ok" | "running" | "failed" | "unknown" = "unknown";
  try {
    const rows = await withTimeout(
      db.$queryRaw<{ failed: bigint; running: bigint }[]>`
        SELECT count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL AND logs IS NOT NULL) AS failed,
               count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL AND logs IS NULL)     AS running
        FROM "_prisma_migrations"`,
      DB_TIMEOUT_MS,
    );
    migrations = Number(rows[0]?.failed ?? 0) > 0 ? "failed" : Number(rows[0]?.running ?? 0) > 0 ? "running" : "ok";
  } catch (e) {
    database = "unavailable";
    // Prisma messages start with a blank line; log the meaningful last line for operators.
    const msg = (e instanceof Error ? e.message : String(e)).split("\n").map((l) => l.trim()).filter(Boolean).pop();
    console.error("health: database check failed:", msg);
  }
  const ok = database === "ok" && (migrations === "ok" || migrations === "running");
  return Response.json(
    {
      status: ok ? "ok" : "error",
      checks: { app: "ok", database, migrations: database === "ok" ? migrations : "unknown" },
      version: process.env.APP_VERSION || "dev",
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
