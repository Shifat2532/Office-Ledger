import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { POST as loginPOST } from "@/app/api/auth/login/route";
import { GET as sheetGET } from "@/app/api/sessions/[id]/sheet/route";
import { POST as attPOST } from "@/app/api/sessions/[id]/attendance/route";
import { GET as histGET } from "@/app/api/sessions/[id]/attendance/[memberId]/history/route";
import { GET as monthlyGET } from "@/app/api/ledgers/[ledger]/monthly/route";
import { createMember } from "@/server/services/members";
import { createProgramme } from "@/server/services/programmes";
import { createSession } from "@/server/services/sessions";
import { todayISO } from "@/lib/dates";
import { jsonRequest, makeAccount, noParams, PASSWORD, unitByName, withParams } from "./helpers";

const get = (url: string, cookie?: string) =>
  new NextRequest(`http://localhost:3000${url}`, { headers: { host: "localhost:3000", ...(cookie ? { cookie } : {}) } });

describe("attendance HTTP endpoints", () => {
  it("sheet → save → history → monthly, with auth and CSRF", async () => {
    const a = await makeAccount();
    const w1 = await unitByName(a.accountId, "ওয়ার্ড ১");
    const m = await createMember(a.ctx, "SATHI", { orgUnitId: w1.id, name: "রহিম", joiningDate: "2026-01-01" });
    const p = await createProgramme(a.ctx, "SATHI", { name: "বৈঠক" });
    const s = await createSession(a.ctx, "SATHI", { programmeId: p.id, heldOn: todayISO() });
    const P = withParams({ id: s.id });
    expect((await sheetGET(get(`/api/sessions/${s.id}/sheet`), P)).status).toBe(401);
    const cookie = (await loginPOST(jsonRequest("/api/auth/login", { username: "radiant", password: PASSWORD }), noParams)).headers.get("set-cookie")!.split(";")[0]!;
    const sheet = await (await sheetGET(get(`/api/sessions/${s.id}/sheet`, cookie), P)).json();
    expect(sheet.rows).toHaveLength(1);
    const body = { changes: [{ memberId: m.id, status: "LATE", expectedVersion: null }] };
    expect((await attPOST(jsonRequest(`/api/sessions/${s.id}/attendance`, body, { cookie, origin: "https://evil.example" }), P)).status).toBe(403);
    const saved = await (await attPOST(jsonRequest(`/api/sessions/${s.id}/attendance`, body, { cookie }), P)).json();
    expect(saved.applied[0]).toMatchObject({ memberId: m.id, status: "LATE" });
    expect(typeof saved.applied[0].version).toBe("string");
    const again = await (await attPOST(jsonRequest(`/api/sessions/${s.id}/attendance`, body, { cookie }), P)).json();
    expect(again.conflicts[0]).toMatchObject({ status: "LATE" });
    const hist = await (await histGET(get(`/api/sessions/${s.id}/attendance/${m.id}/history`, cookie), withParams({ id: s.id, memberId: m.id }))).json();
    expect(hist.events).toHaveLength(1);
    const [y, mo] = todayISO().split("-");
    const monthly = await (await monthlyGET(get(`/api/ledgers/sathi/monthly?year=${y}&month=${Number(mo)}`, cookie), withParams({ ledger: "sathi" }))).json();
    expect(monthly.summary).toMatchObject({ workforce: 1, sessions: 1, present: 1, late: 1 });
  });
});
