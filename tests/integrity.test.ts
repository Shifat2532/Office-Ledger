import { afterAll, describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { db } from "@/server/db";
import { runIntegrityChecks } from "../scripts/check-integrity.mjs";
import {
  bulkTransfer,
  changeLedger,
  createMember,
  deactivateMember,
  reactivateMember,
  transferMember,
  updateMember,
} from "@/server/services/members";
import { archiveProgramme, createProgramme, updateProgramme } from "@/server/services/programmes";
import { createSession, deleteSession, updateSession } from "@/server/services/sessions";
import { saveAttendance } from "@/server/services/attendance";
import { addNote, updateNote } from "@/server/services/notes";
import { generateReport } from "@/server/reports/generate";
import { closePdfBrowser } from "@/server/reports/pdf";
import { buildExport, confirmImport, createImportPreview } from "@/server/services/excel";
import { archiveUnit, renameUnit } from "@/server/services/org";
import { addDaysISO, monthStartISO, todayISO } from "@/lib/dates";
import { insertAttendance, insertSession, makeAccount, unitByName } from "./helpers";

afterAll(async () => {
  await closePdfBrowser();
});

const TODAY = todayISO();
const THIS_MONTH = monthStartISO(TODAY);
const LAST_MONTH = monthStartISO(addDaysISO(THIS_MONTH, -1));
const TWO_AGO = monthStartISO(addDaysISO(LAST_MONTH, -1));
const ym = (d: string) => d.slice(0, 7);

/** Builds a realistic account: history in two locked months + activity this month. */
async function realistic() {
  const a = await makeAccount();
  const u = {
    north: (await unitByName(a.accountId, "উত্তর থানা")).id,
    w1: (await unitByName(a.accountId, "ওয়ার্ড ১")).id,
    w2: (await unitByName(a.accountId, "ওয়ার্ড ২")).id,
    w3: (await unitByName(a.accountId, "ওয়ার্ড ৩")).id,
  };
  const ms = [];
  for (const [i, unit] of [u.w1, u.w1, u.w2, u.w3, u.w3].entries()) {
    ms.push(await createMember(a.ctx, "SATHI", { orgUnitId: unit, name: `সাথী ${i + 1}`, joiningDate: TWO_AGO }));
  }
  const kormi = await createMember(a.ctx, "KORMI", { orgUnitId: u.w2, name: "কর্মী ১", joiningDate: TWO_AGO });
  // Locked history (as it would exist from earlier months), marked through the trigger-audited path.
  const p1 = await insertSession(a.accountId, a.rootUnitId, addDaysISO(TWO_AGO, 3));
  const p2 = await insertSession(a.accountId, u.north, addDaysISO(LAST_MONTH, 5));
  const unitOf = [u.w1, u.w1, u.w2, u.w3, u.w3];
  for (const [i, m] of ms.entries()) await insertAttendance(p1.id, m.id, unitOf[i]!, (["PRESENT", "LATE", "LEAVE", "ABSENT", "PRESENT"] as const)[i]);
  await insertAttendance(p2.id, ms[0]!.id, u.w1, "LATE");
  await insertAttendance(p2.id, ms[2]!.id, u.w2, "PRESENT");
  return { ...a, u, ms, kormi, p1, p2 };
}

describe("integrity checker (scripts/check-integrity.mjs)", () => {
  it("finds no violations after a full realistic workflow, and history fingerprints never change", async () => {
    const r = await realistic();
    const { ctx, u, ms } = r;
    const before = await runIntegrityChecks(db);
    expect(before.ok).toBe(true);
    expect(Object.keys(before.lockedMonths).sort()).toEqual([`${r.accountId}:${ym(TWO_AGO)}`, `${r.accountId}:${ym(LAST_MONTH)}`].sort());

    // ---- everything a user may do now (current month) ----
    const prog = await createProgramme(ctx, "SATHI", { name: "সাথী বৈঠক" });
    const s = await createSession(ctx, "SATHI", { programmeId: prog.id, heldOn: TODAY });
    const extra = await createSession(ctx, "SATHI", { programmeId: prog.id, heldOn: TODAY, orgUnitId: u.north });
    await updateSession(ctx, extra.id, { title: "শিরোনাম" });
    await deleteSession(ctx, extra.id);
    let v: string | null = null;
    for (const st of ["PRESENT", "LATE", null, "ABSENT"] as const) {
      v = (await saveAttendance(ctx, s.id, { changes: [{ memberId: ms[1]!.id, status: st, expectedVersion: v }] })).applied[0]!.version;
    }
    await saveAttendance(ctx, s.id, { changes: [{ memberId: ms[0]!.id, status: "PRESENT", expectedVersion: null }] });
    await updateMember(ctx, ms[3]!.id, { name: "সাথী ৪ (সংশোধিত)", department: "ইসিই" });
    await transferMember(ctx, ms[4]!.id, { orgUnitId: u.w2, effectiveDate: TODAY });
    const mNew = await createMember(ctx, "SATHI", { orgUnitId: u.w2, name: "নতুন", joiningDate: THIS_MONTH });
    await bulkTransfer(ctx, { memberIds: [mNew.id], orgUnitId: u.w1, effectiveDate: TODAY });
    await deactivateMember(ctx, ms[2]!.id, { effectiveDate: TODAY, reason: "অন্যত্র" });
    const back = await reactivateMember(ctx, ms[2]!.id, { orgUnitId: u.w3, joiningDate: addDaysISO(TODAY, 0) }).catch(() => null);
    void back;
    await changeLedger(ctx, r.kormi.id, { toLedger: "SATHI", effectiveDate: TODAY });
    await updateProgramme(ctx, prog.id, { name: "সাথী সভা" });
    const n = await addNote(ctx, "SATHI", { year: Number(LAST_MONTH.slice(0, 4)), month: Number(LAST_MONTH.slice(5, 7)), kind: "SIDDHANTO", content: "পুরোনো মাসের সিদ্ধান্ত" });
    await updateNote(ctx, n.id, { content: "সংশোধিত সিদ্ধান্ত" });
    await renameUnit(ctx, u.north, { name: "উত্তর থানা (নতুন নাম)" });
    const old = await createProgramme(ctx, "SATHI", { name: "পুরোনো" });
    await archiveProgramme(ctx, old.id);
    // Excel round-trip import (updates only)
    const exp = await buildExport(ctx, "SATHI", {});
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(exp as unknown as ExcelJS.Buffer);
    wb.getWorksheet("জনশক্তি")!.getRow(2).getCell(6).value = "সিরিজ-২০";
    const pv = await createImportPreview(ctx, "SATHI", Buffer.from(await wb.xlsx.writeBuffer()), "x.xlsx");
    await confirmImport(ctx, pv.batchId, { skipErrorRows: true });
    // every report format for the locked months and the current month
    const months = `${ym(TWO_AGO)},${ym(LAST_MONTH)},${ym(TODAY)}`;
    for (const format of ["json", "html", "xlsx", "pdf"] as const) {
      await generateReport(ctx, "SATHI", "multi", format, { months, group: "WARD" });
      await generateReport(ctx, "SATHI", "monthly", format, { year: LAST_MONTH.slice(0, 4), month: String(Number(LAST_MONTH.slice(5, 7))) });
    }
    // archiving a unit keeps everything intact
    await archiveUnit(ctx, (await unitByName(r.accountId, "ওয়ার্ড ৩")).id).catch(() => null);

    const after = await runIntegrityChecks(db);
    expect(after.checks.filter((c) => c.violations > 0)).toEqual([]);
    expect(after.lockedMonths).toEqual(before.lockedMonths); // locked history byte-for-byte identical
    expect(after.counts.attendance_events!).toBeGreaterThan(before.counts.attendance_events!);
  }, 120_000);

  it("is read-only: running it changes nothing", async () => {
    await realistic();
    const snap = async () =>
      JSON.stringify(
        await Promise.all([db.attendance.findMany({ orderBy: { id: "asc" } }), db.attendanceEvent.count(), db.member.findMany({ orderBy: { id: "asc" } }), db.auditLog.count()]),
        (_k, v) => (typeof v === "bigint" ? v.toString() : v),
      );
    const s1 = await snap();
    await runIntegrityChecks(db);
    expect(await snap()).toBe(s1);
  });

  it("detects corruption that bypasses the application (closure, assignments, attendance)", async () => {
    const r = await realistic();
    // (a) a missing closure row
    await db.orgUnitClosure.delete({ where: { ancestorId_descendantId: { ancestorId: r.rootUnitId, descendantId: r.u.w1 } } });
    // (b) a membership closed without closing its assignment
    await db.member.update({ where: { id: r.ms[3]!.id }, data: { status: "INACTIVE", leftDate: new Date(TODAY) } });
    // (c) a joining date moved after recorded (locked) attendance
    await db.member.update({ where: { id: r.ms[4]!.id }, data: { joiningDate: new Date(LAST_MONTH) } });
    await db.memberAssignment.updateMany({ where: { memberId: r.ms[4]!.id }, data: { effectiveFrom: new Date(LAST_MONTH) } });
    const res = await runIntegrityChecks(db);
    const bad = Object.fromEntries(res.checks.filter((c) => c.violations).map((c) => [c.id, c.violations]));
    expect(res.ok).toBe(false);
    expect(bad["closure.complete"]).toBeGreaterThan(0);
    expect(bad["assignments.timeline"]).toBeGreaterThan(0);
    expect(bad["attendance.consistency"]).toBeGreaterThan(0);
  });
});

describe("database constraint & trigger inventory (guards against an incomplete migration)", () => {
  it("all integrity constraints, triggers and partial unique indexes are installed", async () => {
    const q = <T,>(sql: TemplateStringsArray) => db.$queryRaw<T[]>(sql);
    const constraints = (await q<{ conname: string }>`SELECT conname FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND contype IN ('c','x','f','u')`).map((r) => r.conname);
    const triggers = (await q<{ tgname: string }>`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal`).map((r) => r.tgname);
    const indexes = (await q<{ indexname: string }>`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`).map((r) => r.indexname);
    for (const c of [
      "member_assignments_no_overlap",
      "members_no_overlap_per_person",
      "members_status_left_date",
      "members_left_after_join",
      "members_person_same_account",
      "member_assignments_valid_range",
      "notes_exactly_one_parent",
      "programmes_archived_consistent",
      "attendance_events_change",
      "history_corrections_four_eyes",
      "history_corrections_approval",
      "org_units_name_not_blank",
      "persons_name_not_blank",
    ]) expect(constraints, c).toContain(c);
    for (const t of [
      "org_units_validate",
      "org_units_closure_ins",
      "member_assignments_validate",
      "attendance_validate",
      "attendance_record_event",
      "attendance_events_append_only",
      "programme_sessions_validate",
      "programmes_immutable",
      "org_units_ledger_validate",
      "member_assignments_ledger_validate",
    ]) expect(triggers, t).toContain(t);
    for (const i of [
      "org_units_one_root_per_account",
      "org_units_unique_active_sibling_name_per_ledger",
      "programmes_unique_name",
      "members_one_active_per_person",
      "attendance_sessionId_memberId_key",
      "programme_sessions_programmeId_orgUnitId_heldOn_key",
    ]) expect(indexes, i).toContain(i);
  });

  it("constraints actually reject bad writes made directly against the database", async () => {
    const r = await realistic();
    const m = r.ms[0]!;
    const attempts: [string, () => Promise<unknown>][] = [
      ["two active memberships", () => db.member.create({ data: { accountId: r.accountId, personId: m.personId, ledgerType: "KORMI", joiningDate: new Date(TODAY) } })],
      ["leftDate on active", () => db.member.update({ where: { id: m.id }, data: { leftDate: new Date(TODAY) } })],
      ["overlapping assignment", () => db.memberAssignment.create({ data: { memberId: m.id, orgUnitId: r.u.w2, effectiveFrom: new Date(TODAY) } })],
      ["duplicate attendance", () => db.attendance.create({ data: { sessionId: r.p1.id, memberId: m.id, status: "PRESENT", orgUnitIdSnapshot: r.u.w1 } })],
      ["attendance with wrong unit snapshot", () => db.attendance.update({ where: { sessionId_memberId: { sessionId: r.p2.id, memberId: m.id } }, data: { orgUnitIdSnapshot: r.u.w3 } })],
      ["archived without timestamp", async () => {
        const p = await db.programme.findFirstOrThrow({ where: { accountId: r.accountId } });
        return db.programme.update({ where: { id: p.id }, data: { status: "ARCHIVED" } });
      }],
      ["rewrite attendance history", async () => {
        const e = await db.attendanceEvent.findFirstOrThrow();
        return db.attendanceEvent.update({ where: { id: e.id }, data: { toStatus: "ABSENT" } });
      }],
      ["delete attendance history", async () => {
        const e = await db.attendanceEvent.findFirstOrThrow();
        return db.attendanceEvent.delete({ where: { id: e.id } });
      }],
      ["move an org unit", () => db.orgUnit.update({ where: { id: r.u.w3 }, data: { parentId: r.u.north } })],
      ["second root unit", () => db.orgUnit.create({ data: { accountId: r.accountId, level: "SHAKHA", name: "দ্বিতীয় মূল" } })],
    ];
    const accepted: string[] = [];
    for (const [label, fn] of attempts) {
      try {
        await fn();
        accepted.push(label);
      } catch {
        /* rejected as expected */
      }
    }
    expect(accepted).toEqual([]);
    expect((await runIntegrityChecks(db)).ok).toBe(true);
  });
});
