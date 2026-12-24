import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { db } from "@/server/db";
import type { AppError } from "@/server/errors";
import { addUnits } from "@/server/services/org";
import { createMember } from "@/server/services/members";
import { createProgramme } from "@/server/services/programmes";
import { getTakeSheet, takeAttendance } from "@/server/services/take-attendance";
import { generateReport } from "@/server/reports/generate";
import { addDaysISO, endOfNextMonthISO, monthStartISO, todayISO } from "@/lib/dates";
import { commentText } from "@/lib/report-comments";
import { makeAccount } from "./helpers";

const TODAY = todayISO();
const FIRST = monthStartISO(TODAY);
const PREV = addDaysISO(FIRST, -1);

async function err(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e as AppError;
  }
  throw new Error("expected an error");
}

async function setup() {
  const a = await makeAccount({ children: [] });
  const [u1, u2] = await addUnits(a.ctx, { parentId: a.rootUnitId, names: ["ইউনিট ১", "ইউনিট ২"], ledgerType: "SATHI" });
  const ids = {
    k: (await createMember(a.ctx, "SATHI", { orgUnitId: u2!.id, name: "কামাল" })).id,
    j: (await createMember(a.ctx, "SATHI", { orgUnitId: u1!.id, name: "জামাল" })).id,
    r: (await createMember(a.ctx, "SATHI", { orgUnitId: u1!.id, name: "রহিম" })).id,
  };
  const p = await createProgramme(a.ctx, "SATHI", { name: "সাপ্তাহিক বৈঠক" });
  return { a, u1: u1!, u2: u2!, ids, p };
}

describe("উপস্থিতি নিন (pick programme + date, mark, save)", () => {
  it("shows the roster by unit without creating anything; the first save creates the session", async () => {
    const { a, u1, u2, ids, p } = await setup();
    const s0 = await getTakeSheet(a.ctx, "SATHI", { programmeId: p.id, date: TODAY });
    expect(s0.sessionId).toBeNull();
    expect(s0.rows.map((r) => [r.name, r.unitId])).toEqual([["জামাল", u1.id], ["রহিম", u1.id], ["কামাল", u2.id]]);
    expect(await db.programmeSession.count({ where: { accountId: a.accountId } })).toBe(0);

    const r = await takeAttendance(a.ctx, "SATHI", {
      programmeId: p.id,
      heldOn: TODAY,
      changes: [
        { memberId: ids.j, status: "LATE", note: "  ১০ মিনিট দেরি  ", expectedVersion: null },
        { memberId: ids.r, status: "LEAVE", note: "অসুস্থ", expectedVersion: null },
        { memberId: ids.k, status: "ABSENT", expectedVersion: null },
      ],
    });
    expect(r.created).toBe(true);
    expect(r.conflicts).toEqual([]);
    const s1 = await getTakeSheet(a.ctx, "SATHI", { programmeId: p.id, date: TODAY });
    expect(s1.sessionId).toBe(r.sessionId);
    expect(s1.rows.map((x) => [x.name, x.status, x.note])).toEqual([
      ["জামাল", "LATE", "১০ মিনিট দেরি"],
      ["রহিম", "LEAVE", "অসুস্থ"],
      ["কামাল", "ABSENT", null],
    ]);
    expect(await db.attendanceEvent.count({ where: { sessionId: r.sessionId } })).toBe(3);
    // LATE counts as present in reports, as before.
    const rep = (await generateReport(a.ctx, "SATHI", "monthly", "json", { year: TODAY.slice(0, 4), month: String(Number(TODAY.slice(5, 7))) })).body as { summary: { present: number; late: number } };
    expect(rep.summary).toMatchObject({ present: 1, late: 1 });
  });

  it("picking the same programme + date again edits the same session; stale edits are conflicts", async () => {
    const { a, ids, p } = await setup();
    const first = await takeAttendance(a.ctx, "SATHI", { programmeId: p.id, heldOn: TODAY, changes: [{ memberId: ids.j, status: "PRESENT", expectedVersion: null }] });
    const sheet = await getTakeSheet(a.ctx, "SATHI", { programmeId: p.id, date: TODAY });
    const j = sheet.rows.find((x) => x.memberId === ids.j)!;
    // Note only: stored, version moves on, no new history event (status unchanged).
    const second = await takeAttendance(a.ctx, "SATHI", { programmeId: p.id, heldOn: TODAY, changes: [{ memberId: ids.j, status: "PRESENT", note: "মন্তব্য", expectedVersion: j.version }] });
    expect(second.sessionId).toBe(first.sessionId);
    expect(second.created).toBe(false);
    expect(await db.programmeSession.count({ where: { accountId: a.accountId } })).toBe(1);
    expect(await db.attendanceEvent.count({ where: { sessionId: first.sessionId } })).toBe(1);
    // A save based on the old version is refused for that person, not overwritten.
    const stale = await takeAttendance(a.ctx, "SATHI", { programmeId: p.id, heldOn: TODAY, changes: [{ memberId: ids.j, status: "ABSENT", expectedVersion: j.version }] });
    expect(stale.conflicts).toHaveLength(1);
    expect((await db.attendance.findFirstOrThrow({ where: { sessionId: first.sessionId, memberId: ids.j } })).status).toBe("PRESENT");
    // Clearing a mark removes the row (and its comment).
    const now = (await getTakeSheet(a.ctx, "SATHI", { programmeId: p.id, date: TODAY })).rows.find((x) => x.memberId === ids.j)!;
    await takeAttendance(a.ctx, "SATHI", { programmeId: p.id, heldOn: TODAY, changes: [{ memberId: ids.j, status: null, expectedVersion: now.version }] });
    expect(await db.attendance.count({ where: { sessionId: first.sessionId } })).toBe(0);
  });

  it("open up to the end of next month (refused after), earlier months open; refuses long comments and other ledgers' programmes", async () => {
    const { a, ids, p } = await setup();
    const change = [{ memberId: ids.j, status: "PRESENT", expectedVersion: null }];
    const LATEST = endOfNextMonthISO(TODAY);
    expect((await err(takeAttendance(a.ctx, "SATHI", { programmeId: p.id, heldOn: addDaysISO(LATEST, 1), changes: change }))).code).toBe("CONFLICT");
    expect((await getTakeSheet(a.ctx, "SATHI", { programmeId: p.id, date: addDaysISO(LATEST, 1) })).readOnly).toBe("FUTURE");
    expect((await getTakeSheet(a.ctx, "SATHI", { programmeId: p.id, date: LATEST })).readOnly).toBe(null);
    expect((await getTakeSheet(a.ctx, "SATHI", { programmeId: p.id, date: PREV })).readOnly).toBe(null);
    expect((await err(takeAttendance(a.ctx, "SATHI", { programmeId: p.id, heldOn: TODAY, changes: [{ ...change[0], note: "ক".repeat(201) }] }))).code).toBe("VALIDATION");
    const kp = await createProgramme(a.ctx, "KORMI", { name: "কর্মী বৈঠক" });
    expect((await err(getTakeSheet(a.ctx, "SATHI", { programmeId: kp.id, date: TODAY }))).code).toBe("NOT_FOUND");
    expect((await err(takeAttendance(a.ctx, "SATHI", { programmeId: kp.id, heldOn: TODAY, changes: change }))).code).toBe("NOT_FOUND");
    expect(await db.programmeSession.count({ where: { accountId: a.accountId } })).toBe(0);
    // Ahead of time (a January programme held in late December): saved, counted in that month's report.
    const r = await takeAttendance(a.ctx, "SATHI", { programmeId: p.id, heldOn: LATEST, changes: change });
    expect(r.created).toBe(true);
    const rep = (await generateReport(a.ctx, "SATHI", "monthly", "json", { year: LATEST.slice(0, 4), month: String(Number(LATEST.slice(5, 7))) })).body as {
      sessions: { future: boolean }[];
      summary: { present: number };
    };
    expect(rep.sessions[0]!.future).toBe(false);
    expect(rep.summary.present).toBe(1);
  });

  it("the database refuses a comment longer than 200 characters", async () => {
    const { a, ids, p } = await setup();
    const r = await takeAttendance(a.ctx, "SATHI", { programmeId: p.id, heldOn: TODAY, changes: [{ memberId: ids.j, status: "PRESENT", expectedVersion: null }] });
    await expect(db.attendance.updateMany({ where: { sessionId: r.sessionId }, data: { note: "ক".repeat(201) } })).rejects.toThrow();
    void a;
  });

  it("comments appear in the report (screen, preview / PDF / print HTML, Excel), escaped", async () => {
    const { a, ids, p } = await setup();
    const evil = "<b>অসুস্থ</b>";
    await takeAttendance(a.ctx, "SATHI", {
      programmeId: p.id,
      heldOn: TODAY,
      changes: [
        { memberId: ids.j, status: "LEAVE", note: evil, expectedVersion: null },
        { memberId: ids.r, status: "PRESENT", expectedVersion: null },
      ],
    });
    const q = { year: TODAY.slice(0, 4), month: String(Number(TODAY.slice(5, 7))) };
    const json = (await generateReport(a.ctx, "SATHI", "monthly", "json", q)).body as {
      sessions: { programmeName: string; heldOn: string }[];
      rows: { name: string; comments: { i: number; note: string }[] }[];
    };
    const byName = new Map(json.rows.map((r) => [r.name, r]));
    expect(byName.get("জামাল")!.comments).toEqual([{ i: 0, note: evil }]);
    expect(byName.get("রহিম")!.comments).toEqual([]);
    const text = commentText(json.sessions, byName.get("জামাল")!.comments);
    expect(text).toMatch(/^[০-৯]{2}\/[০-৯]{2}: <b>অসুস্থ<\/b>$/);

    const html = (await generateReport(a.ctx, "SATHI", "monthly", "html", q)).body as string;
    expect(html).toContain(">মন্তব্য</th>");
    expect(html).toContain("&lt;b&gt;অসুস্থ&lt;/b&gt;");
    expect(html).not.toContain(evil);

    const x = await generateReport(a.ctx, "SATHI", "monthly", "xlsx", q);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.body as unknown as ExcelJS.Buffer);
    const ws = wb.getWorksheet("রিপোর্ট")!;
    const values: string[] = [];
    ws.eachRow((row) => row.eachCell((c) => values.push(String(c.value ?? ""))));
    expect(values).toContain("মন্তব্য");
    expect(values).toContain(text);
  });

  it("কর্মসূচি / পরামর্শ / সিদ্ধান্ত: saved with the programme (one item per line), reopened, audited, in Excel (not in the PDF)", async () => {
    const { a, ids, p } = await setup();
    // Notes may be saved alone (no marks): the session is created then.
    const r1 = await takeAttendance(a.ctx, "SATHI", {
      programmeId: p.id,
      heldOn: TODAY,
      notes: { KORMOSUCHI: "  সাপ্তাহিক কুরআন ক্লাস \n\n<i>দাওয়াতি কাজ</i>", SIDDHANTO: "পরের বৈঠক শুক্রবার" },
    });
    expect(r1.created).toBe(true);
    expect(r1.notesChanged).toBe(true);
    let sheet = await getTakeSheet(a.ctx, "SATHI", { programmeId: p.id, date: TODAY });
    expect(sheet.sessionId).toBe(r1.sessionId);
    expect(sheet.notes).toEqual({ KORMOSUCHI: ["সাপ্তাহিক কুরআন ক্লাস", "<i>দাওয়াতি কাজ</i>"], PORAMORSHO: [], SIDDHANTO: ["পরের বৈঠক শুক্রবার"] });

    // Same text again changes nothing; marks + a changed box in one save.
    const r2 = await takeAttendance(a.ctx, "SATHI", {
      programmeId: p.id,
      heldOn: TODAY,
      changes: [{ memberId: ids.j, status: "PRESENT", expectedVersion: null }],
      notes: { KORMOSUCHI: "সাপ্তাহিক কুরআন ক্লাস\n<i>দাওয়াতি কাজ</i>", PORAMORSHO: "সময়মতো আসুন" },
    });
    expect(r2.created).toBe(false);
    expect(r2.applied).toHaveLength(1);
    sheet = await getTakeSheet(a.ctx, "SATHI", { programmeId: p.id, date: TODAY });
    expect(sheet.notes.PORAMORSHO).toEqual(["সময়মতো আসুন"]);
    expect(sheet.notes.KORMOSUCHI).toHaveLength(2);
    // Emptying a box removes its lines.
    await takeAttendance(a.ctx, "SATHI", { programmeId: p.id, heldOn: TODAY, notes: { SIDDHANTO: "  " } });
    sheet = await getTakeSheet(a.ctx, "SATHI", { programmeId: p.id, date: TODAY });
    expect(sheet.notes.SIDDHANTO).toEqual([]);
    const logs = await db.auditLog.findMany({ where: { accountId: a.accountId, action: "session.notes" } });
    expect(logs.map((l) => (l.after as { kind: string }).kind).sort()).toEqual(["KORMOSUCHI", "PORAMORSHO", "SIDDHANTO", "SIDDHANTO"]);

    // Validation: too long a line, unknown box, nothing to save, too far ahead.
    expect((await err(takeAttendance(a.ctx, "SATHI", { programmeId: p.id, heldOn: TODAY, notes: { KORMOSUCHI: "ক".repeat(1001) } }))).code).toBe("VALIDATION");
    expect((await err(takeAttendance(a.ctx, "SATHI", { programmeId: p.id, heldOn: TODAY, notes: { OTHER: "x" } }))).code).toBe("VALIDATION");
    expect((await err(takeAttendance(a.ctx, "SATHI", { programmeId: p.id, heldOn: TODAY, notes: {} }))).code).toBe("VALIDATION");
    expect((await err(takeAttendance(a.ctx, "SATHI", { programmeId: p.id, heldOn: addDaysISO(endOfNextMonthISO(TODAY), 1), notes: { KORMOSUCHI: "x" } }))).code).toBe("CONFLICT");

    // Reports: JSON, preview / PDF HTML (escaped, with date + programme) and Excel.
    const q = { year: TODAY.slice(0, 4), month: String(Number(TODAY.slice(5, 7))) };
    const dm = (TODAY.slice(8) + "/" + TODAY.slice(5, 7)).replace(/\d/g, (d) => "০১২৩৪৫৬৭৮৯"[Number(d)]!);
    const json = (await generateReport(a.ctx, "SATHI", "monthly", "json", q)).body as { notes: { notes: Record<string, { content: string; source?: string }[]> }[] };
    expect(json.notes[0]!.notes.KORMOSUCHI!.map((n) => [n.source, n.content])).toEqual([
      [`${dm} সাপ্তাহিক বৈঠক`, "সাপ্তাহিক কুরআন ক্লাস"],
      [`${dm} সাপ্তাহিক বৈঠক`, "<i>দাওয়াতি কাজ</i>"],
    ]);
    const html = (await generateReport(a.ctx, "SATHI", "monthly", "html", q)).body as string;
    // Not printed in the PDF / print document (only the attendance table); kept in Excel below.
    expect(html).not.toContain("সাপ্তাহিক কুরআন ক্লাস");
    expect(html).not.toContain("দাওয়াতি");
    expect(html).not.toContain("সময়মতো আসুন");
    void dm;
    const x = await generateReport(a.ctx, "SATHI", "monthly", "xlsx", q);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.body as unknown as ExcelJS.Buffer);
    const ns = wb.getWorksheet("কর্মসূচি-পরামর্শ-সিদ্ধান্ত")!;
    expect(ns.getRow(1).values).toEqual([undefined, "মাস", "প্রোগ্রাম", "ধরন", "ক্রম", "বিবরণ"]);
    const rows = [2, 3, 4].map((i) => [ns.getRow(i).getCell(2).value, ns.getRow(i).getCell(3).value, ns.getRow(i).getCell(5).value]);
    expect(rows).toEqual([
      [`${dm} সাপ্তাহিক বৈঠক`, "কর্মসূচি", "সাপ্তাহিক কুরআন ক্লাস"],
      [`${dm} সাপ্তাহিক বৈঠক`, "কর্মসূচি", "<i>দাওয়াতি কাজ</i>"],
      [`${dm} সাপ্তাহিক বৈঠক`, "পরামর্শ", "সময়মতো আসুন"],
    ]);
  });

  it("report totals: 'মোট প্রোগ্রাম' then উপস্থিত as a plain count; no 'বাকি' column", async () => {
    const { a, ids, p } = await setup();
    const p2 = await createProgramme(a.ctx, "SATHI", { name: "সাধারণ সভা" });
    await takeAttendance(a.ctx, "SATHI", { programmeId: p.id, heldOn: TODAY, changes: [{ memberId: ids.j, status: "LATE", expectedVersion: null }] });
    await takeAttendance(a.ctx, "SATHI", { programmeId: p2.id, heldOn: TODAY, changes: [{ memberId: ids.j, status: "ABSENT", expectedVersion: null }] });
    const q = { year: TODAY.slice(0, 4), month: String(Number(TODAY.slice(5, 7))) };
    const html = (await generateReport(a.ctx, "SATHI", "monthly", "html", q)).body as string;
    expect(html).toContain(
      '<th rowspan="1" class="tot">মোট প্রোগ্রাম</th><th rowspan="1" class="tot">উপস্থিত</th><th rowspan="1" class="tot">লেট</th><th rowspan="1" class="tot">ছুটি</th><th rowspan="1" class="tot">অনুপস্থিত</th><th rowspan="1" class="tot">আনুগত্যের হার</th><th rowspan="1" class="cmt">মন্তব্য</th>',
    );
    expect(html).not.toContain(">বাকি<");
    // জামাল: 2 programmes, present 1 (late), absent 1 → ২ | ১ | ১ | ০ | ১, no "১/২".
    expect(html).toMatch(/জামাল<\/td>(<td[^>]*>[^<]*<\/td>){2}<td class="c">২<\/td><td class="c b">১<\/td><td class="c">১<\/td><td class="c">০<\/td><td class="c">১<\/td><td class="c b">৫০%<\/td>/);
    expect(html).not.toContain("১/২</td>");
    const x = await generateReport(a.ctx, "SATHI", "monthly", "xlsx", q);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.body as unknown as ExcelJS.Buffer);
    const ws = wb.getWorksheet("রিপোর্ট")!;
    const vals: string[][] = [];
    ws.eachRow((row) => vals.push((row.values as unknown[]).slice(1).map((v) => String(v ?? ""))));
    expect(vals.find((r) => r.includes("মোট প্রোগ্রাম"))!.slice(-7)).toEqual(["মোট প্রোগ্রাম", "উপস্থিত (লেটসহ)", "লেট", "ছুটি", "অনুপস্থিত", "আনুগত্যের হার", "মন্তব্য"]);
    expect(vals.find((r) => r.includes("জামাল"))!.slice(-7, -1)).toEqual(["2", "1", "1", "0", "1", "0.5"]); // 50%: one of two
    let rateFmt = "";
    ws.eachRow((row) => {
      if ((row.values as unknown[]).includes("জামাল")) rateFmt = row.getCell(row.cellCount - 1).numFmt;
    });
    expect(rateFmt).toBe("0%");
  });
});
