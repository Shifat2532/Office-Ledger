import { describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { AppError } from "@/server/errors";
import { addUnits, listUnits, renameUnit, reorderUnits } from "@/server/services/org";
import { createMember, transferMember, unitCounts } from "@/server/services/members";
import { generateReport } from "@/server/reports/generate";
import { todayISO } from "@/lib/dates";
import { makeAccount } from "./helpers";

const TODAY = todayISO();
const FIRST = `${TODAY.slice(0, 8)}01`;

async function err(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e as AppError & { code: string };
  }
  throw new Error("expected an error");
}

/** A new-style account: root only, then flat units per ledger. */
async function flatAccount() {
  const a = await makeAccount({ children: [] });
  const root = a.rootUnitId;
  const add = async (ledgerType: "SODOSSO" | "SATHI" | "KORMI", names: string[]) =>
    (await addUnits(a.ctx, { parentId: root, names, ledgerType })).map((u) => u.id);
  const sodosso = await add("SODOSSO", ["ইউনিট ১", "ইউনিট ২"]);
  const sathi = await add("SATHI", ["ইউনিট ১", "ইউনিট ২", "ইউনিট ৩"]);
  return { a, root, add, sodosso, sathi };
}

describe("flat units per ledger", () => {
  it("each ledger has its own units; the same name may repeat across ledgers but not within one", async () => {
    const { a, add, sodosso, sathi } = await flatAccount();
    expect(sodosso).toHaveLength(2);
    expect(sathi).toHaveLength(3);
    const units = await listUnits(a.ctx);
    expect(units.filter((u) => u.ledgerType === "SATHI").map((u) => u.name)).toEqual(["ইউনিট ১", "ইউনিট ২", "ইউনিট ৩"]);
    expect((await err(add("SATHI", ["ইউনিট ১"]))).code).toBe("CONFLICT");
    expect((await err(add("KORMI", ["ক", "ক"]))).code).toBe("VALIDATION");
    // Rename: free within the ledger, even if another ledger uses the name.
    expect((await err(renameUnit(a.ctx, sathi[0]!, { name: "ইউনিট ২" }))).code).toBe("CONFLICT");
    await renameUnit(a.ctx, sodosso[1]!, { name: "ইউনিট ৩" });
  });

  it("a ledger unit has no sub-units and sits directly under the root (app and database)", async () => {
    const { a, sathi } = await flatAccount();
    expect((await err(addUnits(a.ctx, { parentId: sathi[0]!, names: ["উপ"] }))).code).toBe("VALIDATION");
    const unit = await db.orgUnit.findUniqueOrThrow({ where: { id: sathi[0]! } });
    await expect(db.orgUnit.create({ data: { accountId: a.accountId, parentId: unit.id, level: "WARD", name: "উপ" } })).rejects.toThrow(/sub-units/);
    await expect(db.orgUnit.update({ where: { id: unit.id }, data: { ledgerType: "KORMI" } })).rejects.toThrow(/immutable/);
  });

  it("people can only be placed in their own ledger's units (app and database)", async () => {
    const { a, sodosso, sathi } = await flatAccount();
    // The other ledger's unit is not even in this ledger's list → "not found".
    expect((await err(createMember(a.ctx, "SATHI", { orgUnitId: sodosso[0]!, name: "ভুল খাতা", joiningDate: FIRST }))).code).toBe("NOT_FOUND");
    const m = await createMember(a.ctx, "SATHI", { orgUnitId: sathi[0]!, name: "ঠিক খাতা", joiningDate: FIRST });
    if (TODAY !== FIRST) {
      expect((await err(transferMember(a.ctx, m.id, { orgUnitId: sodosso[0]!, effectiveDate: TODAY }))).code).toBe("VALIDATION");
    }
    await expect(db.memberAssignment.create({ data: { memberId: m.id, orgUnitId: sodosso[0]!, effectiveFrom: new Date("2099-01-01") } })).rejects.toThrow(/another ledger/);
  });

  it("unit lists and reports of a ledger only show that ledger's units", async () => {
    const { a, root, sathi, sodosso } = await flatAccount();
    const ids = (await unitCounts(a.ctx, "SATHI")).map((u) => u.id);
    expect(ids).toEqual([root, ...sathi]);
    expect(ids.some((id) => sodosso.includes(id))).toBe(false);
    await createMember(a.ctx, "SATHI", { orgUnitId: sathi[1]!, name: "সাথী এক", joiningDate: FIRST });
    const rep = (await generateReport(a.ctx, "SATHI", "monthly", "json", { year: TODAY.slice(0, 4), month: String(Number(TODAY.slice(5, 7))) })).body as { units: { id: string }[]; rows: { name: string }[] };
    expect(rep.units.map((u) => u.id).some((id) => sodosso.includes(id))).toBe(false);
    expect(rep.rows.map((r) => r.name)).toEqual(["সাথী এক"]);
  });

  it("units of one ledger can be reordered; partial lists are refused", async () => {
    const { a, sathi } = await flatAccount();
    await reorderUnits(a.ctx, { ledgerType: "SATHI", ids: [sathi[2]!, sathi[0]!, sathi[1]!] });
    expect((await unitCounts(a.ctx, "SATHI")).slice(1).map((u) => u.name)).toEqual(["ইউনিট ৩", "ইউনিট ১", "ইউনিট ২"]);
    expect((await err(reorderUnits(a.ctx, { ledgerType: "SATHI", ids: [sathi[0]!] }))).code).toBe("CONFLICT");
    expect(await db.auditLog.count({ where: { accountId: a.accountId, action: "org.reorder" } })).toBe(1);
  });

  it("older shared units keep their rule: no two with the same name under one parent", async () => {
    const a = await makeAccount();
    const north = await db.orgUnit.findFirstOrThrow({ where: { accountId: a.accountId, name: "উত্তর থানা" } });
    expect((await err(addUnits(a.ctx, { parentId: north.id, names: ["ওয়ার্ড ১"] }))).code).toBe("CONFLICT");
    await expect(db.orgUnit.create({ data: { accountId: a.accountId, parentId: north.id, level: "WARD", name: "ওয়ার্ড ১" } })).rejects.toThrow();
  });
});
