// Compares PDF rendering variants on perf data (dev tool, *_perf DB only).
import { test } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { chromium } from "playwright-core";

function treeRss(root: number) {
  const kids = new Map<number, number[]>();
  for (const d of readdirSync("/proc").filter((x) => /^\d+$/.test(x))) {
    try {
      const st = readFileSync(`/proc/${d}/stat`, "utf8");
      const ppid = Number(st.slice(st.lastIndexOf(")") + 2).split(" ")[1]);
      kids.set(ppid, [...(kids.get(ppid) ?? []), Number(d)]);
    } catch {}
  }
  let kb = 0;
  const stack = [root];
  while (stack.length) {
    const p = stack.pop()!;
    if (p !== root) {
      try {
        kb += Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${p}/status`, "utf8"))?.[1] ?? 0);
      } catch {}
    }
    stack.push(...(kids.get(p) ?? []));
  }
  return Math.round(kb / 1024);
}

test("pdf variants", async () => {
  if (!/_perf\?/.test(process.env.DATABASE_URL ?? "")) throw new Error("perf DB only");
  const prisma = new PrismaClient();
  const { buildMatrix, makePeriod } = await import("../../src/server/services/reports");
  const { renderReportHtml } = await import("../../src/server/reports/html");
  const user = await prisma.user.findUniqueOrThrow({ where: { username: "perf" } });
  const ctx = { userId: user.id, accountId: user.accountId, scopeOrgUnitId: user.scopeOrgUnitId, scopeLevel: "SHAKHA" as const };
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date());
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  const prev = m === 1 ? makePeriod(y - 1, 12) : makePeriod(y, m - 1);
  const mtx = await buildMatrix(ctx, "SATHI", { periods: [prev] });
  const html = renderReportHtml(mtx, [], { groupLevel: "", generatedAt: new Date(), kind: "monthly" });
  const footer = '<div style="width:100%;text-align:center;font-size:8px;color:#555;font-family:Arial,sans-serif">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>';
  const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage", "--font-render-hinting=none"] });
  let y2 = y, m2 = m;
  const periods = [];
  for (let i = 0; i < 12; i++) {
    periods.unshift(makePeriod(y2, m2));
    m2--;
    if (!m2) (m2 = 12), y2--;
  }
  const m12 = await buildMatrix(ctx, "SATHI", { periods });
  const cases: [string, typeof mtx, number][] = [
    ["monthly", mtx, 500],
    ["monthly", mtx, 1000],
    ["monthly", mtx, 2000],
    ["monthly", mtx, mtx.rows.length],
    ["12-month", m12, 250],
    ["12-month", m12, 500],
    ["12-month", m12, 1000],
  ];
  for (const [label, base, n] of cases) {
    const sub = { ...base, rows: base.rows.slice(0, n) };
    const h = renderReportHtml(sub, [], { groupLevel: "", generatedAt: new Date(), kind: label === "monthly" ? "monthly" : "multi" });
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    let peak = 0;
    let stop = false;
    const poll = (async () => {
      while (!stop) {
        peak = Math.max(peak, treeRss(process.pid));
        await new Promise((r) => setTimeout(r, 25));
      }
    })();
    const t = performance.now();
    await page.setContent(h, { waitUntil: "load" });
    const pdf = await page.pdf({ format: "A4", landscape: true, printBackground: true, preferCSSPageSize: true, displayHeaderFooter: true, headerTemplate: "<span></span>", footerTemplate: footer, margin: { top: "10mm", bottom: "12mm", left: "9mm", right: "9mm" } });
    const ms = Math.round(performance.now() - t);
    stop = true;
    await poll;
    const pages = (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    console.log(`${label} rows=${n} sessions=${base.sessions.length} cells=${n * base.sessions.length}: ${ms}ms, chromium peak ${peak}MB, ${pages} pages, ${(pdf.length / 1024).toFixed(0)}KB, html ${(h.length / 1048576).toFixed(1)}MB`);
    await context.close();
  }
  await browser.close();
  await prisma.$disconnect();
}, 900_000);
