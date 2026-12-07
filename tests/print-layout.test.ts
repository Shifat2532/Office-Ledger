import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { generateReport } from "@/server/reports/generate";
import { PRINT_CSP, PRINT_SCRIPT_HASH, toPrintDocument } from "@/server/reports/print";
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

/** Removes everything the print view adds, leaving the report document itself. */
const stripPrintAdditions = (html: string) =>
  html
    .replace(/<style>\nhtml, body \{ -webkit-print-color-adjust[\s\S]*?<\/style>/, "")
    .replace(/\n<div class="print-toolbar"[\s\S]*?<\/div>/, "")
    .replace(/<script>[\s\S]*?<\/script>\n/, "");
/** The generation timestamp differs between two calls by a minute at most. */
const noStamp = (html: string) => html.replace(/প্রস্তুত: [^<]*/, "প্রস্তুত: X");

async function fixture() {
  const a = await makeAccount();
  const w1 = await unitByName(a.accountId, "ওয়ার্ড ১");
  for (const name of ["মোঃ আব্দুল্লাহ্ <b>", "শ্রীকান্ত ক্ষেত্রী", "জ্যোৎস্না"]) await createMember(a.ctx, "SATHI", { orgUnitId: w1.id, name, joiningDate: TODAY });
  const p = await createProgramme(a.ctx, "SATHI", { name: "সাপ্তাহিক বৈঠক" });
  await createSession(a.ctx, "SATHI", { programmeId: p.id, heldOn: TODAY });
  return a;
}

describe("browser print view (Print / Save as PDF)", () => {
  it("contains exactly the preview document plus toolbar, print CSS and the print script", async () => {
    const a = await fixture();
    for (const [kind, q] of [
      ["monthly", { year: Y, month: M, group: "WARD" }],
      ["multi", { months: `${Y}-${M.padStart(2, "0")}` }],
    ] as const) {
      const preview = (await generateReport(a.ctx, "SATHI", kind, "html", q)).body as string;
      const print = await generateReport(a.ctx, "SATHI", kind, "print", q);
      expect(print.type).toBe("print");
      const html = print.body as string;
      // Same data and layout as the preview / server PDF.
      expect(noStamp(stripPrintAdditions(html))).toBe(noStamp(preview));
      expect(html).toContain("&lt;b&gt;"); // user text stays escaped
      expect(html).toContain("শ্রীকান্ত ক্ষেত্রী");
      // A4 landscape, embedded Bangla font, repeated table header, colours kept.
      expect(html).toContain("@page { size: A4 landscape;");
      expect(html).toMatch(/@font-face\{font-family:"Kalpurush";[^}]*src:url\(data:font\/ttf;base64,/);
      expect(html).toContain('font-family: "Times New Roman", "Liberation Serif", Tinos, "Kalpurush", serif;');
      expect(html).toContain(".grid thead { display: table-header-group; }");
      expect(html).toContain("print-color-adjust: exact");
      expect(html).toContain('content: "Page " counter(page) " of " counter(pages)');
      // Toolbar is visible on screen, hidden on paper.
      expect(html).toContain('id="print-btn">প্রিন্ট / PDF হিসেবে সেভ</button>');
      expect(html).toContain("@media print { .print-toolbar { display: none !important; } }");
      expect((html.match(/<script>/g) ?? []).length).toBe(1);
    }
  });

  it("the CSP allows only the print script, by its hash", () => {
    const html = toPrintDocument("<!doctype html><html><head><style></style></head><body>\n<p>x</p>\n</body></html>");
    const script = html.match(/<script>([\s\S]*?)<\/script>/)![1]!;
    expect(PRINT_SCRIPT_HASH).toBe(`sha256-${createHash("sha256").update(script).digest("base64")}`);
    expect(PRINT_CSP).toContain(`script-src '${PRINT_SCRIPT_HASH}'`);
    expect(PRINT_CSP).toContain("default-src 'none'");
    expect(PRINT_CSP).toContain("frame-ancestors 'none'");
    expect(PRINT_CSP).not.toContain("unsafe-eval");
    expect(PRINT_CSP).not.toMatch(/script-src[^;]*unsafe-inline/);
  });

  it("is not limited by the server-PDF page limit (no server Chromium) and is audited as an export", async () => {
    const a = await fixture();
    const q = { year: Y, month: M };
    process.env.PDF_MAX_PAGES = "1";
    const preview = (await generateReport(a.ctx, "SATHI", "monthly", "html", q)).body as string;
    expect(preview).toContain("PDF-এর জন্য অনেক বড়");
    const before = await db.auditLog.count({ where: { accountId: a.accountId, action: "report.export" } });
    const html = (await generateReport(a.ctx, "SATHI", "monthly", "print", q)).body as string;
    expect(html).toContain("জ্যোৎস্না");
    expect(html).not.toContain("PDF-এর জন্য অনেক বড়");
    const logs = await db.auditLog.findMany({ where: { accountId: a.accountId, action: "report.export" }, orderBy: { createdAt: "desc" } });
    expect(logs.length).toBe(before + 1);
    expect(logs[0]!.after).toMatchObject({ format: "print", kind: "monthly", ledger: "SATHI" });
  });
});
