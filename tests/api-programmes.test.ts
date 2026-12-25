import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { POST as loginPOST } from "@/app/api/auth/login/route";
import { GET as progGET, POST as progPOST } from "@/app/api/ledgers/[ledger]/programmes/route";
import { PATCH as progPATCH, DELETE as progDELETE } from "@/app/api/programmes/[id]/route";
import { POST as archivePOST } from "@/app/api/programmes/[id]/archive/route";
import { POST as restorePOST } from "@/app/api/programmes/[id]/restore/route";
import { GET as sessGET, POST as sessPOST } from "@/app/api/ledgers/[ledger]/sessions/route";
import { DELETE as sessDELETE } from "@/app/api/sessions/[id]/route";
import { GET as periodsGET } from "@/app/api/ledgers/[ledger]/periods/route";
import { todayISO } from "@/lib/dates";
import { jsonRequest, makeAccount, noParams, PASSWORD, withParams } from "./helpers";

const get = (url: string, cookie?: string) =>
  new NextRequest(`http://localhost:3000${url}`, { headers: { host: "localhost:3000", ...(cookie ? { cookie } : {}) } });
const L = withParams({ ledger: "sathi" });

describe("programme & session HTTP endpoints", () => {
  it("full lifecycle over HTTP with auth and CSRF checks", async () => {
    await makeAccount();
    expect((await progGET(get("/api/ledgers/sathi/programmes"), L)).status).toBe(401);
    const login = await loginPOST(jsonRequest("/api/auth/login", { username: "radiant", password: PASSWORD }), noParams);
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;

    const c = await progPOST(jsonRequest("/api/ledgers/sathi/programmes", { name: "সাথী বৈঠক" }, { cookie }), L);
    expect(c.status).toBe(201);
    const p = await c.json();
    expect((await progPOST(jsonRequest("/api/ledgers/sathi/programmes", { name: "সাথী বৈঠক" }, { cookie }), L)).status).toBe(409);
    expect((await progPOST(jsonRequest("/api/ledgers/sathi/programmes", { name: "x" }, { cookie, origin: "https://evil.example" }), L)).status).toBe(403);

    const ren = await progPATCH(jsonRequest(`/api/programmes/${p.id}`, { name: "সাথী সভা" }, { cookie, method: "PATCH" }), withParams({ id: p.id }));
    expect((await ren.json()).name).toBe("সাথী সভা");

    const per = await (await periodsGET(get("/api/ledgers/sathi/periods", cookie), L)).json();
    const s = await sessPOST(jsonRequest("/api/ledgers/sathi/sessions", { programmeId: p.id, heldOn: todayISO() }, { cookie }), L);
    expect(s.status).toBe(201);
    const session = await s.json();
    const list = await (await sessGET(get(`/api/ledgers/sathi/sessions?year=${per.current.year}&month=${per.current.month}`, cookie), L)).json();
    expect(list.sessions).toHaveLength(1);
    expect(list.sessions[0].programmeNameAtCreation).toBe("সাথী সভা");

    expect((await progDELETE(jsonRequest(`/api/programmes/${p.id}`, undefined, { cookie, method: "DELETE" }), withParams({ id: p.id }))).status).toBe(409);
    expect((await archivePOST(jsonRequest(`/api/programmes/${p.id}/archive`, {}, { cookie }), withParams({ id: p.id }))).status).toBe(200);
    expect((await (await progGET(get("/api/ledgers/sathi/programmes?status=ARCHIVED", cookie), L)).json()).programmes).toHaveLength(1);
    expect((await restorePOST(jsonRequest(`/api/programmes/${p.id}/restore`, {}, { cookie }), withParams({ id: p.id }))).status).toBe(200);
    expect((await sessDELETE(jsonRequest(`/api/sessions/${session.id}`, undefined, { cookie, method: "DELETE" }), withParams({ id: session.id }))).status).toBe(200);
    expect((await progDELETE(jsonRequest(`/api/programmes/${p.id}`, undefined, { cookie, method: "DELETE" }), withParams({ id: p.id }))).status).toBe(200);
  });
});
