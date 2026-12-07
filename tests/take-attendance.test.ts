import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { db } from "@/server/db";
import type { AppError } from "@/server/errors";
import { addUnits } from "@/server/services/org";
import { createMember } from "@/server/services/members";
import { createProgramme } from "@/server/services/programmes";
import { getTakeSheet, takeAttendance } from "@/server/services/take-attendance";
import { generateReport } from "@/server/reports/generate";
import { addDaysISO, monthStartISO, todayISO } from "@/lib/dates";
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

  it("refuses future dates, locked past months, long comments and other ledgers' programmes", async () => {
    const { a, ids, p } = await setup();
    const change = [{ memberId: ids.j, status: "PRESENT", expectedVersion: null }];
    expect((await err(takeAttendance(a.ctx, "SATHI", { programmeId: p.id, heldOn: addDaysISO(TODAY, 1), changes: change }))).code).toBe("CONFLICT");
    expect((await err(takeAttendance(a.ctx, "SATHI", { programmeId: p.id, heldOn: PREV, changes: change }))).code).toBe("FORBIDDEN");
    expect((await getTakeSheet(a.ctx, "SATHI", { programmeId: p.id, date: PREV })).readOnly).toBe("LOCKED");
    expect((await err(takeAttendance(a.ctx, "SATHI", { programmeId: p.id, heldOn: TODAY, changes: [{ ...change[0], note: "ক".repeat(201) }] }))).code).toBe("VALIDATION");
    const kp = await createProgramme(a.ctx, "KORMI", { name: "কর্মী বৈঠক" });
    expect((await err(getTakeSheet(a.ctx, "SATHI", { programmeId: kp.id, date: TODAY }))).code).toBe("NOT_FOUND");
    expect((await err(takeAttendance(a.ctx, "SATHI", { programmeId: kp.id, heldOn: TODAY, changes: change }))).code).toBe("NOT_FOUND");
    expect(await db.programmeSession.count({ where: { accountId: a.accountId } })).toBe(0);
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
});
