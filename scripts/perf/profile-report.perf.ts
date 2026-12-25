// Profiles the report engine phases directly against the *_perf database (dev tool).
import { PrismaClient } from "@prisma/client";
const url = process.env.DATABASE_URL ?? "";
if (!/_perf\?/.test(url)) throw new Error("perf DB only");
const prisma = new PrismaClient();

import { test } from "vitest";

test("profile report engine", async () => {
  const { buildMatrix, makePeriod } = await import("../../src/server/services/reports");
  const { renderReportHtml } = await import("../../src/server/reports/html");
  const { renderReportXlsx } = await import("../../src/server/reports/xlsx");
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
  const mem = () => Math.round(process.memoryUsage().rss / 1048576);
  for (const [label, ps] of [["1 month", [periods[10]!]], ["12 months", periods]] as const) {
    for (let run = 0; run < 3; run++) {
      global.gc?.();
      const t0 = performance.now();
      const mtx = await buildMatrix(ctx, "SATHI", { periods: [...ps] });
      const t1 = performance.now();
      const json = JSON.stringify(mtx);
      const t2 = performance.now();
      const html = renderReportHtml(mtx, [], { groupLevel: "", generatedAt: new Date(), kind: "multi" });
      const t3 = performance.now();
      const xlsx = await renderReportXlsx(mtx, [], { groupLevel: "", generatedAt: new Date() });
      const t4 = performance.now();
      console.log(`${label} run${run}: rows=${mtx.rows.length} sessions=${mtx.sessions.length} cells=${mtx.rows.length * mtx.sessions.length} | buildMatrix ${Math.round(t1 - t0)}ms | JSON ${Math.round(t2 - t1)}ms (${(json.length / 1048576).toFixed(1)}MB) | HTML ${Math.round(t3 - t2)}ms (${(html.length / 1048576).toFixed(1)}MB) | XLSX ${Math.round(t4 - t3)}ms (${(xlsx.length / 1048576).toFixed(1)}MB) | rss=${mem()}MB`);
    }
  }
  await prisma.$disconnect();
}, 600_000);
