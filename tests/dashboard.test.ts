import { describe, expect, it } from "vitest";
import { getDashboard } from "@/server/services/dashboard";
import { getMonthly, saveAttendance } from "@/server/services/attendance";
import { createProgramme } from "@/server/services/programmes";
import { createSession } from "@/server/services/sessions";
import { createMember } from "@/server/services/members";
import type { LedgerCtx } from "@/server/services/scope";
import { addDaysISO, monthStartISO, todayISO } from "@/lib/dates";
import { insertAttendance, insertSession, makeAccount, unitByName } from "./helpers";

const TODAY = todayISO();
const THIS_MONTH = monthStartISO(TODAY);
const LAST_MONTH = monthStartISO(addDaysISO(THIS_MONTH, -1));
const OLD = monthStartISO(addDaysISO(LAST_MONTH, -1));
const Y = Number(TODAY.slice(0, 4));
const M = Number(TODAY.slice(5, 7));

async function setup() {
  const a = await makeAccount();
  const north = (await unitByName(a.accountId, "উত্তর থানা")).id;
  const south = (await unitByName(a.accountId, "দক্ষিণ থানা")).id;
  const w1 = (await unitByName(a.accountId, "ওয়ার্ড ১")).id;
  const w3 = (await unitByName(a.accountId, "ওয়ার্ড ৩")).id;
  const add = (name: string, unit: string) => createMember(a.ctx, "SATHI", { orgUnitId: unit, name, joiningDate: OLD });
  const m = { root: await add("শাখার সাথী", a.rootUnitId), n1: await add("উত্তর ১", w1), n2: await add("উত্তর ২", w1), s1: await add("দক্ষিণ ১", w3) };
  const prog = await createProgramme(a.ctx, "SATHI", { name: "সাথী বৈঠক" });
  const session = await createSession(a.ctx, "SATHI", { programmeId: prog.id, heldOn: TODAY });
  await saveAttendance(a.ctx, session.id, {
    changes: [
      { memberId: m.root.id, status: "PRESENT", expectedVersion: null },
      { memberId: m.n1.id, status: "LATE", expectedVersion: null },
      { memberId: m.n2.id, status: "LEAVE", expectedVersion: null },
      { memberId: m.s1.id, status: "ABSENT", expectedVersion: null },
    ],
  });
  // A session last month must not count towards this month.
  const old = await insertSession(a.accountId, a.rootUnitId, LAST_MONTH);
  await insertAttendance(old.id, m.n1.id, w1, "PRESENT");
  // Dashboard context = the scoped ledger context plus the session's role.
  const dash = (c: LedgerCtx) => getDashboard({ ...c, role: "ACCOUNT_OWNER" as const });
  return { ...a, north, south, m, dash };
}

describe("dashboard: current-month attendance summary", () => {
  it("counts this month only, with লেট inside উপস্থিত and shown separately; matches the monthly report", async () => {
    const { ctx, dash } = await setup();
    const d = await dash(ctx);
    expect(d.attendance.SATHI).toEqual({ sessions: 1, present: 2, late: 1, leave: 1, absent: 1 });
    expect(d.attendance.KORMI).toEqual({ sessions: 0, present: 0, late: 0, leave: 0, absent: 0 });
    const report = (await getMonthly(ctx, "SATHI", { year: Y, month: M })).summary;
    expect({ present: d.attendance.SATHI!.present, late: d.attendance.SATHI!.late, leave: d.attendance.SATHI!.leave, absent: d.attendance.SATHI!.absent }).toEqual({
      present: report.present,
      late: report.late,
      leave: report.leave,
      absent: report.absent,
    });
  });

  it("a thana admin sees the শাখা session but counts only people in its own subtree", async () => {
    const { ctx, north, south, dash } = await setup();
    const n: LedgerCtx = { ...ctx, scopeOrgUnitId: north, scopeLevel: "THANA" };
    const s: LedgerCtx = { ...ctx, scopeOrgUnitId: south, scopeLevel: "THANA" };
    expect((await dash(n)).attendance.SATHI).toEqual({ sessions: 1, present: 1, late: 1, leave: 1, absent: 0 });
    expect((await dash(s)).attendance.SATHI).toEqual({ sessions: 1, present: 0, late: 0, leave: 0, absent: 1 });
  });

  it("other accounts see nothing; ওয়ার্ড accounts only get the কর্মী ledger", async () => {
    const { dash } = await setup();
    const b = await makeAccount({ username: "other" });
    expect((await dash(b.ctx)).attendance.SATHI).toEqual({ sessions: 0, present: 0, late: 0, leave: 0, absent: 0 });
    const w = await makeAccount({ username: "wardacc", level: "WARD", rootName: "একক ওয়ার্ড", children: [] });
    expect(Object.keys((await dash(w.ctx)).attendance)).toEqual(["KORMI"]);
  });
});
