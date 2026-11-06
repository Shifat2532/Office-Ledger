import { describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { addUnits, archiveUnit, deleteUnit, getUnitImpact, listUnits, renameUnit, restoreUnit } from "@/server/services/org";
import { AppError } from "@/server/errors";
import type { ScopeCtx } from "@/server/services/scope";
import { insertMember, makeAccount, unitByName } from "./helpers";

const err = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as AppError;
  }
  throw new Error("expected rejection");
};

describe("organisation hierarchy management", () => {
  it("lists the scope subtree with the root first-class", async () => {
    const { ctx } = await makeAccount();
    const units = await listUnits(ctx);
    expect(units).toHaveLength(8);
    expect(units.filter((u) => u.parentId === null)).toHaveLength(1);
  });

  it("adds multiple child units at the correct level", async () => {
    const { ctx, accountId } = await makeAccount();
    const ward = await unitByName(accountId, "ওয়ার্ড ২");
    const created = await addUnits(ctx, { parentId: ward.id, names: ["নতুন উপশাখা ১", "নতুন উপশাখা ২"] });
    expect(created.map((c) => c.level)).toEqual(["UPOSHAKHA", "UPOSHAKHA"]);
    expect(await db.orgUnitClosure.count({ where: { descendantId: created[0]!.id } })).toBe(4);
  });

  it("refuses children under উপশাখা and duplicate sibling names", async () => {
    const { ctx, accountId } = await makeAccount();
    const upo = await unitByName(accountId, "উপশাখা ক");
    expect((await err(addUnits(ctx, { parentId: upo.id, names: ["x"] }))).code).toBe("VALIDATION");
    const ward = await unitByName(accountId, "ওয়ার্ড ১");
    expect((await err(addUnits(ctx, { parentId: ward.id, names: ["উপশাখা খ"] }))).code).toBe("CONFLICT");
    expect((await err(addUnits(ctx, { parentId: ward.id, names: ["a", "A"] }))).code).toBe("VALIDATION");
  });

  it("renames units; renaming the root renames the account", async () => {
    const { ctx, accountId, rootUnitId } = await makeAccount();
    const thana = await unitByName(accountId, "উত্তর থানা");
    await renameUnit(ctx, thana.id, { name: "  পূর্ব   থানা " });
    expect((await db.orgUnit.findUniqueOrThrow({ where: { id: thana.id } })).name).toBe("পূর্ব থানা");
    expect((await err(renameUnit(ctx, thana.id, { name: "দক্ষিণ থানা" }))).code).toBe("CONFLICT");
    await renameUnit(ctx, rootUnitId, { name: "নতুন শাখা" });
    expect((await db.account.findUniqueOrThrow({ where: { id: accountId } })).name).toBe("নতুন শাখা");
    const log = await db.auditLog.findFirstOrThrow({ where: { action: "org.rename", entityId: thana.id } });
    expect(log.before).toEqual({ name: "উত্তর থানা" });
  });

  it("deletes an empty subtree permanently", async () => {
    const { ctx, accountId } = await makeAccount();
    const ward = await unitByName(accountId, "ওয়ার্ড ১");
    expect((await deleteUnit(ctx, ward.id)).deleted).toBe(3);
    expect(await db.orgUnit.count({ where: { accountId } })).toBe(5);
    expect(await db.auditLog.count({ where: { action: "org.delete" } })).toBe(1);
  });

  it("blocks deletion when the subtree has workforce data and reports the impact", async () => {
    const { ctx, accountId } = await makeAccount();
    const thana = await unitByName(accountId, "উত্তর থানা");
    const upo = await unitByName(accountId, "উপশাখা ক");
    await insertMember(accountId, upo.id);
    const impact = await getUnitImpact(ctx, thana.id);
    expect(impact).toMatchObject({ descendantUnits: 4, activeMembers: 1, assignmentRecords: 1, hasData: true });
    const e = await err(deleteUnit(ctx, thana.id));
    expect(e.code).toBe("CONFLICT");
    expect(await db.orgUnit.count({ where: { accountId } })).toBe(8);
  });

  it("archives a subtree without touching its historical data, and restores it", async () => {
    const { ctx, accountId } = await makeAccount();
    const thana = await unitByName(accountId, "উত্তর থানা");
    const upo = await unitByName(accountId, "উপশাখা ক");
    const m = await insertMember(accountId, upo.id);
    expect((await archiveUnit(ctx, thana.id)).archived).toBe(5);
    expect(await listUnits(ctx)).toHaveLength(3);
    expect(await listUnits(ctx, { includeArchived: true })).toHaveLength(8);
    // data intact
    expect(await db.member.count({ where: { id: m.id } })).toBe(1);
    expect(await db.memberAssignment.count({ where: { memberId: m.id, orgUnitId: upo.id } })).toBe(1);
    // cannot add beneath archived units
    expect((await err(addUnits(ctx, { parentId: thana.id, names: ["x"] }))).code).toBe("CONFLICT");
    // name is free while archived; restoring then conflicts
    const root = (await listUnits(ctx)).find((u) => u.parentId === null)!;
    await addUnits(ctx, { parentId: root.id, names: ["উত্তর থানা"] });
    expect((await err(restoreUnit(ctx, thana.id))).code).toBe("CONFLICT");
    const replacement = (await listUnits(ctx)).find((u) => u.name === "উত্তর থানা")!;
    await renameUnit(ctx, replacement.id, { name: "অন্য থানা" });
    expect((await restoreUnit(ctx, thana.id)).restored).toBe(5);
    expect(await listUnits(ctx)).toHaveLength(9);
  });

  it("restore keeps sub-units that were archived separately earlier", async () => {
    const { ctx, accountId } = await makeAccount();
    const thana = await unitByName(accountId, "উত্তর থানা");
    const w2 = await unitByName(accountId, "ওয়ার্ড ২");
    await archiveUnit(ctx, w2.id);
    await new Promise((r) => setTimeout(r, 5));
    await archiveUnit(ctx, thana.id);
    await restoreUnit(ctx, thana.id);
    expect((await db.orgUnit.findUniqueOrThrow({ where: { id: w2.id } })).archivedAt).not.toBeNull();
    expect((await db.orgUnit.findUniqueOrThrow({ where: { id: thana.id } })).archivedAt).toBeNull();
  });

  it("never archives or deletes the root", async () => {
    const { ctx, rootUnitId } = await makeAccount();
    expect((await err(archiveUnit(ctx, rootUnitId))).code).toBe("FORBIDDEN");
    expect((await err(deleteUnit(ctx, rootUnitId))).code).toBe("FORBIDDEN");
  });
});

describe("permissions & tenant isolation", () => {
  it("one account cannot see or modify another account's units", async () => {
    const a = await makeAccount();
    const b = await makeAccount({ username: "other", rootName: "অন্য শাখা" });
    const bThana = await unitByName(b.accountId, "উত্তর থানা");
    expect((await listUnits(a.ctx)).some((u) => u.id === bThana.id)).toBe(false);
    for (const op of [
      () => renameUnit(a.ctx, bThana.id, { name: "hacked" }),
      () => addUnits(a.ctx, { parentId: bThana.id, names: ["x"] }),
      () => archiveUnit(a.ctx, bThana.id),
      () => deleteUnit(a.ctx, bThana.id),
      () => getUnitImpact(a.ctx, bThana.id),
      () => restoreUnit(a.ctx, bThana.id),
    ]) {
      expect((await err(op())).code).toBe("NOT_FOUND");
    }
    expect((await db.orgUnit.findUniqueOrThrow({ where: { id: bThana.id } })).name).toBe("উত্তর থানা");
  });

  it("a scoped (thana) admin only reaches its own subtree", async () => {
    const a = await makeAccount();
    const north = await unitByName(a.accountId, "উত্তর থানা");
    const south = await unitByName(a.accountId, "দক্ষিণ থানা");
    const thanaCtx: ScopeCtx = { ...a.ctx, scopeOrgUnitId: north.id };
    const visible = await listUnits(thanaCtx);
    expect(visible.map((u) => u.name).sort()).toEqual(["উত্তর থানা", "উপশাখা ক", "উপশাখা খ", "ওয়ার্ড ১", "ওয়ার্ড ২"].sort());
    expect(visible.find((u) => u.id === north.id)!.parentId).toBeNull();
    expect((await err(renameUnit(thanaCtx, south.id, { name: "x" }))).code).toBe("NOT_FOUND");
    expect((await err(renameUnit(thanaCtx, a.rootUnitId, { name: "x" }))).code).toBe("NOT_FOUND");
    expect((await err(archiveUnit(thanaCtx, north.id))).code).toBe("FORBIDDEN");
    const w1 = await unitByName(a.accountId, "ওয়ার্ড ১");
    await renameUnit(thanaCtx, w1.id, { name: "ওয়ার্ড এক" });
  });

  it("rejects malformed ids as not found", async () => {
    const a = await makeAccount();
    expect((await err(renameUnit(a.ctx, "not-a-uuid'; drop table", { name: "x" }))).code).toBe("NOT_FOUND");
  });
});

describe("database-level integrity (defence in depth)", () => {
  it("trigger rejects wrong levels, cross-account parents and parent changes", async () => {
    const a = await makeAccount();
    const b = await makeAccount({ username: "other" });
    const thana = await unitByName(a.accountId, "উত্তর থানা");
    await expect(
      db.orgUnit.create({ data: { accountId: a.accountId, parentId: thana.id, level: "UPOSHAKHA", name: "bad" } }),
    ).rejects.toThrow(/invalid level/);
    await expect(
      db.orgUnit.create({ data: { accountId: b.accountId, parentId: thana.id, level: "WARD", name: "bad" } }),
    ).rejects.toThrow(/another account/);
    const south = await unitByName(a.accountId, "দক্ষিণ থানা");
    const w3 = await unitByName(a.accountId, "ওয়ার্ড ৩");
    await expect(db.orgUnit.update({ where: { id: w3.id }, data: { parentId: thana.id } })).rejects.toThrow(/immutable/);
    expect((await db.orgUnit.findUniqueOrThrow({ where: { id: w3.id } })).parentId).toBe(south.id);
  });

  it("allows only one root per account and unique active sibling names", async () => {
    const a = await makeAccount();
    await expect(db.orgUnit.create({ data: { accountId: a.accountId, level: "SHAKHA", name: "2nd root" } })).rejects.toThrow();
    await expect(
      db.orgUnit.create({ data: { accountId: a.accountId, parentId: a.rootUnitId, level: "THANA", name: "উত্তর থানা " } }),
    ).rejects.toThrow();
  });

  it("rejects overlapping assignment periods for one member", async () => {
    const a = await makeAccount();
    const w1 = await unitByName(a.accountId, "ওয়ার্ড ১");
    const w2 = await unitByName(a.accountId, "ওয়ার্ড ২");
    const m = await insertMember(a.accountId, w1.id); // open-ended from 2026-01-01
    await expect(
      db.memberAssignment.create({ data: { memberId: m.id, orgUnitId: w2.id, effectiveFrom: new Date("2026-05-01") } }),
    ).rejects.toThrow();
    await db.memberAssignment.updateMany({ where: { memberId: m.id }, data: { effectiveTo: new Date("2026-04-30") } });
    await db.memberAssignment.create({ data: { memberId: m.id, orgUnitId: w2.id, effectiveFrom: new Date("2026-05-01") } });
    expect(await db.memberAssignment.count({ where: { memberId: m.id } })).toBe(2);
  });

  it("prevents duplicate attendance for the same member in a session", async () => {
    const a = await makeAccount();
    const w1 = await unitByName(a.accountId, "ওয়ার্ড ১");
    const m = await insertMember(a.accountId, w1.id);
    const p = await db.programme.create({ data: { accountId: a.accountId, ledgerType: "SATHI", name: "সাথী বৈঠক", orgUnitId: a.rootUnitId } });
    const s = await db.programmeSession.create({
      data: { accountId: a.accountId, programmeId: p.id, ledgerType: "SATHI", orgUnitId: a.rootUnitId, heldOn: new Date("2026-09-05") },
    });
    await db.attendance.create({ data: { sessionId: s.id, memberId: m.id, status: "PRESENT", orgUnitIdSnapshot: w1.id } });
    await expect(
      db.attendance.create({ data: { sessionId: s.id, memberId: m.id, status: "LATE", orgUnitIdSnapshot: w1.id } }),
    ).rejects.toThrow();
  });
});
