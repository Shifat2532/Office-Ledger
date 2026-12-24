import { describe, expect, it } from "vitest";
import { getDashboard } from "@/server/services/dashboard";
import { createMember, deactivateMember } from "@/server/services/members";
import type { LedgerCtx } from "@/server/services/scope";
import { addDaysISO, monthStartISO, todayISO } from "@/lib/dates";
import { makeAccount, unitByName } from "./helpers";

const TODAY = todayISO();
const OLD = monthStartISO(addDaysISO(monthStartISO(TODAY), -40));

describe("dashboard: total workforce and each ledger's count", () => {
  it("মোট জনশক্তি = সদস্য + সাথী + কর্মী; সেক্রেটারিয়েট / দায়িত্বশীল listed separately; only active people in scope", async () => {
    const a = await makeAccount();
    const w1 = (await unitByName(a.accountId, "ওয়ার্ড ১")).id;
    const w3 = (await unitByName(a.accountId, "ওয়ার্ড ৩")).id;
    const north = (await unitByName(a.accountId, "উত্তর থানা")).id;
    const add = (ledger: "SECRETARIAT" | "DAYITTOSHIL" | "SODOSSO" | "SATHI" | "KORMI", name: string, unit = w1) =>
      createMember(a.ctx, ledger, { orgUnitId: unit, name, joiningDate: OLD });
    await add("SODOSSO", "সদস্য ১");
    await add("SATHI", "সাথী ১");
    await add("SATHI", "সাথী ২", w3);
    await add("KORMI", "কর্মী ১");
    const gone = await add("KORMI", "কর্মী ২");
    await deactivateMember(a.ctx, gone.id, { effectiveDate: TODAY });
    await add("SECRETARIAT", "সেক্রেটারি ১");
    await add("DAYITTOSHIL", "দায়িত্বশীল ১");
    await add("DAYITTOSHIL", "দায়িত্বশীল ২");

    const d = await getDashboard(a.ctx);
    expect(d.ledgers).toEqual(["SECRETARIAT", "DAYITTOSHIL", "SODOSSO", "SATHI", "KORMI"]);
    expect(d.workforce).toEqual({ SECRETARIAT: 1, DAYITTOSHIL: 2, SODOSSO: 1, SATHI: 2, KORMI: 1 });
    expect(d.total).toBe(4);

    const thana: LedgerCtx = { ...a.ctx, scopeOrgUnitId: north, scopeLevel: "THANA" };
    const t = await getDashboard(thana);
    expect(t.workforce.SATHI).toBe(1); // ওয়ার্ড ৩ is in the other থানা
    expect(t.total).toBe(3);
  });
});
