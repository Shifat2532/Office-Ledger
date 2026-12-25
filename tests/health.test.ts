import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { ownerDb } from "./helpers";
import { GET } from "@/app/api/health/route";

describe("GET /api/health", () => {
  it("200 with app, database and migrations ok; reveals no data; not cached", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toMatchObject({ status: "ok", checks: { app: "ok", database: "ok", migrations: "ok" } });
    expect(Object.keys(body).sort()).toEqual(["checks", "status", "uptimeSeconds", "version"]);
  });

  it("200 with migrations 'running' while a deploy applies a migration (old app keeps serving)", async () => {
    const id = randomUUID();
    await ownerDb.$executeRaw`INSERT INTO "_prisma_migrations" (id, checksum, migration_name, started_at, applied_steps_count)
                         VALUES (${id}, 'test', 'zz_health_test_running', now(), 0)`;
    try {
      const res = await GET();
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ status: "ok", checks: { database: "ok", migrations: "running" } });
    } finally {
      await ownerDb.$executeRaw`DELETE FROM "_prisma_migrations" WHERE id = ${id}`;
    }
  });

  it("503 when a migration failed (Prisma recorded an error in logs)", async () => {
    const id = randomUUID();
    await ownerDb.$executeRaw`INSERT INTO "_prisma_migrations" (id, checksum, migration_name, started_at, applied_steps_count, logs)
                         VALUES (${id}, 'test', 'zz_health_test_failed', now(), 0, 'ERROR: relation already exists')`;
    try {
      const res = await GET();
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body).toMatchObject({ status: "error", checks: { database: "ok", migrations: "failed" } });
      expect(JSON.stringify(body)).not.toContain("relation already exists");
    } finally {
      await ownerDb.$executeRaw`DELETE FROM "_prisma_migrations" WHERE id = ${id}`;
    }
    expect((await GET()).status).toBe(200);
  });
});
