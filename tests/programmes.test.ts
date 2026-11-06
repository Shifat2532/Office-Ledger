import { describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { AppError } from "@/server/errors";
import {
  archiveProgramme,
  createProgramme,
  deleteProgramme,
  listProgrammes,
  reorderProgrammes,
  restoreProgramme,
  updateProgramme,
} from "@/server/services/programmes";
import { createSession, deleteSession, getPeriods, listSessions, updateSession } from "@/server/services/sessions";
import { authorizeHistoricalChange, HISTORY_CORRECTION, isLockedDate, lockBoundary } from "@/server/services/history-policy";
import { createMember } from "@/server/services/members";
import type { LedgerCtx } from "@/server/services/scope";
import { addDaysISO, monthStartISO, todayISO } from "@/lib/dates";
import { insertAttendance, makeAccount, unitByName } from "./helpers";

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
const Y = Number(TODAY.slice(0, 4));
const M = Number(TODAY.slice(5, 7));
const LY = Number(LAST_MONTH.slice(0, 4));
const LM = Number(LAST_MONTH.slice(5, 7));
const LATER_THIS_MONTH = addDaysISO(THIS_MONTH, 20) < monthStartISO(addDaysISO(THIS_MONTH, 40)) ? addDaysISO(THIS_MONTH, 20) : TODAY;

async function setup() {
  const a = await makeAccount();
  const u = {
    north: (await unitByName(a.accountId, "উত্তর থানা")).id,
    south: (await unitByName(a.accountId, "দক্ষিণ থানা")).id,
    w1: (await unitByName(a.accountId, "ওয়ার্ড ১")).id,
  };
  return { ...a, u };
}

/** Inserts a session in a locked month directly (as it would exist from earlier use). */
async function insertPastSession(accountId: string, programmeId: string, orgUnitId: string, heldOn: string) {
  const p = await db.programme.findUniqueOrThrow({ where: { id: programmeId } });
  return db.programmeSession.create({
    data: { accountId, programmeId, programmeName: p.name, ledgerType: p.ledgerType, orgUnitId, heldOn: new Date(heldOn) },
  });
}

describe("programme catalogue", () => {
  it("keeps separate catalogues per ledger and enforces case-insensitive unique names", async () => {
    const { ctx } = await setup();
    const a = await createProgramme(ctx, "SATHI", { name: " সাথী  বৈঠক ", description: "মাসিক" });
    expect(a).toMatchObject({ name: "সাথী বৈঠক", status: "ACTIVE", canManage: true, sessionCount: 0 });
    await createProgramme(ctx, "KORMI", { name: "সাথী বৈঠক" }); // other ledger: allowed
    expect((await err(createProgramme(ctx, "SATHI", { name: "সাথী বৈঠক" }))).code).toBe("CONFLICT");
    await createProgramme(ctx, "SATHI", { name: "Quran Class" });
    expect((await err(createProgramme(ctx, "SATHI", { name: "quran class" }))).code).toBe("CONFLICT");
    expect((await listProgrammes(ctx, "SATHI")).map((p) => p.name)).toEqual(["সাথী বৈঠক", "Quran Class"]);
    expect((await listProgrammes(ctx, "KORMI")).map((p) => p.name)).toEqual(["সাথী বৈঠক"]);
    expect((await err(createProgramme(ctx, "SATHI", { name: "  " }))).code).toBe("VALIDATION");
    expect(await db.auditLog.count({ where: { action: "programme.create" } })).toBe(3);
  });

  it("renaming keeps sessions, attendance and the session's original name", async () => {
    const { ctx, accountId, u } = await setup();
    const p = await createProgramme(ctx, "SATHI", { name: "আলোচনা চক্র" });
    const m = await createMember(ctx, "SATHI", { orgUnitId: u.w1, name: "রফিক", joiningDate: LAST_MONTH });
    const s = await createSession(ctx, "SATHI", { programmeId: p.id, heldOn: TODAY });
    await insertAttendance(s.id, m.id, u.w1, "LATE");
    const renamed = await updateProgramme(ctx, p.id, { name: "পাঠচক্র", description: "নতুন নাম" });
    expect(renamed).toMatchObject({ name: "পাঠচক্র", sessionCount: 1, attendanceCount: 1 });
    const list = await listSessions(ctx, "SATHI", { year: Y, month: M });
    expect(list.sessions[0]).toMatchObject({ id: s.id, programmeName: "পাঠচক্র", programmeNameAtCreation: "আলোচনা চক্র", counts: { late: 1, recorded: 1 } });
    expect(await db.attendance.count({ where: { sessionId: s.id, status: "LATE" } })).toBe(1);
    const log = await db.auditLog.findFirstOrThrow({ where: { action: "programme.update" } });
    expect(log.before).toMatchObject({ name: "আলোচনা চক্র" });
    expect(accountId).toBeTruthy();
  });

  it("inactive programmes stay listed but cannot get new sessions", async () => {
    const { ctx } = await setup();
    const p = await createProgramme(ctx, "SATHI", { name: "প্রশিক্ষণ" });
    await updateProgramme(ctx, p.id, { status: "INACTIVE" });
    expect((await listProgrammes(ctx, "SATHI")).map((x) => x.status)).toEqual(["INACTIVE"]);
    expect(await listProgrammes(ctx, "SATHI", { status: "ACTIVE" })).toHaveLength(0);
    expect((await err(createSession(ctx, "SATHI", { programmeId: p.id, heldOn: TODAY }))).code).toBe("CONFLICT");
    await updateProgramme(ctx, p.id, { status: "ACTIVE" });
    await createSession(ctx, "SATHI", { programmeId: p.id, heldOn: TODAY });
  });

  it("archives instead of deleting when sessions exist; delete only unused; restore works", async () => {
    const { ctx } = await setup();
    const used = await createProgramme(ctx, "SATHI", { name: "মাসিক সভা" });
    const unused = await createProgramme(ctx, "SATHI", { name: "অন্যান্য" });
    await createSession(ctx, "SATHI", { programmeId: used.id, heldOn: TODAY });
    const e = await err(deleteProgramme(ctx, used.id));
    expect(e.code).toBe("CONFLICT");
    expect(e.message).toContain("আর্কাইভ");
    await expect(db.programme.delete({ where: { id: used.id } })).rejects.toThrow(); // FK backs it up
    expect(await deleteProgramme(ctx, unused.id)).toEqual({ deleted: true });

    const arch = await archiveProgramme(ctx, used.id);
    expect(arch.status).toBe("ARCHIVED");
    expect(arch.archivedAt).not.toBeNull();
    expect(await listProgrammes(ctx, "SATHI")).toHaveLength(0);
    expect(await listProgrammes(ctx, "SATHI", { status: "ARCHIVED" })).toHaveLength(1);
    expect((await err(updateProgramme(ctx, used.id, { name: "x" }))).code).toBe("CONFLICT");
    expect((await err(createSession(ctx, "SATHI", { programmeId: used.id, heldOn: TODAY }))).code).toBe("CONFLICT");
    const clash = await err(createProgramme(ctx, "SATHI", { name: "মাসিক সভা" }));
    expect(clash.message).toContain("পুনরুদ্ধার");
    // sessions remain visible after archiving
    expect((await listSessions(ctx, "SATHI", { year: Y, month: M })).sessions).toHaveLength(1);
    expect((await restoreProgramme(ctx, used.id)).status).toBe("ACTIVE");
    expect(await db.auditLog.count({ where: { action: { in: ["programme.archive", "programme.restore", "programme.delete"] } } })).toBe(3);
  });

  it("reorders programmes", async () => {
    const { ctx } = await setup();
    const a = await createProgramme(ctx, "SATHI", { name: "ক" });
    const b = await createProgramme(ctx, "SATHI", { name: "খ" });
    await reorderProgrammes(ctx, "SATHI", { ids: [b.id, a.id] });
    expect((await listProgrammes(ctx, "SATHI")).map((p) => p.name)).toEqual(["খ", "ক"]);
  });
});

describe("programme sessions", () => {
  it("allows the same programme several times a month with separate dates and units", async () => {
    const { ctx, u } = await setup();
    const p = await createProgramme(ctx, "SATHI", { name: "কুরআন ক্লাস" });
    await createSession(ctx, "SATHI", { programmeId: p.id, heldOn: THIS_MONTH });
    await createSession(ctx, "SATHI", { programmeId: p.id, heldOn: LATER_THIS_MONTH === THIS_MONTH ? TODAY : LATER_THIS_MONTH, title: "দ্বিতীয় ক্লাস" });
    await createSession(ctx, "SATHI", { programmeId: p.id, heldOn: THIS_MONTH, orgUnitId: u.north });
    expect((await err(createSession(ctx, "SATHI", { programmeId: p.id, heldOn: THIS_MONTH }))).message).toContain("একই দিনে");
    const list = await listSessions(ctx, "SATHI", { year: Y, month: M, programmeId: p.id });
    expect(list.sessions.length).toBeGreaterThanOrEqual(2);
    expect(list.sessions.every((s) => s.programmeId === p.id && !s.locked && s.canManage)).toBe(true);
    expect(list.sessions.find((s) => s.orgUnitId === u.north)!.unitPath).toBe("উত্তর থানা");
  });

  it("history lock: past-month sessions cannot be created, moved, edited or deleted", async () => {
    const { ctx, accountId, rootUnitId } = await setup();
    const p = await createProgramme(ctx, "SATHI", { name: "সাথী বৈঠক" });
    const e = await err(createSession(ctx, "SATHI", { programmeId: p.id, heldOn: addDaysISO(LAST_MONTH, 3) }));
    expect((e.details as { reason: string }).reason).toBe("PAST_MONTH_LOCKED");
    const past = await insertPastSession(accountId, p.id, rootUnitId, addDaysISO(LAST_MONTH, 3));
    const lst = await listSessions(ctx, "SATHI", { year: LY, month: LM });
    expect(lst.locked).toBe(true);
    expect(lst.sessions[0]).toMatchObject({ id: past.id, locked: true, canManage: false, canDelete: false });
    expect((await err(updateSession(ctx, past.id, { title: "x" }))).code).toBe("CONFLICT");
    expect((await err(updateSession(ctx, past.id, { heldOn: TODAY }))).code).toBe("CONFLICT");
    expect((await err(deleteSession(ctx, past.id))).code).toBe("CONFLICT");
    const cur = await createSession(ctx, "SATHI", { programmeId: p.id, heldOn: TODAY });
    expect((await err(updateSession(ctx, cur.id, { heldOn: addDaysISO(LAST_MONTH, 5) }))).code).toBe("CONFLICT");
    expect(isLockedDate(addDaysISO(THIS_MONTH, -1))).toBe(true);
    expect(isLockedDate(THIS_MONTH)).toBe(false);
    expect(lockBoundary()).toBe(THIS_MONTH);
  });

  it("protects sessions that have attendance; allows title edits and deleting empty sessions", async () => {
    const { ctx, u } = await setup();
    const p = await createProgramme(ctx, "SATHI", { name: "বৈঠক" });
    const m = await createMember(ctx, "SATHI", { orgUnitId: u.w1, name: "করিম", joiningDate: LAST_MONTH });
    const s = await createSession(ctx, "SATHI", { programmeId: p.id, heldOn: TODAY });
    const empty = await createSession(ctx, "SATHI", { programmeId: p.id, heldOn: TODAY, orgUnitId: u.south });
    await insertAttendance(s.id, m.id, u.w1, "PRESENT");
    expect((await err(updateSession(ctx, s.id, { orgUnitId: u.north }))).code).toBe("CONFLICT");
    expect((await err(deleteSession(ctx, s.id))).code).toBe("CONFLICT");
    expect((await updateSession(ctx, s.id, { title: "বিশেষ বৈঠক" })).title).toBe("বিশেষ বৈঠক");
    const moved = await updateSession(ctx, empty.id, { orgUnitId: u.north });
    expect(moved.unitPath).toBe("উত্তর থানা");
    expect(await deleteSession(ctx, empty.id)).toEqual({ deleted: true });
    expect((await listSessions(ctx, "SATHI", { year: Y, month: M })).sessions.map((x) => x.counts.present)).toEqual([1]);
  });

  it("rejects dates more than a year ahead and invalid input", async () => {
    const { ctx } = await setup();
    const p = await createProgramme(ctx, "SATHI", { name: "বৈঠক" });
    expect((await err(createSession(ctx, "SATHI", { programmeId: p.id, heldOn: addDaysISO(TODAY, 400) }))).code).toBe("VALIDATION");
    expect((await err(createSession(ctx, "SATHI", { programmeId: p.id, heldOn: "2026-13-01" }))).code).toBe("VALIDATION");
    expect((await err(listSessions(ctx, "SATHI", { year: Y, month: 13 }))).code).toBe("VALIDATION");
    // programme of another ledger cannot be used
    const k = await createProgramme(ctx, "KORMI", { name: "কর্মী বৈঠক" });
    expect((await err(createSession(ctx, "SATHI", { programmeId: k.id, heldOn: TODAY }))).code).toBe("NOT_FOUND");
  });

  it("period selector defaults to the current year and month", async () => {
    const { ctx } = await setup();
    const per = await getPeriods(ctx, "SATHI");
    expect(per.current).toEqual({ year: Y, month: M });
    expect(per.years).toContain(Y);
    expect(per.years).toContain(Y + 1);
  });
});

describe("permissions & isolation", () => {
  it("other accounts can neither see nor touch programmes or sessions", async () => {
    const a = await setup();
    const b = await makeAccount({ username: "other" });
    const bp = await createProgramme(b.ctx, "SATHI", { name: "অন্যের প্রোগ্রাম" });
    const bs = await createSession(b.ctx, "SATHI", { programmeId: bp.id, heldOn: TODAY });
    expect(await listProgrammes(a.ctx, "SATHI")).toHaveLength(0);
    expect((await listSessions(a.ctx, "SATHI", { year: Y, month: M })).sessions).toHaveLength(0);
    for (const op of [
      () => updateProgramme(a.ctx, bp.id, { name: "x" }),
      () => archiveProgramme(a.ctx, bp.id),
      () => restoreProgramme(a.ctx, bp.id),
      () => deleteProgramme(a.ctx, bp.id),
      () => createSession(a.ctx, "SATHI", { programmeId: bp.id, heldOn: TODAY }),
      () => updateSession(a.ctx, bs.id, { title: "x" }),
      () => deleteSession(a.ctx, bs.id),
      () => reorderProgrammes(a.ctx, "SATHI", { ids: [bp.id] }),
    ]) {
      expect((await err(op())).code).toBe("NOT_FOUND");
    }
    const ap = await createProgramme(a.ctx, "SATHI", { name: "আমার" });
    expect((await err(createSession(a.ctx, "SATHI", { programmeId: ap.id, heldOn: TODAY, orgUnitId: b.rootUnitId }))).code).toBe("NOT_FOUND");
    await expect(
      db.programmeSession.create({ data: { accountId: a.accountId, programmeId: bp.id, ledgerType: "SATHI", orgUnitId: a.rootUnitId, heldOn: new Date(TODAY) } }),
    ).rejects.toThrow(/mismatch/);
  });

  it("a thana admin uses shakha programmes read-only and manages its own", async () => {
    const a = await setup();
    const shakhaProg = await createProgramme(a.ctx, "SATHI", { name: "শাখা বৈঠক" });
    const shakhaSession = await createSession(a.ctx, "SATHI", { programmeId: shakhaProg.id, heldOn: TODAY });
    const thana: LedgerCtx = { ...a.ctx, scopeOrgUnitId: a.u.north, scopeLevel: "THANA" };
    const south: LedgerCtx = { ...a.ctx, scopeOrgUnitId: a.u.south, scopeLevel: "THANA" };

    const seen = await listProgrammes(thana, "SATHI");
    expect(seen).toMatchObject([{ name: "শাখা বৈঠক", canManage: false }]);
    expect((await err(updateProgramme(thana, shakhaProg.id, { name: "x" }))).code).toBe("FORBIDDEN");
    expect((await err(archiveProgramme(thana, shakhaProg.id))).code).toBe("FORBIDDEN");
    // can hold its own session of the shakha programme, but only inside its subtree
    const own = await createSession(thana, "SATHI", { programmeId: shakhaProg.id, heldOn: TODAY });
    expect(own.orgUnitId).toBe(a.u.north);
    expect((await err(createSession(thana, "SATHI", { programmeId: shakhaProg.id, heldOn: TODAY, orgUnitId: a.rootUnitId }))).code).toBe("NOT_FOUND");
    // sees the shakha-wide session read-only, cannot change it
    const sess = (await listSessions(thana, "SATHI", { year: Y, month: M })).sessions;
    expect(sess.find((s) => s.id === shakhaSession.id)).toMatchObject({ canManage: false });
    expect((await err(updateSession(thana, shakhaSession.id, { title: "x" }))).code).toBe("FORBIDDEN");
    // its own programme is invisible to the sibling thana, visible + manageable to shakha
    const tp = await createProgramme(thana, "SATHI", { name: "থানা পাঠচক্র" });
    expect((await listProgrammes(south, "SATHI")).map((p) => p.name)).toEqual(["শাখা বৈঠক"]);
    expect((await listSessions(south, "SATHI", { year: Y, month: M })).sessions.some((s) => s.id === own.id)).toBe(false);
    expect((await listProgrammes(a.ctx, "SATHI")).find((p) => p.id === tp.id)!.canManage).toBe(true);
    await updateProgramme(a.ctx, tp.id, { description: "শাখা থেকে সংশোধন" });
  });

  it("ward scope cannot use সাথী/সদস্য programme catalogues", async () => {
    const a = await setup();
    const ward: LedgerCtx = { ...a.ctx, scopeOrgUnitId: a.u.w1, scopeLevel: "WARD" };
    expect((await err(listProgrammes(ward, "SATHI"))).code).toBe("FORBIDDEN");
    expect((await err(createProgramme(ward, "SODOSSO", { name: "x" }))).code).toBe("FORBIDDEN");
    expect((await createProgramme(ward, "KORMI", { name: "কর্মী বৈঠক" })).canManage).toBe(true);
  });
});

describe("historical correction architecture (dormant)", () => {
  it("never unlocks without an approved, unexpired, four-eyes correction and permission", async () => {
    const a = await setup();
    const second = await db.user.create({
      data: { accountId: a.accountId, username: "approver", passwordHash: "x", role: "UNIT_ADMIN", scopeOrgUnitId: a.rootUnitId, permissions: [HISTORY_CORRECTION] },
    });
    const range = { ledgerType: "SATHI" as const, from: LAST_MONTH, to: addDaysISO(LAST_MONTH, 5), message: "লক" };
    const actor = { accountId: a.accountId, userId: a.userId, permissions: [] as string[] };
    expect((await err(authorizeHistoricalChange(db, actor, { ...range, correctionId: null }))).code).toBe("CONFLICT");

    // four-eyes enforced by the database
    await expect(
      db.historyCorrection.create({
        data: { accountId: a.accountId, fromDate: new Date(LAST_MONTH), toDate: new Date(LAST_MONTH), reason: "ভুল সংশোধন প্রয়োজন", status: "APPROVED", requestedById: a.userId, approvedById: a.userId, approvedAt: new Date() },
      }),
    ).rejects.toThrow();
    const c = await db.historyCorrection.create({
      data: {
        accountId: a.accountId,
        ledgerType: "SATHI",
        fromDate: new Date(LAST_MONTH),
        toDate: new Date(addDaysISO(LAST_MONTH, 10)),
        reason: "ভুলভাবে রেকর্ড করা তারিখ সংশোধন",
        status: "APPROVED",
        requestedById: a.userId,
        approvedById: second.id,
        approvedAt: new Date(),
      },
    });
    // without the permission: still locked
    expect((await err(authorizeHistoricalChange(db, actor, { ...range, correctionId: c.id }))).code).toBe("CONFLICT");
    // with permission: allowed only inside range/ledger
    const permitted = { ...actor, permissions: [HISTORY_CORRECTION] };
    expect(await authorizeHistoricalChange(db, permitted, { ...range, correctionId: c.id })).toBe(c.id);
    expect((await err(authorizeHistoricalChange(db, permitted, { ...range, to: addDaysISO(LAST_MONTH, 20), correctionId: c.id }))).code).toBe("CONFLICT");
    expect((await err(authorizeHistoricalChange(db, permitted, { ...range, ledgerType: "KORMI", correctionId: c.id }))).code).toBe("CONFLICT");
    // the approver cannot apply their own approval
    expect((await err(authorizeHistoricalChange(db, { accountId: a.accountId, userId: second.id, permissions: [HISTORY_CORRECTION] }, { ...range, correctionId: c.id }))).code).toBe("CONFLICT");
    // expired
    await db.historyCorrection.update({ where: { id: c.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await err(authorizeHistoricalChange(db, permitted, { ...range, correctionId: c.id }))).code).toBe("CONFLICT");
    // and no public service accepts a correction id today: session create still refuses past dates
    const p = await createProgramme({ ...a.ctx, permissions: [HISTORY_CORRECTION] }, "SATHI", { name: "বৈঠক" });
    expect(
      (await err(createSession({ ...a.ctx, permissions: [HISTORY_CORRECTION] }, "SATHI", { programmeId: p.id, heldOn: addDaysISO(LAST_MONTH, 2), correctionId: c.id } as never))).code,
    ).toBe("CONFLICT");
  });
});
