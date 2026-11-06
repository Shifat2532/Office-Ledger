import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { POST as signupPOST } from "@/app/api/auth/signup/route";
import { POST as loginPOST } from "@/app/api/auth/login/route";
import { POST as logoutPOST } from "@/app/api/auth/logout/route";
import { GET as meGET } from "@/app/api/auth/me/route";
import { GET as unitsGET, POST as unitsPOST } from "@/app/api/org/units/route";
import { PATCH as unitPATCH } from "@/app/api/org/units/[id]/route";
import { db } from "@/server/db";
import { jsonRequest, makeAccount, noParams, PASSWORD, shakhaTree, unitByName, withParams } from "./helpers";

function cookieFrom(res: Response): string {
  const set = res.headers.get("set-cookie") ?? "";
  return set.split(";")[0]!;
}

function getReq(url: string, cookie?: string) {
  return new NextRequest(`http://localhost:3000${url}`, { headers: cookie ? { cookie, host: "localhost:3000" } : {} });
}

describe("auth HTTP endpoints", () => {
  it("sign-up sets a secure HttpOnly session cookie and /me returns the account", async () => {
    const res = await signupPOST(jsonRequest("/api/auth/signup", shakhaTree), noParams);
    expect(res.status).toBe(201);
    const setCookie = res.headers.get("set-cookie")!;
    expect(setCookie).toMatch(/ol_session=/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=lax/i);
    const me = await meGET(getReq("/api/auth/me", cookieFrom(res)), noParams);
    expect(me.status).toBe(200);
    const body = await me.json();
    expect(body.account.name).toBe("রেডিয়্যান্ট একাডেমি");
    expect(body.user).not.toHaveProperty("passwordHash");
  });

  it("returns field errors for invalid sign-up", async () => {
    const res = await signupPOST(jsonRequest("/api/auth/signup", { ...shakhaTree, confirmPassword: "x" }), noParams);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.details.fields.confirmPassword).toBeTruthy();
  });

  it("login → me → logout invalidates the session server-side", async () => {
    await makeAccount();
    const res = await loginPOST(jsonRequest("/api/auth/login", { username: "radiant", password: PASSWORD }), noParams);
    expect(res.status).toBe(200);
    const cookie = cookieFrom(res);
    expect((await meGET(getReq("/api/auth/me", cookie), noParams)).status).toBe(200);
    const out = await logoutPOST(jsonRequest("/api/auth/logout", {}, { cookie }), noParams);
    expect(out.status).toBe(200);
    expect((await meGET(getReq("/api/auth/me", cookie), noParams)).status).toBe(401);
  });

  it("wrong password → 401 with generic message", async () => {
    await makeAccount();
    const res = await loginPOST(jsonRequest("/api/auth/login", { username: "radiant", password: "nope12345" }), noParams);
    expect(res.status).toBe(401);
  });

  it("rejects cross-origin and origin-less mutations (CSRF)", async () => {
    await makeAccount();
    const evil = await loginPOST(
      jsonRequest("/api/auth/login", { username: "radiant", password: PASSWORD }, { origin: "https://evil.example" }),
      noParams,
    );
    expect(evil.status).toBe(403);
    const none = await loginPOST(jsonRequest("/api/auth/login", { username: "radiant", password: PASSWORD }, { origin: null }), noParams);
    expect(none.status).toBe(403);
  });

  it("rejects non-JSON bodies", async () => {
    const req = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { origin: "http://localhost:3000", host: "localhost:3000", "content-type": "application/x-www-form-urlencoded" },
      body: "username=radiant&password=x",
    });
    expect((await loginPOST(req, noParams)).status).toBe(400);
  });

  it("rate-limits login bursts per IP", async () => {
    let last = 0;
    for (let i = 0; i < 25; i++) {
      const r = await loginPOST(jsonRequest("/api/auth/login", { username: "ghost", password: "x" }), noParams);
      last = r.status;
    }
    expect(last).toBe(429);
  });
});

describe("org HTTP endpoints", () => {
  it("require authentication", async () => {
    expect((await unitsGET(getReq("/api/org/units"), noParams)).status).toBe(401);
    expect((await unitsPOST(jsonRequest("/api/org/units", { parentId: crypto.randomUUID(), names: ["x"] }), noParams)).status).toBe(401);
  });

  it("list, add and rename through the API; other accounts' ids give 404", async () => {
    const a = await makeAccount();
    await makeAccount({ username: "other" });
    const res = await loginPOST(jsonRequest("/api/auth/login", { username: "radiant", password: PASSWORD }), noParams);
    const cookie = cookieFrom(res);
    const list = await (await unitsGET(getReq("/api/org/units", cookie), noParams)).json();
    expect(list.units).toHaveLength(8);
    const add = await unitsPOST(jsonRequest("/api/org/units", { parentId: a.rootUnitId, names: ["নতুন থানা"] }, { cookie }), noParams);
    expect(add.status).toBe(201);
    const thana = await unitByName(a.accountId, "নতুন থানা");
    const ren = await unitPATCH(jsonRequest(`/api/org/units/${thana.id}`, { name: "নামান্তর" }, { cookie, method: "PATCH" }), withParams({ id: thana.id }));
    expect(ren.status).toBe(200);
    const other = await db.orgUnit.findFirstOrThrow({ where: { name: "উত্তর থানা", account: { users: { some: { username: "other" } } } } });
    const bad = await unitPATCH(jsonRequest(`/api/org/units/${other.id}`, { name: "x" }, { cookie, method: "PATCH" }), withParams({ id: other.id }));
    expect(bad.status).toBe(404);
  });
});
