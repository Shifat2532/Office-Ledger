import { describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { AppError } from "@/server/errors";
import {
  bulkCreateMembers,
  bulkDeactivate,
  bulkTransfer,
  bulkUpdate,
  changeLedger,
  createMember,
  deactivateMember,
  getMember,
  getMemberHistory,
  listMembers,
  reactivateMember,
  transferMember,
  unitCounts,
  updateMember,
} from "@/server/services/members";
import type { LedgerCtx } from "@/server/services/scope";
import { addDaysISO, monthStartISO, todayISO } from "@/lib/dates";
import { normalizeMobile, normalizeName } from "@/lib/normalize";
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
const LAST_MONTH = monthStartISO(addDaysISO(THIS_MONTH, -1)); // 1st of previous month
const TWO_MONTHS_AGO = monthStartISO(addDaysISO(LAST_MONTH, -1));

async function setup() {
  const a = await makeAccount();
  const units = {
    root: a.rootUnitId,
    north: (await unitByName(a.accountId, "উত্তর থানা")).id,
    south: (await unitByName(a.accountId, "দক্ষিণ থানা")).id,
    w1: (await unitByName(a.accountId, "ওয়ার্ড ১")).id,
    w2: (await unitByName(a.accountId, "ওয়ার্ড ২")).id,
    w3: (await unitByName(a.accountId, "ওয়ার্ড ৩")).id,
    upoK: (await unitByName(a.accountId, "উপশাখা ক")).id,
  };
  return { ...a, units };
}

const add = (ctx: LedgerCtx, orgUnitId: string, name: string, extra: Record<string, unknown> = {}, ledger: "SATHI" | "KORMI" | "SODOSSO" = "SATHI") =>
  createMember(ctx, ledger, { orgUnitId, name, joiningDate: TWO_MONTHS_AGO, ...extra });

describe("normalisation helpers", () => {
  it("normalises Bangladeshi mobiles and names", () => {
    expect(normalizeMobile("+880 1711-000000")).toBe("01711000000");
    expect(normalizeMobile("০১৭১১০০০০০০")).toBe("01711000000");
    expect(normalizeMobile("1711000000")).toBe("01711000000");
    expect(normalizeMobile("  ")).toBeNull();
    expect(normalizeName("  মোঃ  আব্দুল্লাহ. ")).toBe(normalizeName("মোঃ আব্দুল্লাহ"));
  });
});

describe("member creation & identity", () => {
  it("creates a person with a permanent per-account code and an initial assignment", async () => {
    const { ctx, units, accountId } = await setup();
    const m1 = await add(ctx, units.w1, "আব্দুল্লাহ আল মাহমুদ", { mobile: "01711000000", department: "ইসিই", series: "১৯" });
    const m2 = await add(ctx, units.w2, "হাসানুল বান্না");
    expect(m1.code).toBe("M-00001");
    expect(m2.code).toBe("M-00002");
    expect(m1).toMatchObject({ unitPath: "উত্তর থানা / ওয়ার্ড ১", department: "ইসিই", status: "ACTIVE", joiningDate: TWO_MONTHS_AGO });
    const other = await makeAccount({ username: "other" });
    const o = await add(other.ctx, other.rootUnitId, "অন্য");
    expect(o.code).toBe("M-00001"); // codes are per account
    expect(await db.auditLog.count({ where: { accountId, action: "member.create" } })).toBe(2);
  });

  it("validates input, archived units and future dates", async () => {
    const { ctx, units } = await setup();
    expect((await err(add(ctx, units.w1, "  "))).code).toBe("VALIDATION");
    expect((await err(add(ctx, units.w1, "x", { joiningDate: "2026-02-30" }))).code).toBe("VALIDATION");
    expect((await err(add(ctx, units.w1, "x", { joiningDate: addDaysISO(TODAY, 1) }))).message).toContain("ভবিষ্যতের");
    expect((await err(add(ctx, units.w1, "x", { mobile: "12" }))).code).toBe("VALIDATION");
    await db.orgUnit.update({ where: { id: units.w2 }, data: { archivedAt: new Date() } });
    expect((await err(add(ctx, units.w2, "x"))).code).toBe("CONFLICT");
  });

  it("detects duplicates by name+unit or mobile, and allows an explicit override", async () => {
    const { ctx, units } = await setup();
    await add(ctx, units.w1, "রিফাত সালমান", { mobile: "01811000000" });
    const e1 = await err(add(ctx, units.w1, "রিফাত  সালমান"));
    expect(e1.code).toBe("DUPLICATE");
    expect((e1.details as { candidates: { reasons: string[] }[] }).candidates[0]!.reasons).toEqual(["NAME_UNIT"]);
    const e2 = await err(add(ctx, units.w3, "অন্য নাম", { mobile: "+8801811000000" }));
    expect((e2.details as { candidates: { reasons: string[] }[] }).candidates[0]!.reasons).toEqual(["MOBILE"]);
    // Same name in another unit is not a duplicate
    await add(ctx, units.w2, "রিফাত সালমান");
    // Explicit override
    const forced = await add(ctx, units.w1, "রিফাত সালমান", { allowDuplicate: true });
    expect(forced.code).toBe("M-00003");
    // Duplicates are also found across ledgers (e.g. existing কর্মী)
    const e3 = await err(add(ctx, units.w3, "x", { mobile: "01811000000" }, "KORMI"));
    expect(e3.code).toBe("DUPLICATE");
  });

  it("সেক্রেটারিয়েট / দায়িত্বশীল rosters are checked alone: the same সাথী or সদস্য can be added there", async () => {
    const { ctx, units } = await setup();
    const root = ctx.scopeOrgUnitId;
    await add(ctx, root, "করিম উদ্দিন", { mobile: "01911000000" });
    await add(ctx, root, "রহিম উদ্দিন", {}, "SODOSSO");
    for (const ledger of ["SECRETARIAT", "DAYITTOSHIL"] as const) {
      await createMember(ctx, ledger, { orgUnitId: root, name: "করিম উদ্দিন", mobile: "01911000000", joiningDate: TWO_MONTHS_AGO });
      await createMember(ctx, ledger, { orgUnitId: root, name: "রহিম উদ্দিন", joiningDate: TWO_MONTHS_AGO });
      // within the same roster, still a duplicate
      expect((await err(createMember(ctx, ledger, { orgUnitId: root, name: "করিম  উদ্দিন", joiningDate: TWO_MONTHS_AGO }))).code).toBe("DUPLICATE");
    }
    // and the meeting rosters do not make the ladder ledgers see duplicates either
    await createMember(ctx, "SECRETARIAT", { orgUnitId: root, name: "শুধু সেক্রেটারি", joiningDate: TWO_MONTHS_AGO });
    await add(ctx, root, "শুধু সেক্রেটারি");
    // the ladder (সদস্য / সাথী / কর্মী) is still checked together
    expect((await err(add(ctx, root, "করিম উদ্দিন", {}, "KORMI"))).code).toBe("DUPLICATE");
    expect(units.w1).toBeTruthy();
  });
});

describe("listing, filtering, search, pagination", () => {
  it("filters by unit subtree, direct unit, level, status and searches name/code/mobile", async () => {
    const { ctx, units } = await setup();
    await add(ctx, units.root, "শাখা সাথী");
    await add(ctx, units.north, "থানা সাথী");
    await add(ctx, units.w1, "ওয়ার্ড সাথী এক", { mobile: "01700000001" });
    await add(ctx, units.upoK, "উপশাখা সাথী");
    await add(ctx, units.w3, "দক্ষিণের সাথী");
    await add(ctx, units.w1, "কর্মী ভাই", {}, "KORMI");

    const all = await listMembers(ctx, "SATHI", {});
    expect(all.total).toBe(5);
    // default "unit" sort = tree order (root first, then north subtree, then south)
    expect(all.items.map((i) => i.name)).toEqual(["শাখা সাথী", "থানা সাথী", "ওয়ার্ড সাথী এক", "উপশাখা সাথী", "দক্ষিণের সাথী"]);
    expect((await listMembers(ctx, "SATHI", { unitId: units.north })).total).toBe(3);
    expect((await listMembers(ctx, "SATHI", { unitId: units.north, direct: "1" })).total).toBe(1);
    expect((await listMembers(ctx, "SATHI", { level: "WARD" })).items.map((i) => i.name).sort()).toEqual(["ওয়ার্ড সাথী এক", "দক্ষিণের সাথী"].sort());
    expect((await listMembers(ctx, "SATHI", { level: "UPOSHAKHA" })).total).toBe(1);
    expect((await listMembers(ctx, "SATHI", { q: "দক্ষিণের" })).total).toBe(1);
    expect((await listMembers(ctx, "SATHI", { q: "m-00003" })).items[0]!.name).toBe("ওয়ার্ড সাথী এক");
    expect((await listMembers(ctx, "SATHI", { q: "০১৭০০০০০০০১" })).total).toBe(1);
    expect((await listMembers(ctx, "SATHI", { q: "100%_" })).total).toBe(0);
    expect((await listMembers(ctx, "KORMI", {})).total).toBe(1);

    const p1 = await listMembers(ctx, "SATHI", { pageSize: 2, page: 1, sort: "code" });
    const p3 = await listMembers(ctx, "SATHI", { pageSize: 2, page: 3, sort: "code" });
    expect(p1.items.map((i) => i.code)).toEqual(["M-00001", "M-00002"]);
    expect(p3.items.map((i) => i.code)).toEqual(["M-00005"]);
    expect(p3.total).toBe(5);

    const counts = await unitCounts(ctx, "SATHI");
    expect(counts.find((c) => c.id === units.w1)!.count).toBe(1);
  });
});

describe("transfers keep effective-dated assignment history", () => {
  it("closes the old assignment the day before and opens a new one", async () => {
    const { ctx, units } = await setup();
    const m = await add(ctx, units.w1, "স্থানান্তরিত");
    const eff = THIS_MONTH > TWO_MONTHS_AGO ? THIS_MONTH : TODAY;
    const after = await transferMember(ctx, m.id, { orgUnitId: units.w3, effectiveDate: eff });
    expect(after.unitPath).toBe("দক্ষিণ থানা / ওয়ার্ড ৩");
    const hist = await getMemberHistory(ctx, m.id);
    expect(hist.memberships[0]!.assignments).toEqual([
      expect.objectContaining({ unitId: units.w1, from: TWO_MONTHS_AGO, to: addDaysISO(eff, -1) }),
      expect.objectContaining({ unitId: units.w3, from: eff, to: null }),
    ]);
    expect((await listMembers(ctx, "SATHI", { unitId: units.north })).total).toBe(0);
    expect((await listMembers(ctx, "SATHI", { unitId: units.south })).total).toBe(1);
  });

  it("same-day correction updates the unit in place", async () => {
    const { ctx, units } = await setup();
    const m = await add(ctx, units.w1, "ভুল ইউনিট", { joiningDate: THIS_MONTH });
    await transferMember(ctx, m.id, { orgUnitId: units.w2, effectiveDate: THIS_MONTH });
    const hist = await getMemberHistory(ctx, m.id);
    expect(hist.memberships[0]!.assignments).toHaveLength(1);
    expect(hist.memberships[0]!.assignments[0]!.unitId).toBe(units.w2);
  });

  it("bulk transfer is all-or-nothing", async () => {
    const { ctx, units } = await setup();
    const a = await add(ctx, units.w1, "ক");
    const b = await add(ctx, units.w1, "খ");
    expect((await bulkTransfer(ctx, { memberIds: [a.id, b.id], orgUnitId: units.w2, effectiveDate: TODAY })).changed).toBe(2);
    const c = await add(ctx, units.w1, "গ");
    const d = await add(ctx, units.w1, "ঘ");
    await deactivateMember(ctx, d.id, { effectiveDate: TODAY });
    expect((await err(bulkTransfer(ctx, { memberIds: [c.id, d.id], orgUnitId: units.w3, effectiveDate: TODAY }))).code).toBe("CONFLICT");
    expect((await getMember(ctx, c.id)).unitId).toBe(units.w1); // rolled back
  });
});

describe("history: earlier months are open, recorded attendance is protected", () => {
  it("allows back-dated transfers across a past session where the person has no attendance", async () => {
    const { ctx, units, accountId } = await setup();
    const m = await add(ctx, units.w1, "পুরনো সাথী");
    await insertSession(accountId, units.root, addDaysISO(LAST_MONTH, 4)); // covers whole tree
    const moved = await transferMember(ctx, m.id, { orgUnitId: units.w3, effectiveDate: LAST_MONTH });
    expect(moved.unitId).toBe(units.w3);
    expect(await db.auditLog.count({ where: { accountId, action: { contains: "transfer" } } })).toBeGreaterThan(0);
  });

  it("allows back-dated new members, deactivations and joining-date changes into earlier months", async () => {
    const { ctx, units, accountId } = await setup();
    const m = await add(ctx, units.w1, "সদস্য");
    await insertSession(accountId, units.north, addDaysISO(LAST_MONTH, 9));
    const n = await add(ctx, units.w2, "নতুন", { joiningDate: LAST_MONTH });
    expect(n.joiningDate).toBe(LAST_MONTH);
    await updateMember(ctx, m.id, { name: "সদস্য", joiningDate: addDaysISO(LAST_MONTH, 15) });
    const d = await deactivateMember(ctx, m.id, { effectiveDate: addDaysISO(LAST_MONTH, 20) });
    expect(d.status).toBe("INACTIVE");
  });

  it("never lets a change contradict recorded attendance (even this month)", async () => {
    const { ctx, units, accountId } = await setup();
    const m = await add(ctx, units.w1, "উপস্থিত", { joiningDate: THIS_MONTH });
    const s = await insertSession(accountId, units.root, TODAY);
    await insertAttendance(s.id, m.id, units.w1);
    const e = await err(transferMember(ctx, m.id, { orgUnitId: units.w2, effectiveDate: TODAY }));
    expect((e.details as { reason: string }).reason).toBe("ATTENDANCE_CONFLICT");
    expect((await err(changeLedger(ctx, m.id, { toLedger: "SODOSSO", effectiveDate: TODAY }))).code).toBe("CONFLICT");
    const att = await db.attendance.findFirstOrThrow({ where: { memberId: m.id } });
    expect(att.orgUnitIdSnapshot).toBe(units.w1);
  });
});

describe("deactivation, reactivation and promotion", () => {
  it("deactivates with an end date and reactivates as a new period of the same person", async () => {
    const { ctx, units } = await setup();
    const m = await add(ctx, units.w1, "বিরতি", { joiningDate: TWO_MONTHS_AGO });
    const d = await deactivateMember(ctx, m.id, { effectiveDate: THIS_MONTH, reason: "স্থানান্তর" });
    expect(d).toMatchObject({ status: "INACTIVE", leftDate: addDaysISO(THIS_MONTH, -1), statusReason: "স্থানান্তর" });
    expect((await listMembers(ctx, "SATHI", {})).total).toBe(0);
    expect((await listMembers(ctx, "SATHI", { status: "INACTIVE" })).total).toBe(1);
    expect((await err(deactivateMember(ctx, m.id, { effectiveDate: TODAY }))).code).toBe("CONFLICT");
    const back = await reactivateMember(ctx, m.id, { orgUnitId: units.w2, joiningDate: TODAY });
    expect(back.code).toBe(m.code);
    expect(back.id).not.toBe(m.id);
    const hist = await getMemberHistory(ctx, back.id);
    expect(hist.memberships.map((x) => x.status)).toEqual(["INACTIVE", "ACTIVE"]);
  });

  it("promotes কর্মী → সাথী → সদস্য keeping one person, one code, full history", async () => {
    const { ctx, units, accountId } = await setup();
    const k = await add(ctx, units.w1, "উন্নীত ব্যক্তি", { joiningDate: TWO_MONTHS_AGO }, "KORMI");
    const s = await insertSession(accountId, units.root, addDaysISO(TWO_MONTHS_AGO, 2), "KORMI");
    await insertAttendance(s.id, k.id, units.w1, "LATE");
    const promoteDate = LAST_MONTH;
    const sathi = await changeLedger(ctx, k.id, { toLedger: "SATHI", effectiveDate: promoteDate, reason: "মানোন্নয়ন" });
    expect(sathi).toMatchObject({ ledgerType: "SATHI", code: k.code, personId: k.personId, unitId: units.w1, joiningDate: promoteDate });
    const sodosso = await changeLedger(ctx, sathi.id, { toLedger: "SODOSSO", effectiveDate: TODAY > promoteDate ? TODAY : THIS_MONTH, orgUnitId: units.north });
    expect(sodosso.unitId).toBe(units.north);
    const hist = await getMemberHistory(ctx, sodosso.id);
    expect(hist.memberships.map((x) => [x.ledgerType, x.status])).toEqual([
      ["KORMI", "PROMOTED"],
      ["SATHI", "PROMOTED"],
      ["SODOSSO", "ACTIVE"],
    ]);
    expect(hist.memberships[0]!.leftDate).toBe(addDaysISO(promoteDate, -1));
    expect(hist.memberships[0]!.attendanceCount).toBe(1);
    // old attendance still belongs to the কর্মী record, unchanged
    const att = await db.attendance.findFirstOrThrow({ where: { sessionId: s.id } });
    expect(att).toMatchObject({ memberId: k.id, status: "LATE", orgUnitIdSnapshot: units.w1 });
    expect(await db.person.count({ where: { accountId } })).toBe(1);
    expect((await listMembers(ctx, "KORMI", {})).total).toBe(0);
    expect((await listMembers(ctx, "KORMI", { status: "PROMOTED" })).total).toBe(1);
  });

  it("database rejects two active memberships or overlapping periods for one person", async () => {
    const { ctx, units, accountId } = await setup();
    const k = await add(ctx, units.w1, "দুইবার", {}, "KORMI");
    await expect(
      db.member.create({ data: { accountId, personId: k.personId, ledgerType: "SATHI", joiningDate: new Date(TODAY) } }),
    ).rejects.toThrow();
  });
});

describe("bulk operations", () => {
  it("bulk add validates every row, flags duplicates and inserts atomically", async () => {
    const { ctx, units } = await setup();
    await add(ctx, units.w1, "পুরনো");
    const bad = await err(
      bulkCreateMembers(ctx, "SATHI", {
        rows: [
          { orgUnitId: units.w1, name: "এক", joiningDate: TWO_MONTHS_AGO },
          { orgUnitId: units.w1, name: "", joiningDate: "bad" },
        ],
      }),
    );
    expect(bad.code).toBe("VALIDATION");
    const rowErrors = (bad.details as { rowErrors: { row: number; field: string }[] }).rowErrors;
    expect(rowErrors.map((e) => `${e.row}:${e.field}`).sort()).toEqual(["2:joiningDate", "2:name"]);

    const rows = [
      { orgUnitId: units.w1, name: "এক", joiningDate: TWO_MONTHS_AGO },
      { orgUnitId: units.w1, name: "পুরনো", joiningDate: TWO_MONTHS_AGO },
      { orgUnitId: units.w2, name: "দুই", mobile: "01900000000", joiningDate: TWO_MONTHS_AGO },
      { orgUnitId: units.w3, name: "তিন", mobile: "01900000000", joiningDate: TWO_MONTHS_AGO },
    ];
    const dup = await err(bulkCreateMembers(ctx, "SATHI", { rows }));
    expect(dup.code).toBe("DUPLICATE");
    const rd = (dup.details as { rowDuplicates: { row: number; inBatch: number[] }[] }).rowDuplicates;
    expect(rd.map((r) => r.row).sort()).toEqual([2, 3, 4]);
    expect((await listMembers(ctx, "SATHI", {})).total).toBe(1); // nothing inserted

    const ok = await bulkCreateMembers(ctx, "SATHI", { rows, allowDuplicateRows: [2, 3, 4] });
    expect(ok.created).toBe(4);
    expect((await listMembers(ctx, "SATHI", {})).total).toBe(5);
  });

  it("bulk edit and bulk deactivate", async () => {
    const { ctx, units } = await setup();
    const a = await add(ctx, units.w1, "ক");
    const b = await add(ctx, units.w2, "খ");
    await bulkUpdate(ctx, { memberIds: [a.id, b.id], set: { department: "সিএসই", series: "২০" } });
    expect((await getMember(ctx, b.id)).department).toBe("সিএসই");
    await bulkUpdate(ctx, { memberIds: [a.id], set: { series: null } });
    expect((await getMember(ctx, a.id)).series).toBeNull();
    expect((await getMember(ctx, a.id)).department).toBe("সিএসই");
    expect((await bulkDeactivate(ctx, { memberIds: [a.id, b.id], effectiveDate: TODAY })).deactivated).toBe(2);
  });
});

describe("account isolation & organisation permissions on every operation", () => {
  it("other accounts' members are invisible and untouchable", async () => {
    const a = await setup();
    const b = await makeAccount({ username: "other" });
    const bm = await add(b.ctx, b.rootUnitId, "অন্যের সাথী");
    const id = bm.id;
    const ops = [
      () => getMember(a.ctx, id),
      () => getMemberHistory(a.ctx, id),
      () => updateMember(a.ctx, id, { name: "হ্যাক" }),
      () => transferMember(a.ctx, id, { orgUnitId: a.units.w1, effectiveDate: TODAY }),
      () => deactivateMember(a.ctx, id, { effectiveDate: TODAY }),
      () => reactivateMember(a.ctx, id, { orgUnitId: a.units.w1, joiningDate: TODAY }),
      () => changeLedger(a.ctx, id, { toLedger: "SODOSSO", effectiveDate: TODAY }),
      () => bulkUpdate(a.ctx, { memberIds: [id], set: { department: "x" } }),
      () => bulkTransfer(a.ctx, { memberIds: [id], orgUnitId: a.units.w1, effectiveDate: TODAY }),
      () => bulkDeactivate(a.ctx, { memberIds: [id], effectiveDate: TODAY }),
    ];
    for (const op of ops) expect((await err(op())).code).toBe("NOT_FOUND");
    // cannot place own member into other account's unit
    const mine = await add(a.ctx, a.units.w1, "আমার");
    expect((await err(transferMember(a.ctx, mine.id, { orgUnitId: b.rootUnitId, effectiveDate: TODAY }))).code).toBe("NOT_FOUND");
    expect((await err(add(a.ctx, b.rootUnitId, "x"))).code).toBe("NOT_FOUND");
    expect((await listMembers(a.ctx, "SATHI", {})).items.some((i) => i.id === id)).toBe(false);
    expect((await err(listMembers(a.ctx, "SATHI", { unitId: b.rootUnitId }))).code).toBe("NOT_FOUND");
    expect((await getMember(b.ctx, id)).name).toBe("অন্যের সাথী");
  });

  it("a thana-scoped admin only manages members inside its subtree", async () => {
    const a = await setup();
    const north = await add(a.ctx, a.units.w1, "উত্তরের");
    const south = await add(a.ctx, a.units.w3, "দক্ষিণের");
    const thanaCtx: LedgerCtx = { ...a.ctx, scopeOrgUnitId: a.units.north, scopeLevel: "THANA" };
    expect((await listMembers(thanaCtx, "SATHI", {})).items.map((i) => i.name)).toEqual(["উত্তরের"]);
    expect((await err(getMember(thanaCtx, south.id))).code).toBe("NOT_FOUND");
    expect((await err(transferMember(thanaCtx, north.id, { orgUnitId: a.units.w3, effectiveDate: TODAY }))).code).toBe("NOT_FOUND");
    expect((await err(add(thanaCtx, a.units.root, "x"))).code).toBe("NOT_FOUND");
    await transferMember(thanaCtx, north.id, { orgUnitId: a.units.w2, effectiveDate: TODAY });
  });

  it("ward-level scope may only use the কর্মী ledger", async () => {
    const a = await setup();
    const wardCtx: LedgerCtx = { ...a.ctx, scopeOrgUnitId: a.units.w1, scopeLevel: "WARD" };
    expect((await err(listMembers(wardCtx, "SATHI", {}))).code).toBe("FORBIDDEN");
    expect((await err(add(wardCtx, a.units.w1, "x"))).code).toBe("FORBIDDEN");
    const k = await add(wardCtx, a.units.w1, "কর্মী", {}, "KORMI");
    expect((await err(changeLedger(wardCtx, k.id, { toLedger: "SATHI", effectiveDate: TODAY }))).code).toBe("FORBIDDEN");
  });
});
