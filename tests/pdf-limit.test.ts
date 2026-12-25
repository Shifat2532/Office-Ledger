import { afterEach, describe, expect, it } from "vitest";
import { AppError } from "@/server/errors";
import { estimatePdfPages, pdfLimitInfo, pdfMaxPages } from "@/server/reports/limits";
import { generateReport } from "@/server/reports/generate";
import { createMember } from "@/server/services/members";
import { createProgramme } from "@/server/services/programmes";
import { createSession } from "@/server/services/sessions";
import { todayISO } from "@/lib/dates";
import { makeAccount, unitByName } from "./helpers";

const TODAY = todayISO();
const Y = TODAY.slice(0, 4);
const M = String(Number(TODAY.slice(5, 7)));
const prevLimit = process.env.PDF_MAX_PAGES;
afterEach(() => {
  if (prevLimit === undefined) delete process.env.PDF_MAX_PAGES;
  else process.env.PDF_MAX_PAGES = prevLimit;
});
const fake = (rows: number, sessions: number) => ({ rows: Array.from({ length: rows }) as never[], sessions: Array.from({ length: sessions }) as never[] });

describe("PDF size guard", () => {
  it("estimates pages from rows and column chunks (calibrated on perf data)", () => {
    // A4 portrait (≤ 12 programme columns), measured: 200 × 4 → 6 pages, 500 × 8 → 25.
    expect(estimatePdfPages(fake(200, 4))).toBe(7);
    expect(estimatePdfPages(fake(500, 8))).toBe(2 * 14 + 1);
    // A4 landscape (> 12 columns), measured: 300 × 20 → 23 pages, 100 × 40 → 12, 300 × 101 → 68.
    expect(estimatePdfPages(fake(300, 20))).toBe(2 * 13 + 1);
    expect(estimatePdfPages(fake(300, 101))).toBe(6 * 13 + 1);
    expect(estimatePdfPages(fake(4700, 101))).toBe(6 * 196 + 1); // ~1,180 pages → refused by default
    expect(estimatePdfPages(fake(0, 0))).toBe(2);
    expect(pdfMaxPages()).toBe(200);
    process.env.PDF_MAX_PAGES = "500";
    expect(pdfLimitInfo(fake(4700, 101))).toMatchObject({ allowed: false, maxPages: 500 });
    expect(pdfLimitInfo(fake(4362, 8))).toMatchObject({ allowed: true });
    process.env.PDF_MAX_PAGES = "nonsense";
    expect(pdfMaxPages()).toBe(200);
  });

  it("refuses oversized PDFs with guidance, shows a notice in preview, reports limits in JSON; Excel unaffected", async () => {
    const a = await makeAccount();
    const w1 = await unitByName(a.accountId, "ওয়ার্ড ১");
    for (let i = 0; i < 3; i++) await createMember(a.ctx, "SATHI", { orgUnitId: w1.id, name: `সাথী ${i}`, joiningDate: TODAY });
    const p = await createProgramme(a.ctx, "SATHI", { name: "বৈঠক" });
    await createSession(a.ctx, "SATHI", { programmeId: p.id, heldOn: TODAY });
    const q = { year: Y, month: M };
    const ok = await generateReport(a.ctx, "SATHI", "monthly", "json", q);
    expect((ok.body as { pdf: { allowed: boolean; estimatedPages: number } }).pdf).toMatchObject({ allowed: true, estimatedPages: 2 });

    process.env.PDF_MAX_PAGES = "1";
    const json = await generateReport(a.ctx, "SATHI", "monthly", "json", q);
    expect((json.body as { pdf: { allowed: boolean } }).pdf.allowed).toBe(false);
    let e: AppError | null = null;
    try {
      await generateReport(a.ctx, "SATHI", "monthly", "pdf", q);
    } catch (x) {
      e = x as AppError;
    }
    expect(e?.code).toBe("CONFLICT");
    expect((e?.details as { reason: string }).reason).toBe("PDF_TOO_LARGE");
    expect(e?.message).toContain("Excel");
    const html = await generateReport(a.ctx, "SATHI", "monthly", "html", q);
    expect(html.body as string).toContain("PDF-এর জন্য অনেক বড়");
    const xlsx = await generateReport(a.ctx, "SATHI", "monthly", "xlsx", q);
    expect((xlsx.body as Buffer).length).toBeGreaterThan(1000);
  });
});
