import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { db } from "@/server/db";
import { AppError } from "@/server/errors";
import { buildMatrix, makePeriod } from "@/server/services/reports";
import { addNote, deleteNote, listNotes, updateNote } from "@/server/services/notes";
import { generateReport } from "@/server/reports/generate";
import { COLS_IN_LAST_TABLE, columnChunks } from "@/server/reports/html";
import { closePdfBrowser } from "@/server/reports/pdf";
import { saveAttendance } from "@/server/services/attendance";
import { createProgramme } from "@/server/services/programmes";
import { createSession } from "@/server/services/sessions";
import { createMember, transferMember } from "@/server/services/members";
import type { LedgerCtx } from "@/server/services/scope";
import { addDaysISO, monthStartISO, todayISO } from "@/lib/dates";
import { insertAttendance, insertSession, makeAccount, unitByName } from "./helpers";

const err = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as AppError;
  }
  throw new Error("expected rejection");
};

const TODAY = todayISO();
const THIS_MONTH = monthStartISO(TODAY);
const LAST_MONTH = monthStartISO(addDaysISO(THIS_MONTH, -1));
const OLD = monthStartISO(addDaysISO(LAST_MONTH, -1));
const Y = Number(TODAY.slice(0, 4));
const M = Number(TODAY.slice(5, 7));
const LY = Number(LAST_MONTH.slice(0, 4));
const LM = Number(LAST_MONTH.slice(5, 7));
const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;
const OUT = "e2e/.output";
const hasPoppler = (() => {
  try {
    execFileSync("pdftotext", ["-v"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

afterAll(async () => {
  await closePdfBrowser();
});

async function setup(username?: string) {
  const a = await makeAccount(username ? { username } : {});
  const u = {
    root: a.rootUnitId,
    north: (await unitByName(a.accountId, "উত্তর থানা")).id,
    w1: (await unitByName(a.accountId, "ওয়ার্ড ১")).id,
    w3: (await unitByName(a.accountId, "ওয়ার্ড ৩")).id,
  };
  const add = (name: string, unit: string, joiningDate = OLD) => createMember(a.ctx, "SATHI", { orgUnitId: unit, name, joiningDate });
  const m = {
    a: await add("আব্দুল্লাহ আল মাহমুদ", u.w1),
    b: await add("মুশফিকুর রহমান", u.w1),
    c: await add("শেখ সাব্বির হোসেন", u.w3),
  };
  const sathi = await createProgramme(a.ctx, "SATHI", { name: "সাথী বৈঠক" });
  const quran = await createProgramme(a.ctx, "SATHI", { name: "কুরআন ক্লাস" });
  // last month (locked): inserted directly, as it would exist from earlier use
  const past = await insertSession(a.accountId, u.root, addDaysISO(LAST_MONTH, 4));
  await insertAttendance(past.id, m.a.id, u.w1, "PRESENT");
  await insertAttendance(past.id, m.c.id, u.w3, "LEAVE");
  const s1 = await createSession(a.ctx, "SATHI", { programmeId: sathi.id, heldOn: TODAY });
  const s2 = await createSession(a.ctx, "SATHI", { programmeId: quran.id, heldOn: TODAY, orgUnitId: u.north });
  await saveAttendance(a.ctx, s1.id, {
    changes: [
      { memberId: m.a.id, status: "LATE", expectedVersion: null },
      { memberId: m.b.id, status: "PRESENT", expectedVersion: null },
      { memberId: m.c.id, status: "ABSENT", expectedVersion: null },
    ],
  });
  await saveAttendance(a.ctx, s2.id, { changes: [{ memberId: m.a.id, status: "PRESENT", expectedVersion: null }] });
  return { ...a, u, m, sathi, quran, past, s1, s2, add };
}

describe("report engine (live data)", () => {
  it("monthly: programme + date per column, late within present, unmarked vs N/A separate", async () => {
    const { ctx, m, s1, s2, add, u } = await setup();
    const newcomer = await add("নবাগত সাথী", u.w3, TODAY);
    const r = await buildMatrix(ctx, "SATHI", { periods: [makePeriod(Y, M)] });
    expect(r.sessions.map((s) => [s.programmeName, s.heldOn])).toEqual([
      ["সাথী বৈঠক", TODAY],
      ["কুরআন ক্লাস", TODAY],
    ]);
    const col = (id: string) => r.sessions.findIndex((s) => s.id === id);
    const row = (id: string) => r.rows.find((x) => x.memberIds.includes(id))!;
    expect(row(m.a.id).cells[col(s1.id)]).toBe("LATE");
    expect(row(m.c.id).cells[col(s2.id)]).toBeNull(); // not in উত্তর থানা → N/A
    expect(row(m.b.id).cells[col(s2.id)]).toBe("U"); // on roster, not recorded
    expect(row(newcomer.id).cells[col(s1.id)]).toBe("U"); // joined today, session today
    expect(r.sessionTotals[col(s1.id)]).toEqual({ total: 4, present: 2, late: 1, leave: 0, absent: 1, unmarked: 1 });
    expect(r.summary).toMatchObject({ workforce: 4, sessions: 2, present: 3, late: 1, absent: 1, unmarked: 2, notApplicable: 2 });
    expect(r.summary.present + r.summary.leave + r.summary.absent + r.summary.unmarked).toBe(r.summary.total);
  });

  it("multi-month: sessions identified by month & date; rows follow joining date and transfers", async () => {
    const { ctx, m, past, u, add } = await setup();
    // (m.b has attendance today, so a transfer effective today is refused by the history guard)
    const d = await add("স্থানান্তরিত সাথী", u.w1, THIS_MONTH); // joining before the locked month's session is refused
    await transferMember(ctx, d.id, { orgUnitId: u.w3, effectiveDate: TODAY });
    const r = await buildMatrix(ctx, "SATHI", { periods: [makePeriod(Y, M), makePeriod(LY, LM)] });
    expect(r.periods.map((p) => [p.year, p.month])).toEqual([
      [LY, LM],
      [Y, M],
    ]);
    expect(r.sessions[0]).toMatchObject({ id: past.id, year: LY, month: LM, heldOn: addDaysISO(LAST_MONTH, 4) });
    expect(r.sessions.slice(1).every((s) => s.month === M)).toBe(true);
    const row = (id: string) => r.rows.find((x) => x.memberIds.includes(id))!;
    expect(row(m.a.id).cells[0]).toBe("PRESENT");
    expect(row(m.c.id).cells[0]).toBe("LEAVE");
    expect(row(m.b.id).cells[0]).toBe("U");
    expect(row(d.id).cells[0]).toBeNull(); // joined after last month's session → not applicable
    expect(row(d.id).unitId).toBe(u.w3); // grouped by the unit held at the end of the range
    // unit filter uses that grouping; programme filter narrows the columns
    const north = await buildMatrix(ctx, "SATHI", { periods: [makePeriod(Y, M)], unitId: u.north });
    expect(north.rows.map((x) => x.name)).toEqual(["আব্দুল্লাহ আল মাহমুদ", "মুশফিকুর রহমান"]); // the transferred member now groups under ওয়ার্ড ৩
    const only = await buildMatrix(ctx, "SATHI", { periods: [makePeriod(Y, M)], programmeId: (await db.programme.findFirstOrThrow({ where: { name: "কুরআন ক্লাস" } })).id });
    expect(only.sessions).toHaveLength(1);
    expect((await err(buildMatrix(ctx, "SATHI", { periods: Array.from({ length: 13 }, (_, i) => makePeriod(2025, (i % 12) + 1)) }))).code).toBe("VALIDATION");
  });

  it("people who joined after the range are excluded; those who left inside it stay with N/A after leaving", async () => {
    const { ctx, add, u } = await setup();
    const r1 = await buildMatrix(ctx, "SATHI", { periods: [makePeriod(LY, LM)] });
    const late = await add("পরে আসা", u.w1, TODAY);
    const r2 = await buildMatrix(ctx, "SATHI", { periods: [makePeriod(LY, LM)] });
    expect(r2.rows.map((x) => x.personId)).toEqual(r1.rows.map((x) => x.personId));
    expect(r2.rows.some((x) => x.memberIds.includes(late.id))).toBe(false);
  });

  it("isolation: other accounts and out-of-scope units/programmes", async () => {
    const { m } = await setup();
    const b = await makeAccount({ username: "other" });
    const rb = await buildMatrix(b.ctx, "SATHI", { periods: [makePeriod(Y, M)] });
    expect(rb.rows).toHaveLength(0);
    expect(rb.sessions).toHaveLength(0);
    const anyProg = await db.programme.findFirstOrThrow({ where: { name: "সাথী বৈঠক" } });
    expect((await err(buildMatrix(b.ctx, "SATHI", { periods: [makePeriod(Y, M)], programmeId: anyProg.id }))).code).toBe("NOT_FOUND");
    const unit = await db.memberAssignment.findFirstOrThrow({ where: { memberId: m.a.id } });
    expect((await err(buildMatrix(b.ctx, "SATHI", { periods: [makePeriod(Y, M)], unitId: unit.orgUnitId }))).code).toBe("NOT_FOUND");
  });
});

describe("report notes (কর্মসূচি / পরামর্শ / সিদ্ধান্ত)", () => {
  it("add, edit, delete with audit; scoped per unit; past months allowed", async () => {
    const { ctx, u } = await setup();
    const n1 = await addNote(ctx, "SATHI", { year: Y, month: M, kind: "KORMOSUCHI", content: "  মাসিক সাথী বৈঠক আয়োজন " });
    await addNote(ctx, "SATHI", { year: Y, month: M, kind: "KORMOSUCHI", content: "কুরআন ক্লাস নিয়মিত করা" });
    const p = await addNote(ctx, "SATHI", { year: LY, month: LM, kind: "PORAMORSHO", content: "উপস্থিতি বাড়াতে হবে" });
    let list = await listNotes(ctx, "SATHI", { year: Y, month: M });
    expect(list.notes.KORMOSUCHI.map((x) => x.content)).toEqual(["মাসিক সাথী বৈঠক আয়োজন", "কুরআন ক্লাস নিয়মিত করা"]);
    await updateNote(ctx, n1.id, { content: "মাসিক সাথী বৈঠক (সংশোধিত)" });
    await deleteNote(ctx, p.id);
    list = await listNotes(ctx, "SATHI", { year: Y, month: M });
    expect(list.notes.KORMOSUCHI[0]!.content).toBe("মাসিক সাথী বৈঠক (সংশোধিত)");
    expect((await listNotes(ctx, "SATHI", { year: LY, month: LM })).notes.PORAMORSHO).toHaveLength(0);
    expect(await db.auditLog.count({ where: { action: { in: ["note.create", "note.update", "note.delete"] } } })).toBe(5);
    expect((await err(addNote(ctx, "SATHI", { year: Y, month: M, kind: "SIDDHANTO", content: " " }))).code).toBe("VALIDATION");
    expect((await err(addNote(ctx, "SATHI", { year: Y, month: M, kind: "OTHER", content: "x" }))).code).toBe("VALIDATION");
    // a thana keeps its own notes and cannot touch the shakha's
    const thana: LedgerCtx = { ...ctx, scopeOrgUnitId: u.north, scopeLevel: "THANA" };
    expect((await listNotes(thana, "SATHI", { year: Y, month: M })).notes.KORMOSUCHI).toHaveLength(0);
    expect((await err(updateNote(thana, n1.id, { content: "x" }))).code).toBe("NOT_FOUND");
    const b = await makeAccount({ username: "other" });
    expect((await err(deleteNote(b.ctx, n1.id))).code).toBe("NOT_FOUND");
  });
});

describe("শপথের তারিখ", () => {
  it("a person's programmes count from their oath date; earlier ones are not counted for them", async () => {
    const { ctx, accountId, u, add, s1 } = await setup();
    const before = await insertSession(accountId, u.root, addDaysISO(TODAY, -3)); // before the oath
    const sworn = await add("নতুন শপথ নেওয়া সাথী", u.w1, addDaysISO(TODAY, -1));
    const prev = monthStartISO(addDaysISO(TODAY, -3));
    const periods = [...new Set([prev, monthStartISO(TODAY)])].map((d) => makePeriod(Number(d.slice(0, 4)), Number(d.slice(5, 7))));
    const r = await buildMatrix(ctx, "SATHI", { periods });
    const col = (id: string) => r.sessions.findIndex((s) => s.id === id);
    const row = r.rows.find((x) => x.memberIds.includes(sworn.id))!;
    expect(row.cells[col(before.id)]).toBeNull(); // "—": before the oath, not counted
    expect(row.cells[col(s1.id)]).toBe("U"); // after the oath: counted (not yet marked)
    const applicable = r.sessions.filter((s) => s.heldOn >= addDaysISO(TODAY, -1)).length;
    expect(row.totals.total).toBe(applicable); // মোট প্রোগ্রাম = programmes from the oath date only
    const old = r.rows.find((x) => x.name === "আব্দুল্লাহ আল মাহমুদ")!;
    expect(old.cells[col(before.id)]).not.toBeNull(); // someone sworn in earlier does count it
  });
});

describe("rendering: HTML preview, PDF and Excel", () => {
  it("HTML follows the paper layout and escapes user text", async () => {
    const { ctx, add, u } = await setup();
    await add('<script>alert("x")</script> সাথী', u.w1);
    await addNote(ctx, "SATHI", { year: Y, month: M, kind: "SIDDHANTO", content: "পরের বৈঠক শুক্রবার" });
    const r = await generateReport(ctx, "SATHI", "monthly", "html", { year: String(Y), month: String(M) });
    const html = r.body as string;
    for (const s of ["সাথী কার্য বিবরণী-", "শাখার নামঃ রেডিয়্যান্ট একাডেমি", "মাসের নামঃ", "মোট সাথী সংখ্যাঃ ৪ জন", "প্রোগ্রামের তারিখঃ", "মোট উপস্থিতিঃ", "ওয়ার্ড ১<br><span class=\"cnt\">(৩)</span>", "সংকেত"]) {
      expect(html).toContain(s);
    }
    // কর্মসূচি / পরামর্শ / সিদ্ধান্ত are not printed: only the attendance table.
    for (const s of ["কর্মসূচিঃ", "পরামর্শসমূহঃ", "সিদ্ধান্তসমূহঃ", "পরের বৈঠক শুক্রবার"]) expect(html).not.toContain(s);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("@font-face");
  });

  it("PDF: real file, A4 portrait, embedded Bangla font, correct Unicode text", async () => {
    const { ctx } = await setup();
    await addNote(ctx, "SATHI", { year: Y, month: M, kind: "KORMOSUCHI", content: "সাপ্তাহিক কুরআন ক্লাস ও প্রশিক্ষণ" });
    const r = await generateReport(ctx, "SATHI", "monthly", "pdf", { year: String(Y), month: String(M) });
    const pdf = r.body as Buffer;
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(r.fileName).toMatch(/^sathi-monthly-report-\d{4}-\d{2}\.pdf$/);
    mkdirSync(OUT, { recursive: true });
    const file = `${OUT}/report-monthly.pdf`;
    writeFileSync(file, pdf);
    if (hasPoppler) {
      const info = execFileSync("pdfinfo", [file]).toString();
      expect(info).toMatch(/Page size:\s+59[45]\.\d+ x 841\.\d+ pts \(A4\)/); // A4 portrait
      const fonts = execFileSync("pdffonts", [file]).toString();
      expect(fonts).toMatch(/Kalpurush/); // Bangla
      expect(fonts.split("\n").filter((l) => l.includes("Kalpurush")).every((l) => /\byes\b/.test(l))).toBe(true); // embedded
      expect(fonts).toMatch(/TimesNewRoman|LiberationSerif|Tinos/); // English: Times New Roman or its metric twin
      // pdftotext inserts spaces between Indic glyph clusters, so compare without whitespace.
      const text = execFileSync("pdftotext", [file, "-"]).toString().replace(/\s+/g, "");
      for (const s of ["সাথী কার্য বিবরণী", "শাখার নামঃ রেডিয়্যান্ট একাডেমি", "প্রোগ্রামের তারিখঃ", "আব্দুল্লাহ আল মাহমুদ", "মুশফিকুর রহমান", "শেখ সাব্বির হোসেন"]) {
        expect(text).toContain(s.replace(/\s+/g, ""));
      }
      expect(text).not.toContain("সাপ্তাহিককুরআনক্লাসওপ্রশিক্ষণ"); // notes are not printed
      execFileSync("pdftoppm", ["-png", "-r", "70", "-f", "1", "-l", "1", file, `${OUT}/report-monthly`]);
    }
    expect(await db.auditLog.count({ where: { action: "report.export" } })).toBe(1);
  }, 60_000);

  it("PDF for several months: only each person's totals and আনুগত্যের হার (no programme columns)", async () => {
    const { ctx, accountId, u, sathi } = await setup();
    for (let d = 1; d <= 18; d++) {
      const date = addDaysISO(LAST_MONTH, d - 1);
      if (date >= THIS_MONTH) break;
      await db.programmeSession.create({ data: { accountId, programmeId: sathi.id, programmeName: "সাথী বৈঠক", ledgerType: "SATHI", orgUnitId: u.root, heldOn: new Date(date) } });
    }
    const r = await generateReport(ctx, "SATHI", "multi", "pdf", { months: `${ym(LY, LM)},${ym(Y, M)}`, group: "THANA" });
    const file = `${OUT}/report-multi.pdf`;
    writeFileSync(file, r.body as Buffer);
    if (hasPoppler) {
      const pages = Number(/Pages:\s+(\d+)/.exec(execFileSync("pdfinfo", [file]).toString())![1]);
      expect(pages).toBeGreaterThanOrEqual(1);
      // pdftotext -layout can insert a space inside a conjunct (e.g. "নভেম্ব র"), so compare without whitespace.
      const text = execFileSync("pdftotext", ["-layout", file, "-"]).toString().replace(/\s+/g, "");
      expect(text).toContain(`${["জানুয়ারি", "ফেব্রুয়ারি", "মার্চ", "এপ্রিল", "মে", "জুন", "জুলাই", "আগস্ট", "সেপ্টেম্বর", "অক্টোবর", "নভেম্বর", "ডিসেম্বর"][LM - 1]}`);
      execFileSync("pdftoppm", ["-png", "-r", "60", "-f", "1", "-l", "1", file, `${OUT}/report-multi`]);
    }
    const html = (await generateReport(ctx, "SATHI", "multi", "html", { months: `${ym(LY, LM)},${ym(Y, M)}` })).body as string;
    const n = ((await generateReport(ctx, "SATHI", "multi", "json", { months: `${ym(LY, LM)},${ym(Y, M)}` })).body as { sessions: unknown[] }).sessions.length;
    expect(n).toBeGreaterThan(COLS_IN_LAST_TABLE);
    // One portrait table of totals instead of month-by-month programme columns.
    expect(columnChunks(n).length).toBeGreaterThanOrEqual(2); // the per-programme layout would have needed several tables
    expect((html.match(/<table class="grid">/g) ?? []).length).toBe(0);
    expect((html.match(/data-layout="summary"/g) ?? []).length).toBe(1);
    expect(html).toContain("size: A4 portrait");
    expect(html).not.toContain('class="prog');
    expect(html).not.toContain('class="month');
    expect(html).not.toContain("প্রোগ্রামের তারিখঃ");
    expect(html).toContain('<th class="tot">মোট প্রোগ্রাম</th><th class="tot">উপস্থিত</th><th class="tot">লেট</th><th class="tot">ছুটি</th><th class="tot">অনুপস্থিত</th><th class="tot">আনুগত্যের হার</th></tr>');
    // A person row: name, then the six totals (last one a percentage).
    expect(html).toMatch(/আব্দুল্লাহ আল মাহমুদ<\/td>(<td class="c(?: b)?">[০-৯]+<\/td>){5}<td class="c b">(?:[০-৯]+%|—)<\/td><\/tr>/);
  }, 60_000);

  it("Excel: formatted sheet with AutoFilter, frozen panes, header rows, summary, notes and legend", async () => {
    const { ctx } = await setup();
    await addNote(ctx, "SATHI", { year: Y, month: M, kind: "PORAMORSHO", content: "নিয়মিত উপস্থিত থাকুন" });
    const r = await generateReport(ctx, "SATHI", "multi", "xlsx", { months: `${ym(LY, LM)},${ym(Y, M)}` });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.body as unknown as ExcelJS.Buffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["রিপোর্ট", "সারসংক্ষেপ", "কর্মসূচি-পরামর্শ-সিদ্ধান্ত", "সংকেত"]);
    const ws = wb.getWorksheet("রিপোর্ট")!;
    expect(ws.autoFilter).toBeTruthy();
    expect(ws.views[0]).toMatchObject({ state: "frozen", xSplit: 3 });
    const rows = ws.getSheetValues().filter(Boolean) as unknown[][];
    const flat = rows.map((r) => (r as unknown[]).filter((x) => x != null).map(String));
    expect(flat.some((r) => r.includes("মাস"))).toBe(true);
    expect(flat.some((r) => r.includes("প্রোগ্রামের তারিখ") && r.includes(`${TODAY.slice(8)}/${TODAY.slice(5, 7)}/${TODAY.slice(0, 4)}`))).toBe(true); // day/month/year
    const dataRow = flat.find((r) => r.includes("আব্দুল্লাহ আল মাহমুদ"))!;
    expect(dataRow).toContain("✓•"); // লেট
    expect(dataRow).toContain("✓"); // উপস্থিত
    // Month line: the first column of the second month has a medium black left border.
    let personRow = 0;
    ws.eachRow((row, i) => {
      if ((row.values as unknown[]).includes("আব্দুল্লাহ আল মাহমুদ")) personRow = i;
    });
    const lefts = [...Array(ws.columnCount).keys()].map((i) => ws.getRow(personRow).getCell(i + 1).border?.left?.style);
    expect(lefts.filter((x) => x === "medium").length).toBe(1);
    expect(dataRow).not.toContain("P");
    const notes = wb.getWorksheet("কর্মসূচি-পরামর্শ-সিদ্ধান্ত")!;
    expect(notes.getRow(2).getCell(5).value).toBe("নিয়মিত উপস্থিত থাকুন");
  });

  it("generating reports never changes historical data", async () => {
    const { ctx } = await setup();
    const snapshot = async () =>
      JSON.stringify(
        await Promise.all([
          db.attendance.findMany({ orderBy: { id: "asc" } }),
          db.attendanceEvent.findMany({ orderBy: { id: "asc" } }),
          db.member.findMany({ orderBy: { id: "asc" } }),
          db.memberAssignment.findMany({ orderBy: { id: "asc" } }),
          db.programmeSession.findMany({ orderBy: { id: "asc" } }),
          db.person.findMany({ orderBy: { id: "asc" } }),
        ]),
        (_k, v) => (typeof v === "bigint" ? v.toString() : v),
      );
    const before = await snapshot();
    for (const format of ["json", "html", "xlsx", "pdf"] as const) {
      await generateReport(ctx, "SATHI", "monthly", format, { year: String(Y), month: String(M) });
      await generateReport(ctx, "SATHI", "multi", format, { months: `${ym(LY, LM)},${ym(Y, M)}`, group: "WARD" });
    }
    expect(await snapshot()).toBe(before);
  }, 90_000);

  it("validates report parameters", async () => {
    const { ctx } = await setup();
    expect((await err(generateReport(ctx, "SATHI", "multi", "json", { months: "2026-13" }))).code).toBe("VALIDATION");
    expect((await err(generateReport(ctx, "SATHI", "multi", "json", {}))).code).toBe("VALIDATION");
    expect((await err(generateReport(ctx, "SATHI", "monthly", "json", { year: String(Y), month: String(M), group: "X" }))).code).toBe("VALIDATION");
    const ward: LedgerCtx = { ...ctx, scopeLevel: "WARD" };
    expect((await err(generateReport(ward, "SATHI", "monthly", "json", { year: String(Y), month: String(M) }))).code).toBe("FORBIDDEN");
  });
});

void existsSync;

describe("ব্যক্তিগত রিপোর্ট (one person, from the report page)", () => {
  it("lists that person's programmes, month-wise totals and আনুগত্যের হার; nobody else", async () => {
    const { ctx, m } = await setup();
    const months = `${ym(LY, LM)},${ym(Y, M)}`;
    const matrix = await buildMatrix(ctx, "SATHI", { periods: [makePeriod(LY, LM), makePeriod(Y, M)] });
    const pid = (id: string) => matrix.rows.find((r) => r.memberIds.includes(id))!.personId;
    const html = (await generateReport(ctx, "SATHI", "multi", "html", { months, person: pid(m.c.id) })).body as string;
    // শেখ সাব্বির: last month ছুটি, this month সাথী বৈঠক ছুটি ছাড়া অনুপস্থিত; কুরআন ক্লাস not his unit → not listed.
    expect(html).toContain("শেখ সাব্বির হোসেন");
    expect(html).not.toContain("আব্দুল্লাহ আল মাহমুদ");
    expect(html).not.toContain("মুশফিকুর রহমান");
    expect(html).toContain('data-testid="person-rate">৫০%<');
    expect(html).toContain("মাসভিত্তিক হিসাব");
    expect((html.match(/<td class="st /g) ?? []).length).toBe(2);
    expect(html).toContain('<td class="st v">ছুটি</td>');
    expect(html).toContain('<td class="st a">ছুটি ছাড়া অনুপস্থিত</td>');
    expect(html).not.toContain("কুরআন ক্লাস");
    expect(html).toContain(`${TODAY.slice(8)}/${TODAY.slice(5, 7)}/${TODAY.slice(0, 4)}`.replace(/[0-9]/g, (d) => "০১২৩৪৫৬৭৮৯"[Number(d)]!));
    expect(html).toContain("শপথের তারিখ");

    const a = (await generateReport(ctx, "SATHI", "multi", "html", { months, person: pid(m.a.id) })).body as string;
    expect(a).toContain('data-testid="person-rate">১০০%<'); // present (late) and present → 100%
    expect(a).toContain("উপস্থিত (লেট)");

    const one = (await generateReport(ctx, "SATHI", "monthly", "html", { year: String(Y), month: String(M), person: pid(m.a.id) })).body as string;
    expect(one).not.toContain("মাসভিত্তিক হিসাব"); // one month: no month-wise table

    const pdf = await generateReport(ctx, "SATHI", "multi", "pdf", { months, person: pid(m.c.id) });
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.fileName).toMatch(/^sathi-person-report-[0-9a-f]{8}-/);
  }, 60_000);

  it("only a person in the caller's report: others' or unknown ids are not found", async () => {
    const mine = await setup();
    const other = await setup("other-branch");
    const months = `${ym(Y, M)}`;
    const theirs = (await buildMatrix(other.ctx, "SATHI", { periods: [makePeriod(Y, M)] })).rows[0]!.personId;
    for (const person of [theirs, "00000000-0000-0000-0000-000000000000", "abc"]) {
      expect((await err(generateReport(mine.ctx, "SATHI", "multi", "html", { months, person }))).code).toBe("NOT_FOUND");
    }
    const ok = (await buildMatrix(mine.ctx, "SATHI", { periods: [makePeriod(Y, M)] })).rows[0]!.personId;
    expect((await err(generateReport(mine.ctx, "SATHI", "multi", "xlsx", { months, person: ok }))).code).toBe("VALIDATION");
  });
});
