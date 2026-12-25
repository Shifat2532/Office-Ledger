import { describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { AppError } from "@/server/errors";
import { countStatuses, getCellHistory, getMonthly, getSheet, saveAttendance } from "@/server/services/attendance";
import { createProgramme } from "@/server/services/programmes";
import { createSession } from "@/server/services/sessions";
import { createMember, deactivateMember, transferMember } from "@/server/services/members";
import type { LedgerCtx } from "@/server/services/scope";
import { addDaysISO, endOfNextMonthISO, monthStartISO, todayISO } from "@/lib/dates";
import { insertSession, makeAccount, ownerDb, unitByName } from "./helpers";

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
const FIRST_IS_TODAY = THIS_MONTH === TODAY;

async function setup() {
  const a = await makeAccount();
  const u = {
    root: a.rootUnitId,
    north: (await unitByName(a.accountId, "উত্তর থানা")).id,
    south: (await unitByName(a.accountId, "দক্ষিণ থানা")).id,
    w1: (await unitByName(a.accountId, "ওয়ার্ড ১")).id,
    w3: (await unitByName(a.accountId, "ওয়ার্ড ৩")).id,
    upoK: (await unitByName(a.accountId, "উপশাখা ক")).id,
  };
  const add = (name: string, unit: string, joiningDate = OLD, ledger: "SATHI" | "KORMI" = "SATHI") =>
    createMember(a.ctx, ledger, { orgUnitId: unit, name, joiningDate });
  const m = {
    shakha: await add("শাখার সাথী", u.root),
    w1a: await add("আব্দুল্লাহ", u.w1),
    w1b: await add("হাসান", u.w1),
    upo: await add("উপশাখার সাথী", u.upoK),
    south: await add("দক্ষিণের সাথী", u.w3),
  };
  const prog = await createProgramme(a.ctx, "SATHI", { name: "সাথী বৈঠক" });
  const session = await createSession(a.ctx, "SATHI", { programmeId: prog.id, heldOn: TODAY });
  return { ...a, u, m, prog, session, add };
}

const change = (memberId: string, status: "PRESENT" | "LATE" | "LEAVE" | "ABSENT" | null, expectedVersion: string | null = null) => ({
  memberId,
  status,
  expectedVersion,
});

describe("counting rules", () => {
  it("late counts as present and separately; totals always add up", () => {
    const c = countStatuses(["PRESENT", "LATE", "LATE", "LEAVE", "ABSENT", null, null]);
    expect(c).toEqual({ total: 7, present: 3, late: 2, leave: 1, absent: 1, unmarked: 2 });
    expect(c.present + c.leave + c.absent + c.unmarked).toBe(c.total);
  });
});

describe("attendance sheet", () => {
  it("lists the session roster in organisation order, everyone unmarked at first", async () => {
    const { ctx, session, m } = await setup();
    const sheet = await getSheet(ctx, session.id);
    expect(sheet.rows.map((r) => r.memberId)).toEqual([m.shakha.id, m.w1a.id, m.w1b.id, m.upo.id, m.south.id]);
    expect(sheet.rows.every((r) => r.status === null && r.version === null)).toBe(true);
    expect(sheet.summary).toEqual({ total: 5, present: 0, late: 0, leave: 0, absent: 0, unmarked: 5 });
    expect(sheet.canMark).toBe(true);
    expect(sheet.session).toMatchObject({ programmeName: "সাথী বৈঠক", heldOn: TODAY, accountName: "রেডিয়্যান্ট একাডেমি" });
  });

  it("records one status per person, updates in place, can clear back to unmarked", async () => {
    const { ctx, session, m } = await setup();
    const r1 = await saveAttendance(ctx, session.id, {
      changes: [change(m.shakha.id, "PRESENT"), change(m.w1a.id, "LATE"), change(m.w1b.id, "LEAVE"), change(m.upo.id, "ABSENT")],
    });
    expect(r1.conflicts).toEqual([]);
    let sheet = await getSheet(ctx, session.id);
    expect(sheet.summary).toEqual({ total: 5, present: 2, late: 1, leave: 1, absent: 1, unmarked: 1 });

    const v = sheet.rows.find((r) => r.memberId === m.w1a.id)!.version;
    const r2 = await saveAttendance(ctx, session.id, { changes: [change(m.w1a.id, "PRESENT", v)] });
    expect(BigInt(r2.applied[0]!.version!)).toBeGreaterThan(BigInt(v!));
    expect(await db.attendance.count({ where: { sessionId: session.id, memberId: m.w1a.id } })).toBe(1);

    sheet = await getSheet(ctx, session.id);
    const vb = sheet.rows.find((r) => r.memberId === m.w1b.id)!.version;
    await saveAttendance(ctx, session.id, { changes: [change(m.w1b.id, null, vb)] });
    sheet = await getSheet(ctx, session.id);
    expect(sheet.summary).toEqual({ total: 5, present: 2, late: 0, leave: 0, absent: 1, unmarked: 2 });
    expect(await db.auditLog.count({ where: { action: "attendance.save" } })).toBe(3);
  });

  it("keeps an append-only, attributed history of every status change", async () => {
    const { ctx, session, m, userId } = await setup();
    let v: string | null = null;
    for (const st of ["PRESENT", "LATE", null, "ABSENT"] as const) {
      const r = await saveAttendance(ctx, session.id, { changes: [change(m.w1a.id, st, v)] });
      v = r.applied[0]!.version;
    }
    const hist = await getCellHistory(ctx, session.id, m.w1a.id);
    expect(hist.map((h) => [h.from, h.to])).toEqual([
      [null, "ABSENT"],
      ["LATE", null],
      ["PRESENT", "LATE"],
      [null, "PRESENT"],
    ]);
    expect(hist.every((h) => h.by === "radiant")).toBe(true);
    const ev = await db.attendanceEvent.findFirstOrThrow({ where: { memberId: m.w1a.id } });
    expect(ev.changedById).toBe(userId);
    // Layer 1 (trigger) protects history even against the database owner …
    await expect(ownerDb.attendanceEvent.update({ where: { id: ev.id }, data: { toStatus: "PRESENT" } })).rejects.toThrow(/append-only/);
    await expect(ownerDb.attendanceEvent.delete({ where: { id: ev.id } })).rejects.toThrow(/append-only/);
    // … and the application connection is refused as well (with TEST_AS_APP_ROLE=1 already by
    // layer 2, the ledger_app role, which has no UPDATE/DELETE on attendance_events).
    await expect(db.attendanceEvent.update({ where: { id: ev.id }, data: { toStatus: "PRESENT" } })).rejects.toThrow(/append-only|permission denied/);
    await expect(db.attendanceEvent.delete({ where: { id: ev.id } })).rejects.toThrow(/append-only|permission denied/);
    // even a direct SQL change is captured
    await db.attendance.updateMany({ where: { memberId: m.w1a.id }, data: { status: "LEAVE" } });
    expect(await db.attendanceEvent.count({ where: { memberId: m.w1a.id } })).toBe(5);
  });

  it("validates input", async () => {
    const { ctx, session, m } = await setup();
    expect((await err(saveAttendance(ctx, session.id, { changes: [change(m.w1a.id, "PRESENT"), change(m.w1a.id, "LATE")] }))).code).toBe("VALIDATION");
    expect((await err(saveAttendance(ctx, session.id, { changes: [{ memberId: m.w1a.id, status: "HERE", expectedVersion: null }] }))).code).toBe("VALIDATION");
    expect((await err(saveAttendance(ctx, session.id, { changes: [] }))).code).toBe("VALIDATION");
  });
});

describe("concurrent updates never lose data", () => {
  it("stale writes become conflicts carrying the current value", async () => {
    const { ctx, session, m } = await setup();
    // Admin A and B both load the sheet (cell unmarked, version null)
    const a = await saveAttendance(ctx, session.id, { changes: [change(m.w1a.id, "PRESENT", null)] });
    const b = await saveAttendance(ctx, session.id, { changes: [change(m.w1a.id, "ABSENT", null), change(m.w1b.id, "LATE", null)] });
    expect(b.applied.map((x) => x.memberId)).toEqual([m.w1b.id]); // independent cell saved
    expect(b.conflicts).toEqual([{ memberId: m.w1a.id, status: "PRESENT", note: null, version: a.applied[0]!.version }]);
    const sheet = await getSheet(ctx, session.id);
    expect(sheet.rows.find((r) => r.memberId === m.w1a.id)!.status).toBe("PRESENT");
    // B retries knowingly with the current version
    const retry = await saveAttendance(ctx, session.id, { changes: [change(m.w1a.id, "ABSENT", a.applied[0]!.version)] });
    expect(retry.conflicts).toEqual([]);
  });

  it("truly parallel saves: same cell → exactly one wins; different cells → both saved", async () => {
    const { ctx, session, m } = await setup();
    const results = await Promise.all([
      saveAttendance(ctx, session.id, { changes: [change(m.upo.id, "PRESENT")] }),
      saveAttendance(ctx, session.id, { changes: [change(m.upo.id, "ABSENT")] }),
      saveAttendance(ctx, session.id, { changes: [change(m.south.id, "LEAVE")] }),
      saveAttendance(ctx, session.id, { changes: [change(m.shakha.id, "LATE")] }),
    ]);
    const forUpo = results.slice(0, 2);
    expect(forUpo.filter((r) => r.applied.length === 1)).toHaveLength(1);
    expect(forUpo.filter((r) => r.conflicts.length === 1)).toHaveLength(1);
    const winner = forUpo.find((r) => r.applied.length)!.applied[0]!.status;
    expect(forUpo.find((r) => r.conflicts.length)!.conflicts[0]!.status).toBe(winner);
    const sheet = await getSheet(ctx, session.id);
    expect(sheet.summary).toMatchObject({ total: 5, leave: 1, late: 1, unmarked: 2 }); // w1a + w1b untouched
    expect(await db.attendanceEvent.count({ where: { memberId: m.upo.id } })).toBe(1);
  });

  it("is safe against clear-and-remark (ABA): versions are never reused", async () => {
    const { ctx, session, m } = await setup();
    const v1 = (await saveAttendance(ctx, session.id, { changes: [change(m.w1a.id, "PRESENT")] })).applied[0]!.version;
    await saveAttendance(ctx, session.id, { changes: [change(m.w1a.id, null, v1)] }); // admin B clears
    const v3 = (await saveAttendance(ctx, session.id, { changes: [change(m.w1a.id, "LATE", null)] })).applied[0]!.version; // admin C marks
    const stale = await saveAttendance(ctx, session.id, { changes: [change(m.w1a.id, "ABSENT", v1)] }); // admin A still holds v1
    expect(stale.conflicts).toEqual([{ memberId: m.w1a.id, status: "LATE", note: null, version: v3 }]);
  });
});

describe("roster follows joining date, deactivation and assignment history", () => {
  it("only members active on the session date, in the unit they belonged to then", async () => {
    const { ctx, prog, m, add, u } = await setup();
    if (FIRST_IS_TODAY) return; // needs two distinct dates in the current month
    const early = await createSession(ctx, "SATHI", { programmeId: prog.id, heldOn: THIS_MONTH, title: "প্রথম" });
    const newcomer = await add("নবাগত", u.w1, TODAY);
    await deactivateMember(ctx, m.south.id, { effectiveDate: TODAY }); // last day = yesterday
    await transferMember(ctx, m.w1b.id, { orgUnitId: u.w3, effectiveDate: TODAY });
    const earlySheet = await getSheet(ctx, early.id);
    expect(earlySheet.rows.map((r) => r.memberId)).not.toContain(newcomer.id);
    expect(earlySheet.rows.map((r) => r.memberId)).toContain(m.south.id);
    expect(earlySheet.rows.find((r) => r.memberId === m.w1b.id)!.unitId).toBe(u.w1);
    const todaySheet = await getSheet(ctx, (await createSession(ctx, "SATHI", { programmeId: prog.id, heldOn: TODAY, orgUnitId: u.north })).id);
    expect(todaySheet.rows.map((r) => r.memberId).sort()).toEqual([m.w1a.id, m.upo.id, newcomer.id].sort());
    // marking someone not on the roster is refused
    expect((await err(saveAttendance(ctx, early.id, { changes: [change(newcomer.id, "PRESENT")] }))).code).toBe("NOT_FOUND");
  });
});

describe("history lock and future sessions", () => {
  it("earlier months stay open; attendance can be taken ahead up to the end of next month, not later", async () => {
    const { ctx, accountId, m, u, prog } = await setup();
    const past = await insertSession(accountId, u.root, addDaysISO(LAST_MONTH, 2));
    const sheet = await getSheet(ctx, past.id);
    expect(sheet).toMatchObject({ canMark: true, readOnlyReason: null });
    expect((await saveAttendance(ctx, past.id, { changes: [change(m.w1a.id, "PRESENT")] })).applied).toHaveLength(1);
    const nextMonthEnd = endOfNextMonthISO(TODAY);
    const ahead = await createSession(ctx, "SATHI", { programmeId: prog.id, heldOn: nextMonthEnd });
    expect((await getSheet(ctx, ahead.id)).readOnlyReason).toBe(null);
    expect((await saveAttendance(ctx, ahead.id, { changes: [change(m.w1a.id, "PRESENT")] })).applied).toHaveLength(1);
    const tooFar = await createSession(ctx, "SATHI", { programmeId: prog.id, heldOn: addDaysISO(nextMonthEnd, 1) });
    expect((await getSheet(ctx, tooFar.id)).readOnlyReason).toBe("FUTURE");
    expect((await err(saveAttendance(ctx, tooFar.id, { changes: [change(m.w1a.id, "PRESENT")] }))).code).toBe("CONFLICT");
  });
});

describe("scope-based permissions", () => {
  it("a thana admin sees and marks only their part of a shakha session", async () => {
    const { ctx, session, m, u } = await setup();
    const thana: LedgerCtx = { ...ctx, scopeOrgUnitId: u.north, scopeLevel: "THANA" };
    const sheet = await getSheet(thana, session.id);
    expect(sheet.rows.map((r) => r.memberId)).toEqual([m.w1a.id, m.w1b.id, m.upo.id]);
    expect(sheet.session.ownSession).toBe(false);
    await saveAttendance(thana, session.id, { changes: [change(m.w1a.id, "PRESENT")] });
    expect((await err(saveAttendance(thana, session.id, { changes: [change(m.south.id, "PRESENT")] }))).code).toBe("NOT_FOUND");
    expect((await err(saveAttendance(thana, session.id, { changes: [change(m.shakha.id, "PRESENT")] }))).code).toBe("NOT_FOUND");
    // shakha sees the thana's marks
    expect((await getSheet(ctx, session.id)).rows.find((r) => r.memberId === m.w1a.id)!.status).toBe("PRESENT");
    // a thana's own session is invisible to the sibling thana
    const own = await createSession(thana, "SATHI", { programmeId: (await db.programme.findFirstOrThrow()).id, heldOn: TODAY });
    const south: LedgerCtx = { ...ctx, scopeOrgUnitId: u.south, scopeLevel: "THANA" };
    expect((await err(getSheet(south, own.id))).code).toBe("NOT_FOUND");
  });

  it("other accounts cannot read or write", async () => {
    const { session, m } = await setup();
    const b = await makeAccount({ username: "other" });
    expect((await err(getSheet(b.ctx, session.id))).code).toBe("NOT_FOUND");
    expect((await err(saveAttendance(b.ctx, session.id, { changes: [change(m.w1a.id, "PRESENT")] }))).code).toBe("NOT_FOUND");
    expect((await err(getCellHistory(b.ctx, session.id, m.w1a.id))).code).toBe("NOT_FOUND");
    expect((await getMonthly(b.ctx, "SATHI", { year: Y, month: M })).sessions).toHaveLength(0);
  });
});

describe("database integrity (defence in depth)", () => {
  it("rejects cross-ledger, inactive-date, wrong-unit and duplicate attendance rows", async () => {
    const { session, m, u, add } = await setup();
    const kormi = await add("কর্মী ভাই", u.w1, OLD, "KORMI");
    const base = { sessionId: session.id, status: "PRESENT" as const };
    await expect(db.attendance.create({ data: { ...base, memberId: kormi.id, orgUnitIdSnapshot: u.w1 } })).rejects.toThrow(/ledger mismatch/);
    await expect(db.attendance.create({ data: { ...base, memberId: m.w1a.id, orgUnitIdSnapshot: u.w3 } })).rejects.toThrow(/snapshot/);
    await db.attendance.create({ data: { ...base, memberId: m.w1a.id, orgUnitIdSnapshot: u.w1 } });
    await expect(db.attendance.create({ data: { ...base, memberId: m.w1a.id, orgUnitIdSnapshot: u.w1 } })).rejects.toThrow();
    const late = await add("পরে যোগদান", u.w1, TODAY);
    const pastSession = await insertSession((await db.programmeSession.findUniqueOrThrow({ where: { id: session.id } })).accountId, u.root, OLD);
    await expect(db.attendance.create({ data: { sessionId: pastSession.id, memberId: late.id, status: "PRESENT", orgUnitIdSnapshot: u.w1 } })).rejects.toThrow(/not active/);
  });
});

describe("bulk & scale", () => {
  it("marks 400 people in one request quickly and consistently", async () => {
    const { ctx, accountId, u, session } = await setup();
    const acc = await db.account.findUniqueOrThrow({ where: { id: accountId } });
    const persons = Array.from({ length: 400 }, (_, i) => ({
      id: crypto.randomUUID(),
      accountId,
      seq: acc.personSeq + i + 1,
      code: `B-${i}`,
      name: `বাল্ক ${i}`,
      nameNormalized: `বাল্ক ${i}`,
    }));
    await db.person.createMany({ data: persons });
    const members = persons.map((p) => ({ id: crypto.randomUUID(), accountId, personId: p.id, ledgerType: "SATHI" as const, joiningDate: new Date(OLD) }));
    await db.member.createMany({ data: members });
    await db.memberAssignment.createMany({ data: members.map((mm, i) => ({ memberId: mm.id, orgUnitId: i % 2 ? u.w1 : u.w3, effectiveFrom: new Date(OLD) })) });
    const s = session; // root-level session covering everyone
    let t = Date.now();
    const sheet = await getSheet(ctx, s.id);
    const loadMs = Date.now() - t;
    expect(sheet.rows).toHaveLength(405);
    t = Date.now();
    const r = await saveAttendance(ctx, s.id, { changes: sheet.rows.map((row, i) => change(row.memberId, (["PRESENT", "LATE", "LEAVE", "ABSENT"] as const)[i % 4]!, null)) });
    const saveMs = Date.now() - t;
    expect(r.applied).toHaveLength(405);
    const after = await getSheet(ctx, s.id);
    expect(after.summary.unmarked).toBe(0);
    expect(after.summary.present + after.summary.leave + after.summary.absent).toBe(405);
    expect(await db.attendanceEvent.count({ where: { sessionId: s.id } })).toBe(405);
    console.log(`405-row sheet load ${loadMs}ms, bulk save ${saveMs}ms`);
    expect(loadMs).toBeLessThan(3000);
    expect(saveMs).toBeLessThan(15000);
  });
});

describe("monthly matrix", () => {
  it("rows = people, columns = sessions; joining-date cells are N/A; totals reconcile", async () => {
    const { ctx, session, m, prog, add, u, accountId } = await setup();
    const quran = await createProgramme(ctx, "SATHI", { name: "কুরআন ক্লাস" });
    const extra = FIRST_IS_TODAY ? null : await createSession(ctx, "SATHI", { programmeId: prog.id, heldOn: THIS_MONTH, title: "প্রথম বৈঠক" });
    const q = await createSession(ctx, "SATHI", { programmeId: quran.id, heldOn: TODAY, orgUnitId: u.north });
    await insertSession(accountId, u.root, addDaysISO(LAST_MONTH, 1)); // other month: excluded
    const newcomer = await add("নবাগত", u.w1, TODAY);
    await saveAttendance(ctx, session.id, { changes: [change(m.w1a.id, "LATE"), change(m.south.id, "LEAVE"), change(newcomer.id, "PRESENT")] });
    await saveAttendance(ctx, q.id, { changes: [change(m.w1a.id, "ABSENT")] });

    const mm = await getMonthly(ctx, "SATHI", { year: Y, month: M });
    expect(mm.sessions.map((s) => s.id)).toEqual([...(extra ? [extra.id] : []), ...[session.id, q.id]].sort((a, b) => (a === extra?.id ? -1 : b === extra?.id ? 1 : 0)));
    const col = (id: string) => mm.sessions.findIndex((s) => s.id === id);
    const row = (memberId: string) => mm.rows.find((r) => r.memberIds.includes(memberId))!;
    expect(row(m.w1a.id).cells[col(session.id)]).toBe("LATE");
    expect(row(m.w1a.id).cells[col(q.id)]).toBe("ABSENT");
    expect(row(m.south.id).cells[col(q.id)]).toBeNull(); // not in উত্তর থানা's session
    expect(row(m.shakha.id).cells[col(session.id)]).toBe("U");
    if (extra) expect(row(newcomer.id).cells[col(extra.id)]).toBeNull(); // joined after that session
    expect(mm.summary.workforce).toBe(6);
    for (const t of [...mm.sessionTotals, ...mm.rows.map((r) => r.totals), mm.summary]) {
      expect(t.present + t.leave + t.absent + t.unmarked).toBe(t.total);
    }
    expect(mm.sessionTotals[col(session.id)]).toEqual({ total: 6, present: 2, late: 1, leave: 1, absent: 0, unmarked: 3 });
    expect(row(m.w1a.id).totals).toMatchObject({ present: 1, late: 1, absent: 1 });
    // programme filter
    expect((await getMonthly(ctx, "SATHI", { year: Y, month: M, programmeId: quran.id })).sessions.map((s) => s.id)).toEqual([q.id]);
    // thana scope sees only its people
    const thana: LedgerCtx = { ...ctx, scopeOrgUnitId: u.north, scopeLevel: "THANA" };
    expect((await getMonthly(thana, "SATHI", { year: Y, month: M })).rows.map((r) => r.name).sort()).toEqual(["আব্দুল্লাহ", "উপশাখার সাথী", "নবাগত", "হাসান"].sort());
  });
});
