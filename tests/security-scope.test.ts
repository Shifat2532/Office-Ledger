import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { db } from "@/server/db";
import { AppError } from "@/server/errors";
import { createMember } from "@/server/services/members";
import { createProgramme } from "@/server/services/programmes";
import { buildMatrix, makePeriod } from "@/server/services/reports";
import { cancelImport, createImportPreview } from "@/server/services/excel";
import type { LedgerCtx } from "@/server/services/scope";
import { POST as loginPOST } from "@/app/api/auth/login/route";
import { POST as logoutPOST } from "@/app/api/auth/logout/route";
import { todayISO } from "@/lib/dates";
import { jsonRequest, makeAccount, noParams, PASSWORD, unitByName } from "./helpers";

const err = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as AppError;
  }
  throw new Error("expected rejection");
};
const TODAY = todayISO();
const Y = Number(TODAY.slice(0, 4));
const M = Number(TODAY.slice(5, 7));

async function setup() {
  const a = await makeAccount();
  const north = (await unitByName(a.accountId, "উত্তর থানা")).id;
  const south = (await unitByName(a.accountId, "দক্ষিণ থানা")).id;
  const w1 = (await unitByName(a.accountId, "ওয়ার্ড ১")).id;
  const w3 = (await unitByName(a.accountId, "ওয়ার্ড ৩")).id;
  const thana: LedgerCtx = { ...a.ctx, scopeOrgUnitId: north, scopeLevel: "THANA" };
  const southCtx: LedgerCtx = { ...a.ctx, scopeOrgUnitId: south, scopeLevel: "THANA" };
  return { ...a, north, south, w1, w3, thana, southCtx };
}

describe("S1: duplicate warnings never reveal people outside the caller's scope", () => {
  it("masks identity of an out-of-scope match but still warns; owners still see details", async () => {
    const { ctx, thana, w1, w3 } = await setup();
    await createMember(ctx, "SATHI", { orgUnitId: w3, name: "দক্ষিণের গোপন ব্যক্তি", mobile: "01711000111", joiningDate: TODAY });
    const e = await err(createMember(thana, "SATHI", { orgUnitId: w1, name: "নতুন", mobile: "01711000111", joiningDate: TODAY }));
    expect(e.code).toBe("DUPLICATE");
    const c = (e.details as { candidates: Record<string, unknown>[] }).candidates;
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ name: "আপনার সীমার বাইরের একজন", code: "—", mobile: null, memberId: null, reasons: ["MOBILE"] });
    expect(JSON.stringify(c)).not.toContain("দক্ষিণের গোপন ব্যক্তি");
    expect(JSON.stringify(c)).not.toContain("M-0000");
    // the account owner (whole tree in scope) still sees the full candidate
    const e2 = await err(createMember(ctx, "SATHI", { orgUnitId: w1, name: "নতুন", mobile: "01711000111", joiningDate: TODAY }));
    expect((e2.details as { candidates: { name: string }[] }).candidates[0]!.name).toBe("দক্ষিণের গোপন ব্যক্তি");
  });

  it("masks out-of-scope matches in Excel import previews too", async () => {
    const { ctx, thana, w3 } = await setup();
    await createMember(ctx, "SATHI", { orgUnitId: w3, name: "গোপন", mobile: "01811000222", joiningDate: TODAY });
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("জনশক্তি");
    ws.addRow(["আইডি", "নাম *", "সাংগঠনিক ইউনিট *", "মোবাইল", "Department", "Series", "যোগদানের তারিখ *"]);
    ws.addRow([null, "অন্য নাম", "ওয়ার্ড ১", "01811000222", null, null, TODAY]);
    const p = await createImportPreview(thana, "SATHI", Buffer.from(await wb.xlsx.writeBuffer()), "x.xlsx");
    expect(p.rows[0]!.status).toBe("DUPLICATE");
    expect(JSON.stringify(p.rows[0]!.duplicates)).not.toContain("গোপন");
  });
});

describe("S2: report programme filter respects programme visibility", () => {
  it("a thana cannot filter by (and learn the name of) a sibling thana's programme", async () => {
    const { ctx, thana, southCtx } = await setup();
    const southProg = await createProgramme(southCtx, "SATHI", { name: "দক্ষিণের গোপন প্রোগ্রাম" });
    const shakhaProg = await createProgramme(ctx, "SATHI", { name: "শাখা বৈঠক" });
    const ownProg = await createProgramme(thana, "SATHI", { name: "উত্তরের পাঠচক্র" });
    expect((await err(buildMatrix(thana, "SATHI", { periods: [makePeriod(Y, M)], programmeId: southProg.id }))).code).toBe("NOT_FOUND");
    expect((await buildMatrix(thana, "SATHI", { periods: [makePeriod(Y, M)], programmeId: shakhaProg.id })).programmeFilter!.name).toBe("শাখা বৈঠক");
    expect((await buildMatrix(thana, "SATHI", { periods: [makePeriod(Y, M)], programmeId: ownProg.id })).programmeFilter!.name).toBe("উত্তরের পাঠচক্র");
    expect((await buildMatrix(ctx, "SATHI", { periods: [makePeriod(Y, M)], programmeId: southProg.id })).programmeFilter!.name).toBe("দক্ষিণের গোপন প্রোগ্রাম");
  });
});

describe("S3: audit trail for import cancel and logout", () => {
  it("records import.cancel", async () => {
    const { ctx } = await setup();
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("জনশক্তি");
    ws.addRow(["নাম *", "সাংগঠনিক ইউনিট *", "যোগদানের তারিখ *"]);
    ws.addRow(["ক", "ওয়ার্ড ১", TODAY]);
    const p = await createImportPreview(ctx, "SATHI", Buffer.from(await wb.xlsx.writeBuffer()), "x.xlsx");
    await cancelImport(ctx, p.batchId);
    expect(await db.auditLog.count({ where: { action: "import.cancel", entityId: p.batchId, userId: ctx.userId } })).toBe(1);
  });

  it("records auth.logout for a real session; an anonymous logout records nothing", async () => {
    const { userId } = await setup();
    const res = await loginPOST(jsonRequest("/api/auth/login", { username: "radiant", password: PASSWORD }), noParams);
    const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
    expect((await logoutPOST(jsonRequest("/api/auth/logout", {}, { cookie }), noParams)).status).toBe(200);
    expect(await db.auditLog.count({ where: { action: "auth.logout", userId } })).toBe(1);
    expect((await logoutPOST(jsonRequest("/api/auth/logout", {}), noParams)).status).toBe(200);
    expect(await db.auditLog.count({ where: { action: "auth.logout" } })).toBe(1);
  });
});
