// Repeats buildMatrix (12 months) to study run-to-run variance (dev tool, *_perf DB only).
import { test } from "vitest";
import { PrismaClient } from "@prisma/client";

test("buildMatrix variance", async () => {
  if (!/_perf\?/.test(process.env.DATABASE_URL ?? "")) throw new Error("perf DB only");
  const prisma = new PrismaClient();
  const { buildMatrix, makePeriod } = await import("../../src/server/services/reports");
  const user = await prisma.user.findUniqueOrThrow({ where: { username: "perf" } });
  const ctx = { userId: user.id, accountId: user.accountId, scopeOrgUnitId: user.scopeOrgUnitId, scopeLevel: "SHAKHA" as const };
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date());
  let y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  const periods = [];
  for (let i = 0; i < 12; i++) {
    periods.unshift(makePeriod(y, m));
    m--;
    if (!m) (m = 12), y--;
  }
  const times: number[] = [];
  for (let i = 0; i < 8; i++) {
    const t = performance.now();
    await buildMatrix(ctx, "SATHI", { periods });
    times.push(Math.round(performance.now() - t));
  }
  console.log("buildMatrix 12mo x8:", times.join(", "), "ms; rss", Math.round(process.memoryUsage().rss / 1048576), "MB");
  await prisma.$disconnect();
}, 600_000);
