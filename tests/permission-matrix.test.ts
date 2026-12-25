/**
 * Security regression: every API route, called over HTTP with real session
 * cookies, by (a) a THANA-scoped admin and (b) a user of another account,
 * against resources they must not reach. Also CSRF on every mutating route,
 * SQL-injection-style inputs and tampered session cookies.
 */
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import ExcelJS from "exceljs";
import { db } from "@/server/db";
import { hashPassword } from "@/server/auth/password";
import { createMember } from "@/server/services/members";
import { createProgramme } from "@/server/services/programmes";
import { createSession } from "@/server/services/sessions";
import { addNote } from "@/server/services/notes";
import { createImportPreview } from "@/server/services/excel";
import type { LedgerCtx } from "@/server/services/scope";
import { todayISO } from "@/lib/dates";
import { makeAccount, PASSWORD, unitByName } from "./helpers";

import * as login from "@/app/api/auth/login/route";
import * as me from "@/app/api/auth/me/route";
import * as password from "@/app/api/auth/password/route";
import * as orgUnits from "@/app/api/org/units/route";
import * as orgUnit from "@/app/api/org/units/[id]/route";
import * as orgImpact from "@/app/api/org/units/[id]/impact/route";
import * as orgArchive from "@/app/api/org/units/[id]/archive/route";
import * as orgRestore from "@/app/api/org/units/[id]/restore/route";
import * as members from "@/app/api/ledgers/[ledger]/members/route";
import * as membersBulk from "@/app/api/ledgers/[ledger]/members/bulk/route";
import * as dupCheck from "@/app/api/ledgers/[ledger]/members/duplicates/route";
import * as ledgerUnits from "@/app/api/ledgers/[ledger]/units/route";
import * as exportRoute from "@/app/api/ledgers/[ledger]/export/route";
import * as member from "@/app/api/members/[id]/route";
import * as memberHistory from "@/app/api/members/[id]/history/route";
import * as memberTransfer from "@/app/api/members/[id]/transfer/route";
import * as memberDeactivate from "@/app/api/members/[id]/deactivate/route";
import * as memberReactivate from "@/app/api/members/[id]/reactivate/route";
import * as memberLedger from "@/app/api/members/[id]/change-ledger/route";
import * as bulkUpdate from "@/app/api/members/bulk/update/route";
import * as bulkTransfer from "@/app/api/members/bulk/transfer/route";
import * as bulkDeactivate from "@/app/api/members/bulk/deactivate/route";
import * as importConfirm from "@/app/api/imports/[id]/confirm/route";
import * as importCancel from "@/app/api/imports/[id]/cancel/route";
import * as programmes from "@/app/api/ledgers/[ledger]/programmes/route";
import * as programmeReorder from "@/app/api/ledgers/[ledger]/programmes/reorder/route";
import * as programme from "@/app/api/programmes/[id]/route";
import * as programmeArchive from "@/app/api/programmes/[id]/archive/route";
import * as programmeRestore from "@/app/api/programmes/[id]/restore/route";
import * as sessions from "@/app/api/ledgers/[ledger]/sessions/route";
import * as session from "@/app/api/sessions/[id]/route";
import * as sheet from "@/app/api/sessions/[id]/sheet/route";
import * as attendance from "@/app/api/sessions/[id]/attendance/route";
import * as cellHistory from "@/app/api/sessions/[id]/attendance/[memberId]/history/route";
import * as reports from "@/app/api/ledgers/[ledger]/reports/[kind]/route";
import * as notes from "@/app/api/ledgers/[ledger]/report-notes/route";
import * as note from "@/app/api/report-notes/[id]/route";

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const TODAY = todayISO();
const Y = TODAY.slice(0, 4);
const M = String(Number(TODAY.slice(5, 7)));
const ORIGIN = "http://localhost:3000";

function req(method: string, url: string, opts: { cookie?: string; body?: unknown; origin?: string | null } = {}) {
  const headers: Record<string, string> = { host: "localhost:3000" };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (method !== "GET") {
    headers["content-type"] = "application/json";
    if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
  }
  return new NextRequest(`${ORIGIN}${url}`, { method, headers, body: method === "GET" || opts.body === undefined ? undefined : JSON.stringify(opts.body) });
}
const call = (h: unknown, method: string, url: string, params: Record<string, string>, opts: Parameters<typeof req>[2] = {}) =>
  (h as Handler)(req(method, url, opts), { params: Promise.resolve(params) });

/** Denied = 403/404, or a per-row 400 whose reason is "not found" (bulk create). */
async function denied(res: Response) {
  if (res.status === 403 || res.status === 404) return true;
  if (res.status !== 400) return false;
  const j = await res.json().catch(() => ({}));
  return JSON.stringify(j).includes("পাওয়া যায়নি");
}

async function cookieFor(username: string) {
  const res = await login.POST(req("POST", "/api/auth/login", { body: { username, password: PASSWORD } }), { params: Promise.resolve({}) });
  expect(res.status).toBe(200);
  return res.headers.get("set-cookie")!.split(";")[0]!;
}

async function world() {
  const a = await makeAccount();
  const u = {
    north: (await unitByName(a.accountId, "উত্তর থানা")).id,
    south: (await unitByName(a.accountId, "দক্ষিণ থানা")).id,
    w1: (await unitByName(a.accountId, "ওয়ার্ড ১")).id,
    w3: (await unitByName(a.accountId, "ওয়ার্ড ৩")).id,
  };
  const southCtx: LedgerCtx = { ...a.ctx, scopeOrgUnitId: u.south, scopeLevel: "THANA" };
  // Thana admin (no UI yet — Phase 7), created directly with a real password.
  await db.user.create({
    data: { accountId: a.accountId, username: "north_admin", passwordHash: await hashPassword(PASSWORD), role: "UNIT_ADMIN", scopeOrgUnitId: u.north },
  });
  const b = await makeAccount({ username: "other", rootName: "অন্য শাখা" });

  const southMember = await createMember(a.ctx, "SATHI", { orgUnitId: u.w3, name: "দক্ষিণের সাথী", mobile: "01700000001", joiningDate: TODAY });
  const northMember = await createMember(a.ctx, "SATHI", { orgUnitId: u.w1, name: "উত্তরের সাথী", joiningDate: TODAY });
  const southProg = await createProgramme(southCtx, "SATHI", { name: "দক্ষিণের প্রোগ্রাম" });
  const southSession = await createSession(southCtx, "SATHI", { programmeId: southProg.id, heldOn: TODAY });
  const southNote = await addNote(southCtx, "SATHI", { year: Number(Y), month: Number(M), kind: "KORMOSUCHI", content: "দক্ষিণের গোপন নোট" });
  const ownerNote = await addNote(a.ctx, "SATHI", { year: Number(Y), month: Number(M), kind: "PORAMORSHO", content: "শাখার নোট" });
  const shakhaProg = await createProgramme(a.ctx, "SATHI", { name: "শাখা বৈঠক" });
  const shakhaSession = await createSession(a.ctx, "SATHI", { programmeId: shakhaProg.id, heldOn: TODAY });
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("জনশক্তি");
  ws.addRow(["নাম *", "সাংগঠনিক ইউনিট *", "যোগদানের তারিখ *"]);
  ws.addRow(["নতুন", "দক্ষিণ থানা / ওয়ার্ড ৩", TODAY]);
  const ownerBatch = await createImportPreview(a.ctx, "SATHI", Buffer.from(await wb.xlsx.writeBuffer()), "x.xlsx");

  const snapshot = async () =>
    JSON.stringify(
      await Promise.all([
        db.orgUnit.findMany({ orderBy: { id: "asc" } }),
        db.member.findMany({ orderBy: { id: "asc" } }),
        db.person.findMany({ orderBy: { id: "asc" } }),
        db.memberAssignment.findMany({ orderBy: { id: "asc" } }),
        db.programme.findMany({ orderBy: { id: "asc" } }),
        db.programmeSession.findMany({ orderBy: { id: "asc" } }),
        db.attendance.findMany({ orderBy: { id: "asc" } }),
        db.note.findMany({ orderBy: { id: "asc" } }),
        db.importBatch.findMany({ orderBy: { id: "asc" } }),
      ]),
      (_k, v) => (typeof v === "bigint" ? v.toString() : v),
    );

  return { a, b, u, southMember, northMember, southProg, southSession, southNote, ownerNote, shakhaProg, shakhaSession, ownerBatch, snapshot };
}

/** Requests that touch one specific foreign resource (by id in path or body). */
function forbiddenCalls(w: Awaited<ReturnType<typeof world>>, target: { unit: string; member: string; programme: string; session: string; note: string; batch: string; memberForCell: string }) {
  const L = { ledger: "sathi" };
  const id = (v: string) => ({ id: v });
  const body = {
    transfer: { orgUnitId: target.unit, effectiveDate: TODAY },
  };
  return [
    ["unit rename", orgUnit.PATCH, "PATCH", `/api/org/units/${target.unit}`, id(target.unit), { name: "হ্যাক" }],
    ["unit delete", orgUnit.DELETE, "DELETE", `/api/org/units/${target.unit}`, id(target.unit), undefined],
    ["unit impact", orgImpact.GET, "GET", `/api/org/units/${target.unit}/impact`, id(target.unit), undefined],
    ["unit archive", orgArchive.POST, "POST", `/api/org/units/${target.unit}/archive`, id(target.unit), {}],
    ["unit restore", orgRestore.POST, "POST", `/api/org/units/${target.unit}/restore`, id(target.unit), {}],
    ["add child unit", orgUnits.POST, "POST", "/api/org/units", {}, { parentId: target.unit, names: ["হ্যাক"] }],
    ["member get", member.GET, "GET", `/api/members/${target.member}`, id(target.member), undefined],
    ["member edit", member.PATCH, "PATCH", `/api/members/${target.member}`, id(target.member), { name: "হ্যাক" }],
    ["member history", memberHistory.GET, "GET", `/api/members/${target.member}/history`, id(target.member), undefined],
    ["member transfer", memberTransfer.POST, "POST", `/api/members/${target.member}/transfer`, id(target.member), body.transfer],
    ["member deactivate", memberDeactivate.POST, "POST", `/api/members/${target.member}/deactivate`, id(target.member), { effectiveDate: TODAY }],
    ["member reactivate", memberReactivate.POST, "POST", `/api/members/${target.member}/reactivate`, id(target.member), { orgUnitId: target.unit, joiningDate: TODAY }],
    ["member change ledger", memberLedger.POST, "POST", `/api/members/${target.member}/change-ledger`, id(target.member), { toLedger: "SODOSSO", effectiveDate: TODAY }],
    ["bulk update", bulkUpdate.POST, "POST", "/api/members/bulk/update", {}, { memberIds: [target.member], set: { series: "x" } }],
    ["bulk transfer", bulkTransfer.POST, "POST", "/api/members/bulk/transfer", {}, { memberIds: [target.member], orgUnitId: target.unit, effectiveDate: TODAY }],
    ["bulk deactivate", bulkDeactivate.POST, "POST", "/api/members/bulk/deactivate", {}, { memberIds: [target.member], effectiveDate: TODAY }],
    ["create member in foreign unit", members.POST, "POST", "/api/ledgers/sathi/members", L, { orgUnitId: target.unit, name: "হ্যাক", joiningDate: TODAY }],
    ["bulk create in foreign unit", membersBulk.POST, "POST", "/api/ledgers/sathi/members/bulk", L, { rows: [{ orgUnitId: target.unit, name: "হ্যাক", joiningDate: TODAY }] }],
    ["list filtered by foreign unit", members.GET, "GET", `/api/ledgers/sathi/members?unitId=${target.unit}`, L, undefined],
    ["export filtered by foreign unit", exportRoute.GET, "GET", `/api/ledgers/sathi/export?unitId=${target.unit}`, L, undefined],
    ["import confirm", importConfirm.POST, "POST", `/api/imports/${target.batch}/confirm`, id(target.batch), {}],
    ["import cancel", importCancel.POST, "POST", `/api/imports/${target.batch}/cancel`, id(target.batch), {}],
    ["programme edit", programme.PATCH, "PATCH", `/api/programmes/${target.programme}`, id(target.programme), { name: "হ্যাক" }],
    ["programme delete", programme.DELETE, "DELETE", `/api/programmes/${target.programme}`, id(target.programme), undefined],
    ["programme archive", programmeArchive.POST, "POST", `/api/programmes/${target.programme}/archive`, id(target.programme), {}],
    ["programme restore", programmeRestore.POST, "POST", `/api/programmes/${target.programme}/restore`, id(target.programme), {}],
    ["programme reorder", programmeReorder.POST, "POST", "/api/ledgers/sathi/programmes/reorder", L, { ids: [target.programme] }],
    ["session with foreign programme", sessions.POST, "POST", "/api/ledgers/sathi/sessions", L, { programmeId: target.programme, heldOn: TODAY, orgUnitId: target.unit }],
    ["session edit", session.PATCH, "PATCH", `/api/sessions/${target.session}`, id(target.session), { title: "হ্যাক" }],
    ["session delete", session.DELETE, "DELETE", `/api/sessions/${target.session}`, id(target.session), undefined],
    ["session sheet", sheet.GET, "GET", `/api/sessions/${target.session}/sheet`, id(target.session), undefined],
    ["mark attendance", attendance.POST, "POST", `/api/sessions/${target.session}/attendance`, id(target.session), { changes: [{ memberId: target.memberForCell, status: "PRESENT", expectedVersion: null }] }],
    ["cell history", cellHistory.GET, "GET", `/api/sessions/${target.session}/attendance/${target.memberForCell}/history`, { id: target.session, memberId: target.memberForCell }, undefined],
    ["report: foreign unit filter", reports.GET, "GET", `/api/ledgers/sathi/reports/monthly?year=${Y}&month=${M}&unitId=${target.unit}`, { ledger: "sathi", kind: "monthly" }, undefined],
    ["report: foreign programme filter", reports.GET, "GET", `/api/ledgers/sathi/reports/monthly?year=${Y}&month=${M}&programmeId=${target.programme}`, { ledger: "sathi", kind: "monthly" }, undefined],
    ["note edit", note.PATCH, "PATCH", `/api/report-notes/${target.note}`, id(target.note), { content: "হ্যাক" }],
    ["note delete", note.DELETE, "DELETE", `/api/report-notes/${target.note}`, id(target.note), undefined],
  ] as const;
}

describe("permission matrix over HTTP", () => {
  it("a THANA admin cannot read or change anything outside its subtree", async () => {
    const w = await world();
    const cookie = await cookieFor("north_admin");
    const before = await w.snapshot();
    const calls = forbiddenCalls(w, {
      unit: w.u.south,
      member: w.southMember.id,
      programme: w.southProg.id,
      session: w.southSession.id,
      note: w.southNote.id,
      batch: w.ownerBatch.batchId,
      memberForCell: w.southMember.id,
    });
    const failures: string[] = [];
    for (const [label, h, method, url, params, body] of calls) {
      const res = await call(h, method, url, params, { cookie, body });
      if (!(await denied(res))) failures.push(`${label}: ${res.status}`);
    }
    expect(failures).toEqual([]);
    // the shakha's own note is also not editable by the thana
    expect((await call(note.PATCH, "PATCH", `/api/report-notes/${w.ownerNote.id}`, { id: w.ownerNote.id }, { cookie, body: { content: "x" } })).status).toBe(404);
    // the root unit and the shakha session can't be changed either
    expect((await call(orgUnit.PATCH, "PATCH", `/api/org/units/${w.a.rootUnitId}`, { id: w.a.rootUnitId }, { cookie, body: { name: "x" } })).status).toBe(404);
    expect((await call(session.PATCH, "PATCH", `/api/sessions/${w.shakhaSession.id}`, { id: w.shakhaSession.id }, { cookie, body: { title: "x" } })).status).toBe(403);
    expect(await w.snapshot()).toBe(before);
  });

  it("list endpoints and exports only contain the thana's own data", async () => {
    const w = await world();
    const cookie = await cookieFor("north_admin");
    const L = { ledger: "sathi" };
    const meRes = await (await call(me.GET, "GET", "/api/auth/me", {}, { cookie })).json();
    expect(meRes.scope.level).toBe("THANA");
    const list = await (await call(members.GET, "GET", "/api/ledgers/sathi/members?status=ALL", L, { cookie })).json();
    expect(list.items.map((m: { name: string }) => m.name)).toEqual(["উত্তরের সাথী"]);
    const units = await (await call(orgUnits.GET, "GET", "/api/org/units?archived=1", {}, { cookie })).json();
    expect(units.units.some((x: { id: string }) => x.id === w.u.south || x.id === w.a.rootUnitId)).toBe(false);
    const lu = await (await call(ledgerUnits.GET, "GET", "/api/ledgers/sathi/units", L, { cookie })).json();
    expect(lu.units.some((x: { id: string }) => x.id === w.u.south)).toBe(false);
    const progs = await (await call(programmes.GET, "GET", "/api/ledgers/sathi/programmes?status=ALL", L, { cookie })).json();
    expect(progs.programmes.map((p: { name: string }) => p.name)).toEqual(["শাখা বৈঠক"]);
    const sess = await (await call(sessions.GET, "GET", `/api/ledgers/sathi/sessions?year=${Y}&month=${M}`, L, { cookie })).json();
    expect(sess.sessions.map((s: { id: string }) => s.id)).toEqual([w.shakhaSession.id]);
    const sh = await (await call(sheet.GET, "GET", `/api/sessions/${w.shakhaSession.id}/sheet`, { id: w.shakhaSession.id }, { cookie })).json();
    expect(sh.rows.map((r: { name: string }) => r.name)).toEqual(["উত্তরের সাথী"]);
    const rep = await (await call(reports.GET, "GET", `/api/ledgers/sathi/reports/monthly?year=${Y}&month=${M}`, { ledger: "sathi", kind: "monthly" }, { cookie })).json();
    expect(rep.rows.map((r: { name: string }) => r.name)).toEqual(["উত্তরের সাথী"]);
    expect(JSON.stringify(rep)).not.toContain("দক্ষিণের গোপন নোট");
    const ns = await (await call(notes.GET, "GET", `/api/ledgers/sathi/report-notes?year=${Y}&month=${M}`, L, { cookie })).json();
    expect(JSON.stringify(ns)).not.toContain("দক্ষিণ");
    const html = await (await call(reports.GET, "GET", `/api/ledgers/sathi/reports/monthly?year=${Y}&month=${M}&format=html`, { ledger: "sathi", kind: "monthly" }, { cookie })).text();
    expect(html).not.toContain("দক্ষিণের সাথী");
    const xbuf = await (await call(exportRoute.GET, "GET", "/api/ledgers/sathi/export?status=ALL", L, { cookie })).arrayBuffer();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xbuf as unknown as ExcelJS.Buffer);
    const names = (wb.getWorksheet("জনশক্তি")!.getColumn(2).values as unknown[]).filter(Boolean);
    expect(names).not.toContain("দক্ষিণের সাথী");
    const dup = await (await call(dupCheck.POST, "POST", "/api/ledgers/sathi/members/duplicates", L, { cookie, body: { name: "x", mobile: "01700000001", orgUnitId: w.u.w1 } })).json();
    expect(JSON.stringify(dup)).not.toContain("দক্ষিণের সাথী");
  });

  it("another account cannot reach any resource of this account", async () => {
    const w = await world();
    const cookie = await cookieFor("other");
    const before = await w.snapshot();
    const calls = forbiddenCalls(w, {
      unit: w.u.north,
      member: w.northMember.id,
      programme: w.shakhaProg.id,
      session: w.shakhaSession.id,
      note: w.ownerNote.id,
      batch: w.ownerBatch.batchId,
      memberForCell: w.northMember.id,
    });
    const failures: string[] = [];
    for (const [label, h, method, url, params, body] of calls) {
      const res = await call(h, method, url, params, { cookie, body });
      if (!(await denied(res))) failures.push(`${label}: ${res.status}`);
    }
    expect(failures).toEqual([]);
    expect(await w.snapshot()).toBe(before);
  });
});

describe("CSRF on every mutating route", () => {
  it("rejects cross-site and origin-less writes even with a valid session cookie", async () => {
    const w = await world();
    const cookie = await cookieFor("radiant");
    const before = await w.snapshot();
    const own = forbiddenCalls(w, {
      unit: w.u.south,
      member: w.southMember.id,
      programme: w.southProg.id,
      session: w.southSession.id,
      note: w.southNote.id,
      batch: w.ownerBatch.batchId,
      memberForCell: w.southMember.id,
    }).filter(([, , method]) => method !== "GET");
    const extra = [
      ["password change", password.POST, "POST", "/api/auth/password", {}, { currentPassword: PASSWORD, newPassword: "zz999999", confirmPassword: "zz999999" }],
    ] as const;
    const failures: string[] = [];
    for (const [label, h, method, url, params, body] of [...own, ...extra]) {
      for (const origin of ["https://evil.example", null, "http://localhost:3000.evil.example"]) {
        const res = await call(h, method, url, params, { cookie, body, origin });
        if (res.status !== 403) failures.push(`${label} [origin=${origin}]: ${res.status}`);
      }
    }
    expect(failures).toEqual([]);
    expect(await w.snapshot()).toBe(before);
  });
});

describe("injection-style input and tampered sessions", () => {
  it("SQL metacharacters are treated as data, never as SQL", async () => {
    const w = await world();
    const cookie = await cookieFor("radiant");
    const L = { ledger: "sathi" };
    for (const q of ["' OR 1=1 --", "%' OR '%'='", "\\'; DROP TABLE members; --", "_", "%"]) {
      const res = await call(members.GET, "GET", `/api/ledgers/sathi/members?q=${encodeURIComponent(q)}&status=ALL`, L, { cookie });
      expect(res.status).toBe(200);
      expect((await res.json()).total).toBe(0);
    }
    for (const bad of ["1' OR '1'='1", "../../etc/passwd", "00000000-0000-0000-0000-000000000000' --"]) {
      expect([400, 404]).toContain((await call(member.GET, "GET", `/api/members/${encodeURIComponent(bad)}`, { id: bad }, { cookie })).status);
      expect([400, 404]).toContain((await call(sheet.GET, "GET", `/api/sessions/${encodeURIComponent(bad)}/sheet`, { id: bad }, { cookie })).status);
    }
    expect((await call(members.GET, "GET", "/api/ledgers/sathi/members?unitId=1%27%20OR%201%3D1", L, { cookie })).status).toBe(400);
    expect((await call(reports.GET, "GET", "/api/ledgers/sathi/reports/multi?months=2026-01;DROP", { ledger: "sathi", kind: "multi" }, { cookie })).status).toBe(400);
    // stored literally and found literally
    const evil = "Robert'); DROP TABLE persons;--";
    const created = await call(members.POST, "POST", "/api/ledgers/sathi/members", L, { cookie, body: { orgUnitId: w.u.w1, name: evil, joiningDate: TODAY } });
    expect(created.status).toBe(201);
    const found = await (await call(members.GET, "GET", `/api/ledgers/sathi/members?q=${encodeURIComponent("Robert');")}`, L, { cookie })).json();
    expect(found.items[0].name).toBe(evil);
    expect(await db.person.count()).toBeGreaterThan(0);
  });

  it("tampered, truncated or foreign session cookies are rejected", async () => {
    await world();
    const good = await cookieFor("radiant");
    const token = good.split("=")[1]!;
    for (const c of [`ol_session=${token.slice(0, -1)}x`, `ol_session=${token.slice(0, 10)}`, "ol_session=", `ol_session=${"a".repeat(500)}`]) {
      expect((await call(me.GET, "GET", "/api/auth/me", {}, { cookie: c })).status).toBe(401);
    }
    expect((await call(me.GET, "GET", "/api/auth/me", {}, { cookie: good })).status).toBe(200);
  });
});
