import { describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { AppError } from "@/server/errors";
import type { LedgerCtx } from "@/server/services/scope";
import { changeLedger, createMember, deactivateMember, getMemberOrder, listMembers, reactivateMember, reorderMembers } from "@/server/services/members";
import { createProgramme } from "@/server/services/programmes";
import { createSession } from "@/server/services/sessions";
import { getSheet, saveAttendance } from "@/server/services/attendance";
import { generateReport } from "@/server/reports/generate";
import { todayISO } from "@/lib/dates";
import { makeAccount, unitByName } from "./helpers";

const TODAY = todayISO();
const FIRST = `${TODAY.slice(0, 8)}01`;
const Y = TODAY.slice(0, 4);
const M = String(Number(TODAY.slice(5, 7)));

async function err(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e as AppError;
  }
  throw new Error("expected an error");
}

async function setup() {
  const a = await makeAccount();
  const w1 = await unitByName(a.accountId, "ওয়ার্ড ১");
  const w2 = await unitByName(a.accountId, "ওয়ার্ড ২");
  const add = async (name: string, unit = w1.id) => (await createMember(a.ctx, "SATHI", { orgUnitId: unit, name, joiningDate: FIRST })).id;
  // Created in a non-alphabetical order on purpose.
  const ids = { ga: await add("গ সাথী"), ka: await add("ক সাথী"), kha: await add("খ সাথী"), z: await add("ঝ সাথী", w2.id) };
  return { a, w1, w2, ids, add };
}

const listNames = async (ctx: LedgerCtx) => (await listMembers(ctx, "SATHI", { status: "ACTIVE" })).items.map((m) => m.name);

describe("manual member order (drag to reorder)", () => {
  it("new people go to the end of the list; legacy rows (position 0) keep the old name order", async () => {
    const { a, ids } = await setup();
    // Unit order first (ওয়ার্ড ১ before ওয়ার্ড ২), then the order people were added.
    expect(await listNames(a.ctx)).toEqual(["গ সাথী", "ক সাথী", "খ সাথী", "ঝ সাথী"]);
    // Rows that existed before this feature all have sortOrder 0 → name order, as before.
    await db.member.updateMany({ where: { id: { in: [ids.ga, ids.ka, ids.kha] } }, data: { sortOrder: 0 } });
    expect(await listNames(a.ctx)).toEqual(["ক সাথী", "খ সাথী", "গ সাথী", "ঝ সাথী"]);
    const order = await getMemberOrder(a.ctx, "SATHI");
    expect(order.items.map((i) => i.name)).toEqual(["ক সাথী", "খ সাথী", "গ সাথী", "ঝ সাথী"]);
    expect(order.units).toHaveLength(2);
    expect(order.units[0]!.path).toContain("ওয়ার্ড ১");
    expect(order.units[1]!.path).toContain("ওয়ার্ড ২");
    expect(order.items.map((i) => i.unitId)).toEqual([order.units[0]!.id, order.units[0]!.id, order.units[0]!.id, order.units[1]!.id]);
  });

  it("a saved order is used by the list, the attendance sheet and the reports; nothing else changes", async () => {
    const { a, w1, ids } = await setup();
    const p = await createProgramme(a.ctx, "SATHI", { name: "বৈঠক" });
    const s = await createSession(a.ctx, "SATHI", { programmeId: p.id, heldOn: TODAY });
    await saveAttendance(a.ctx, s.id, { changes: [{ memberId: ids.ka, status: "PRESENT", expectedVersion: null }] });
    const before = await db.member.findMany({ where: { accountId: a.accountId }, select: { id: true, updatedAt: true, joiningDate: true, status: true } });
    const attendanceBefore = await db.attendance.findMany({ where: { sessionId: s.id }, select: { memberId: true, status: true, version: true } });

    const r = await reorderMembers(a.ctx, "SATHI", { ids: [ids.kha, ids.ga, ids.ka] });
    expect(r.arranged).toBe(3);

    const want = ["খ সাথী", "গ সাথী", "ক সাথী", "ঝ সাথী"];
    expect(await listNames(a.ctx)).toEqual(want);
    expect((await getSheet(a.ctx, s.id)).rows.map((x) => x.name)).toEqual(want);
    const json = (await generateReport(a.ctx, "SATHI", "monthly", "json", { year: Y, month: M })).body as { rows: { name: string }[] };
    expect(json.rows.map((x) => x.name)).toEqual(want);
    const html = (await generateReport(a.ctx, "SATHI", "monthly", "html", { year: Y, month: M })).body as string;
    const at = want.map((n) => html.indexOf(n));
    expect(at.every((x, i) => x > 0 && (i === 0 || x > at[i - 1]!))).toBe(true);

    // Only the position changed: no updatedAt bump, dates, status or attendance.
    const after = await db.member.findMany({ where: { accountId: a.accountId }, select: { id: true, updatedAt: true, joiningDate: true, status: true } });
    expect(after.sort((x, y) => x.id.localeCompare(y.id))).toEqual(before.sort((x, y) => x.id.localeCompare(y.id)));
    expect(await db.attendance.findMany({ where: { sessionId: s.id }, select: { memberId: true, status: true, version: true } })).toEqual(attendanceBefore);
    const log = await db.auditLog.findFirst({ where: { accountId: a.accountId, action: "member.reorder" } });
    expect(log?.after).toMatchObject({ ledger: "SATHI", arranged: 3 });

    // Arranging a subset keeps everybody else in place.
    const extra = (await createMember(a.ctx, "SATHI", { orgUnitId: w1.id, name: "অ সাথী", joiningDate: FIRST })).id;
    expect(await listNames(a.ctx)).toEqual(["খ সাথী", "গ সাথী", "ক সাথী", "অ সাথী", "ঝ সাথী"]);
    await reorderMembers(a.ctx, "SATHI", { ids: [extra, ids.kha] });
    expect(await listNames(a.ctx)).toEqual(["অ সাথী", "গ সাথী", "ক সাথী", "খ সাথী", "ঝ সাথী"]);
  });

  it("refuses duplicates, foreign or inactive people and people outside the caller's scope", async () => {
    const { a, ids } = await setup();
    const other = await makeAccount({ username: `other${Date.now()}` });
    const foreign = (await createMember(other.ctx, "SATHI", { orgUnitId: (await unitByName(other.accountId, "ওয়ার্ড ১")).id, name: "অন্য", joiningDate: FIRST })).id;
    expect((await err(reorderMembers(a.ctx, "SATHI", { ids: [ids.ka, ids.ka] }))).code).toBe("VALIDATION");
    expect((await err(reorderMembers(a.ctx, "SATHI", { ids: [] }))).code).toBe("VALIDATION");
    expect((await err(reorderMembers(a.ctx, "SATHI", { ids: ["not-a-uuid"] }))).code).toBe("VALIDATION");
    expect((await err(reorderMembers(a.ctx, "SATHI", { ids: [ids.ka, foreign] }))).code).toBe("NOT_FOUND");
    expect((await err(reorderMembers(a.ctx, "KORMI", { ids: [ids.ka] }))).code).toBe("NOT_FOUND"); // wrong ledger
    const south = await unitByName(a.accountId, "দক্ষিণ থানা");
    const southCtx: LedgerCtx = { ...a.ctx, scopeOrgUnitId: south.id, scopeLevel: "THANA" };
    expect((await err(reorderMembers(southCtx, "SATHI", { ids: [ids.ka] }))).code).toBe("NOT_FOUND");
    expect((await getMemberOrder(southCtx, "SATHI")).items).toEqual([]);
    expect(await db.auditLog.count({ where: { accountId: a.accountId, action: "member.reorder" } })).toBe(0);
  });

  it("re-activation returns to the old position; moving to another ledger goes to its end", async () => {
    if (TODAY === FIRST) return; // needs a day between joining and the change
    const { a, w1, ids } = await setup();
    await reorderMembers(a.ctx, "SATHI", { ids: [ids.kha, ids.ga, ids.ka] });
    await deactivateMember(a.ctx, ids.ga, { effectiveDate: TODAY });
    expect(await listNames(a.ctx)).toEqual(["খ সাথী", "ক সাথী", "ঝ সাথী"]);
    await reactivateMember(a.ctx, ids.ga, { orgUnitId: w1.id, joiningDate: TODAY });
    expect(await listNames(a.ctx)).toEqual(["খ সাথী", "গ সাথী", "ক সাথী", "ঝ সাথী"]);

    const k1 = (await createMember(a.ctx, "KORMI", { orgUnitId: w1.id, name: "প্রথম কর্মী", joiningDate: FIRST })).id;
    expect(k1).toBeTruthy();
    await changeLedger(a.ctx, ids.ka, { toLedger: "KORMI", effectiveDate: TODAY });
    const kormi = (await listMembers(a.ctx, "KORMI", { status: "ACTIVE" })).items.map((m) => m.name);
    expect(kormi).toEqual(["প্রথম কর্মী", "ক সাথী"]);
  });
});
