import { describe, expect, it } from "vitest";
import { addUnits } from "@/server/services/org";
import { bulkCreateMembers, createMember, listMembers } from "@/server/services/members";
import { generateReport } from "@/server/reports/generate";
import { addDaysISO, monthStartISO, todayISO } from "@/lib/dates";
import { makeAccount } from "./helpers";

const TODAY = todayISO();
const FIRST = monthStartISO(TODAY);
const PREV = monthStartISO(addDaysISO(FIRST, -1));
const ym = (iso: string) => ({ year: iso.slice(0, 4), month: String(Number(iso.slice(5, 7))) });

describe("name + unit only; counted from the month they are added in", () => {
  it("without a date, joining = 1st of the current month; previous month does not list them", async () => {
    const a = await makeAccount({ children: [] });
    const [unit] = await addUnits(a.ctx, { parentId: a.rootUnitId, names: ["ইউনিট ১"], ledgerType: "SATHI" });
    const m = await createMember(a.ctx, "SATHI", { orgUnitId: unit!.id, name: "নতুন সাথী" });
    expect(m.joiningDate).toBe(FIRST);
    expect(m.mobile).toBeNull();
    const r = await bulkCreateMembers(a.ctx, "SATHI", { rows: [{ orgUnitId: unit!.id, name: "আরেকজন" }, { orgUnitId: unit!.id, name: "তৃতীয়", joiningDate: "" }] });
    expect(r.created).toBe(2);
    const list = (await listMembers(a.ctx, "SATHI", { status: "ACTIVE" })).items;
    expect(list.map((x) => x.joiningDate)).toEqual([FIRST, FIRST, FIRST]);
    const cur = (await generateReport(a.ctx, "SATHI", "monthly", "json", ym(FIRST))).body as { rows: unknown[] };
    const prev = (await generateReport(a.ctx, "SATHI", "monthly", "json", ym(PREV))).body as { rows: unknown[] };
    expect(cur.rows).toHaveLength(3);
    expect(prev.rows).toHaveLength(0);
  });

  it("an explicit date is still accepted (API, Excel import)", async () => {
    const a = await makeAccount({ children: [] });
    const m = await createMember(a.ctx, "SATHI", { orgUnitId: a.rootUnitId, name: "তারিখসহ", joiningDate: TODAY });
    expect(m.joiningDate).toBe(TODAY);
  });
});
