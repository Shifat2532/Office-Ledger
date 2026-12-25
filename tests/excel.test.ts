import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { db } from "@/server/db";
import { AppError } from "@/server/errors";
import { buildExport, buildTemplate, cancelImport, confirmImport, createImportPreview, parseDateCell } from "@/server/services/excel";
import { createMember, getMemberHistory, listMembers } from "@/server/services/members";
import { addDaysISO, monthStartISO, todayISO } from "@/lib/dates";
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
const LAST_MONTH = monthStartISO(addDaysISO(THIS_MONTH, -1));
const OLD = monthStartISO(addDaysISO(LAST_MONTH, -1));

const HEADERS = ["আইডি", "নাম *", "সাংগঠনিক ইউনিট *", "মোবাইল", "Department", "Series", "যোগদানের তারিখ *", "ইউনিট পরিবর্তনের কার্যকর তারিখ"];

async function xlsx(rows: (string | number | Date | null)[][], headers = HEADERS): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("জনশক্তি");
  ws.addRow(headers);
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function setup() {
  const a = await makeAccount();
  const u = {
    w1: (await unitByName(a.accountId, "ওয়ার্ড ১")).id,
    w3: (await unitByName(a.accountId, "ওয়ার্ড ৩")).id,
  };
  return { ...a, u };
}

describe("date parsing", () => {
  it("accepts ISO, DD/MM/YYYY, Bangla digits and Excel serials", () => {
    expect(parseDateCell("2026-9-5")).toBe("2026-09-05");
    expect(parseDateCell("05/09/2026")).toBe("2026-09-05");
    expect(parseDateCell("০৫-০৯-২০২৬")).toBe("2026-09-05");
    expect(parseDateCell("46270")).toBe("2026-09-05");
    expect(parseDateCell("31/02/2026")).toBeNull();
    expect(parseDateCell("কাল")).toBeNull();
  });
});

describe("Excel template & export", () => {
  it("template has the data sheet, a unit list with paths, and instructions", async () => {
    const { ctx } = await setup();
    const buf = await buildTemplate(ctx, "SATHI");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["নির্দেশনা", "জনশক্তি", "ইউনিট তালিকা"]);
    const header = (wb.getWorksheet("জনশক্তি")!.getRow(1).values as unknown[]).filter(Boolean);
    expect(header).toEqual(["নাম *", "সাংগঠনিক ইউনিট *", "শপথের তারিখ *"]); // nothing else
    const units = wb.getWorksheet("ইউনিট তালিকা")!.getColumn(1).values.filter(Boolean).slice(1);
    expect(units).toContain("উত্তর থানা / ওয়ার্ড ১ / উপশাখা ক");
    expect(units[0]).toBe("রেডিয়্যান্ট একাডেমি");
  });

  it("export has name, unit, joining date (+ hidden ID) for this account/ledger/filter; re-importing it changes nothing", async () => {
    const { ctx, u } = await setup();
    await createMember(ctx, "SATHI", { orgUnitId: u.w1, name: "রফিক", mobile: "01711000000", joiningDate: OLD });
    await createMember(ctx, "SATHI", { orgUnitId: u.w3, name: "শফিক", joiningDate: OLD });
    await createMember(ctx, "KORMI", { orgUnitId: u.w1, name: "কর্মী", joiningDate: OLD });
    const other = await makeAccount({ username: "other" });
    await createMember(other.ctx, "SATHI", { orgUnitId: other.rootUnitId, name: "অন্যের", joiningDate: OLD });

    const buf = await buildExport(ctx, "SATHI", {});
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
    const ws = wb.getWorksheet("জনশক্তি")!;
    expect(ws.rowCount).toBe(3);
    expect(ws.getRow(1).values).toEqual([undefined, "নাম *", "সাংগঠনিক ইউনিট *", "শপথের তারিখ *", "আইডি"]);
    expect(ws.getColumn(4).hidden).toBe(true);
    expect(ws.getRow(2).getCell(1).value).toBe("রফিক");
    expect(ws.getRow(2).getCell(2).value).toBe("উত্তর থানা / ওয়ার্ড ১");

    const filtered = await buildExport(ctx, "SATHI", { unitId: u.w3 });
    const wb2 = new ExcelJS.Workbook();
    await wb2.xlsx.load(filtered as unknown as ExcelJS.Buffer);
    expect(wb2.getWorksheet("জনশক্তি")!.rowCount).toBe(2);

    const preview = await createImportPreview(ctx, "SATHI", buf, "export.xlsx");
    // Rows carry their hidden ID, so they match the same people: nothing new, nothing changed.
    expect(preview.summary).toMatchObject({ total: 2, unchanged: 2, duplicate: 0, new: 0, update: 0, error: 0 });
    expect(await confirmImport(ctx, preview.batchId, {})).toMatchObject({ created: 0, updated: 0 });
  });
});

describe("Excel import preview", () => {
  it("classifies new, update, unchanged, duplicate and error rows with row+column errors", async () => {
    const { ctx, u } = await setup();
    const a = await createMember(ctx, "SATHI", { orgUnitId: u.w1, name: "আব্দুল্লাহ", mobile: "01711000000", joiningDate: OLD });
    const b = await createMember(ctx, "SATHI", { orgUnitId: u.w1, name: "হাসান", joiningDate: OLD });
    const buf = await xlsx([
      [null, "নতুন এক", "উত্তর থানা / ওয়ার্ড ১", "01800000000", "ইসিই", "১৯", OLD, null], // row 2 NEW
      [a.code, "আব্দুল্লাহ আল মাহমুদ", "উত্তর থানা / ওয়ার্ড ১", "01711000000", "সিএসই", null, OLD, null], // 3 UPDATE
      [b.code, "হাসান", "উত্তর থানা / ওয়ার্ড ১", null, null, null, OLD, null], // 4 UNCHANGED
      [null, "হাসান", " উত্তর  থানা/ওয়ার্ড ১ ", null, null, null, OLD, null], // 5 DUPLICATE (name+unit vs DB)
      [null, "নতুন দুই", "দক্ষিণ থানা / ওয়ার্ড ৩", "01800000000", null, null, `${OLD.slice(8, 10)}/${OLD.slice(5, 7)}/${OLD.slice(0, 4)}`, null], // 6 DUPLICATE (mobile in-file)
      [null, "", "অজানা ইউনিট", "12", null, null, "bad", null], // 7 ERROR
      ["M-99999", "ভূত", "উত্তর থানা / ওয়ার্ড ১", null, null, null, OLD, null], // 8 ERROR unknown id
      [b.code, "হাসান", "দক্ষিণ থানা / ওয়ার্ড ৩", null, null, null, OLD, null], // 9 ERROR duplicate id + missing transfer date
      [null, "ভবিষ্যৎ", "উত্তর থানা / ওয়ার্ড ১", null, null, null, addDaysISO(TODAY, 3), null], // 10 ERROR future
    ]);
    const p = await createImportPreview(ctx, "SATHI", buf, "upload.xlsx");
    const byRow = new Map(p.rows.map((r) => [r.row, r]));
    expect(byRow.get(2)).toMatchObject({ kind: "NEW", status: "DUPLICATE", inFileDuplicates: [6] });
    expect(byRow.get(3)).toMatchObject({ kind: "UPDATE", status: "OK" });
    expect(byRow.get(3)!.changes.map((c) => c.field).sort()).toEqual(["Department", "নাম"].sort());
    expect(byRow.get(4)).toMatchObject({ kind: "UNCHANGED", status: "OK" });
    expect(byRow.get(5)).toMatchObject({ kind: "NEW", status: "DUPLICATE" });
    expect(byRow.get(5)!.duplicates[0]!.code).toBe(b.code);
    expect(byRow.get(6)).toMatchObject({ kind: "NEW", status: "DUPLICATE", inFileDuplicates: [2] });
    const e7 = byRow.get(7)!;
    expect(e7.status).toBe("ERROR");
    expect(e7.errors.map((e) => e.column).sort()).toEqual(["নাম", "মোবাইল", "শপথের তারিখ", "সাংগঠনিক ইউনিট"].sort());
    expect(byRow.get(8)!.errors[0]!.column).toBe("আইডি");
    expect(byRow.get(9)!.errors.map((e) => e.column).sort()).toEqual(["আইডি", "ইউনিট পরিবর্তনের কার্যকর তারিখ"].sort());
    expect(byRow.get(10)!.errors[0]!.message).toContain("ভবিষ্যতের");
    expect(p.summary).toEqual({ total: 9, new: 0, update: 1, unchanged: 1, duplicate: 3, error: 4 });
    // preview wrote nothing
    expect((await listMembers(ctx, "SATHI", {})).total).toBe(2);
    expect(await db.importBatch.count()).toBe(1);
  });

  it("rejects non-xlsx files, missing required columns and empty sheets", async () => {
    const { ctx } = await setup();
    expect((await err(createImportPreview(ctx, "SATHI", Buffer.from("name,unit\nx,y"), "a.csv"))).message).toContain(".xlsx");
    const noCols = await xlsx([["x"]], ["নাম"]);
    const e = await err(createImportPreview(ctx, "SATHI", noCols, "a.xlsx"));
    expect((e.details as { missingColumns: string[] }).missingColumns).toEqual(["সাংগঠনিক ইউনিট", "শপথের তারিখ"]);
    expect((await err(createImportPreview(ctx, "SATHI", await xlsx([]), "a.xlsx"))).message).toContain("কোনো তথ্য");
  });
});

describe("Excel import confirm", () => {
  it("applies new + update rows, skips duplicates unless included, and blocks on errors unless skipped", async () => {
    const { ctx, u } = await setup();
    const a = await createMember(ctx, "SATHI", { orgUnitId: u.w1, name: "আব্দুল্লাহ", joiningDate: OLD });
    const buf = await xlsx([
      [null, "নতুন", "উত্তর থানা / ওয়ার্ড ১", null, null, null, OLD, null],
      [a.code, "আব্দুল্লাহ", "দক্ষিণ থানা / ওয়ার্ড ৩", null, "ইইই", null, OLD, THIS_MONTH],
      [null, "আব্দুল্লাহ", "উত্তর থানা / ওয়ার্ড ১", null, null, null, OLD, null],
      [null, "ভুল", "নেই", null, null, null, OLD, null],
    ]);
    const p = await createImportPreview(ctx, "SATHI", buf, "x.xlsx");
    expect((await err(confirmImport(ctx, p.batchId, {}))).code).toBe("VALIDATION");
    const r = await confirmImport(ctx, p.batchId, { skipErrorRows: true });
    expect(r).toEqual({ created: 1, updated: 1, skippedDuplicates: 1, skippedErrors: 1, unchanged: 0 });
    const hist = await getMemberHistory(ctx, a.id);
    expect(hist.person.department).toBe("ইইই");
    expect(hist.memberships[0]!.assignments.map((x) => [x.unitId, x.from, x.to])).toEqual([
      [u.w1, OLD, addDaysISO(THIS_MONTH, -1)],
      [u.w3, THIS_MONTH, null],
    ]);
    // a batch can only be confirmed once
    expect((await err(confirmImport(ctx, p.batchId, {}))).code).toBe("CONFLICT");
    expect(await db.auditLog.count({ where: { action: "import.confirm" } })).toBe(1);

    // a now lives in ওয়ার্ড ৩, so the same name there is a duplicate
    const p2 = await createImportPreview(ctx, "SATHI", await xlsx([[null, "আব্দুল্লাহ", "দক্ষিণ থানা / ওয়ার্ড ৩", null, null, null, OLD, null]]), "y.xlsx");
    expect(p2.rows[0]!.status).toBe("DUPLICATE");
    expect((await confirmImport(ctx, p2.batchId, { includeDuplicateRows: [2] })).created).toBe(1);
  });

  it("aborts when the database changed after the preview", async () => {
    const { ctx, u } = await setup();
    const p = await createImportPreview(ctx, "SATHI", await xlsx([[null, "রহিম", "উত্তর থানা / ওয়ার্ড ১", null, null, null, OLD, null]]), "x.xlsx");
    await createMember(ctx, "SATHI", { orgUnitId: u.w1, name: "রহিম", joiningDate: OLD });
    expect((await err(confirmImport(ctx, p.batchId, {}))).message).toContain("পরিবর্তিত");
    expect((await listMembers(ctx, "SATHI", {})).total).toBe(1);
  });

  it("never changes recorded attendance or joining dates; back-dated new people are allowed", async () => {
    const { ctx, u, accountId } = await setup();
    const a = await createMember(ctx, "SATHI", { orgUnitId: u.w1, name: "উপস্থিত ভাই", joiningDate: OLD });
    const s = await insertSession(accountId, u.w1, addDaysISO(LAST_MONTH, 3));
    await insertAttendance(s.id, a.id, u.w1, "LATE");
    const before = await db.attendance.findMany({ orderBy: { id: "asc" } });

    const buf = await xlsx([
      [a.code, "উপস্থিত ভাই", "দক্ষিণ থানা / ওয়ার্ড ৩", null, null, null, OLD, LAST_MONTH], // back-dated transfer
      [a.code, "উপস্থিত ভাই", "উত্তর থানা / ওয়ার্ড ১", null, null, null, addDaysISO(LAST_MONTH, 10), null], // oath date after his recorded attendance
      [null, "পুরনো নতুন", "উত্তর থানা / ওয়ার্ড ১", null, null, null, LAST_MONTH, null], // back-dated new
    ]);
    const p = await createImportPreview(ctx, "SATHI", buf, "x.xlsx");
    expect(p.rows.map((r) => r.status === "ERROR")).toEqual([true, true, false]);
    expect(p.rows[0]!.errors[0]!.column).toBe("ইউনিট পরিবর্তনের কার্যকর তারিখ"); // would contradict recorded attendance
    expect(p.rows[1]!.errors.some((e) => e.column === "শপথের তারিখ")).toBe(true); // would drop recorded attendance
    expect((await confirmImport(ctx, p.batchId, { skipErrorRows: true })).created).toBe(1); // earlier months are open

    // a valid name update leaves attendance byte-for-byte identical
    const p2 = await createImportPreview(ctx, "SATHI", await xlsx([[a.code, "উপস্থিত ভাই (সংশোধিত)", "উত্তর থানা / ওয়ার্ড ১", null, null, null, OLD, null]]), "y.xlsx");
    expect((await confirmImport(ctx, p2.batchId, {})).updated).toBe(1);
    expect(await db.attendance.findMany({ orderBy: { id: "asc" } })).toEqual(before);
    expect((await db.member.findUniqueOrThrow({ where: { id: a.id } })).joiningDate.toISOString().slice(0, 10)).toBe(OLD);
  });
});

describe("শপথের তারিখ সংশোধন: Export → তারিখ বদল → Import", () => {
  it("updates many oath dates at once; rows that would contradict recorded attendance are refused with the reason", async () => {
    const { ctx, u, accountId } = await setup();
    const a = await createMember(ctx, "SATHI", { orgUnitId: u.w1, name: "প্রথম ভাই", joiningDate: THIS_MONTH });
    const b = await createMember(ctx, "SATHI", { orgUnitId: u.w3, name: "দ্বিতীয় ভাই", joiningDate: THIS_MONTH });
    const c = await createMember(ctx, "SATHI", { orgUnitId: u.w1, name: "তৃতীয় ভাই", joiningDate: OLD });
    const s = await insertSession(accountId, u.w1, addDaysISO(LAST_MONTH, 3));
    await insertAttendance(s.id, c.id, u.w1, "PRESENT");
    const before = await db.attendance.findMany({ orderBy: { id: "asc" } });

    // The user edits the exported file: earlier dates for a and b, a later one for c (after his attendance).
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildExport(ctx, "SATHI", {})) as unknown as ExcelJS.Buffer);
    const ws = wb.getWorksheet("জনশক্তি")!;
    const fix: Record<string, string> = { "প্রথম ভাই": OLD, "দ্বিতীয় ভাই": LAST_MONTH, "তৃতীয় ভাই": addDaysISO(LAST_MONTH, 10) };
    ws.eachRow((row, n) => {
      if (n > 1) row.getCell(3).value = new Date(`${fix[String(row.getCell(1).value)]}T00:00:00Z`);
    });
    const p = await createImportPreview(ctx, "SATHI", Buffer.from(await wb.xlsx.writeBuffer()), "fixed.xlsx");
    expect(p.summary).toMatchObject({ total: 3, update: 2, error: 1, new: 0 });
    const bad = p.rows.find((r) => r.status === "ERROR")!;
    expect(bad.values.name).toBe("তৃতীয় ভাই");
    expect(bad.errors[0]!.column).toBe("শপথের তারিখ");
    expect(p.rows.find((r) => r.values.name === "প্রথম ভাই")!.changes).toEqual([{ field: "শপথের তারিখ", from: expect.any(String), to: expect.any(String) }]);

    expect(await confirmImport(ctx, p.batchId, { skipErrorRows: true })).toMatchObject({ created: 0, updated: 2, skippedErrors: 1 });
    const jd = async (id: string) => (await db.member.findUniqueOrThrow({ where: { id }, include: { assignments: true } }));
    expect((await jd(a.id)).joiningDate.toISOString().slice(0, 10)).toBe(OLD);
    expect((await jd(a.id)).assignments[0]!.effectiveFrom.toISOString().slice(0, 10)).toBe(OLD);
    expect((await jd(b.id)).joiningDate.toISOString().slice(0, 10)).toBe(LAST_MONTH);
    expect((await jd(c.id)).joiningDate.toISOString().slice(0, 10)).toBe(OLD); // refused row untouched
    expect(await db.attendance.findMany({ orderBy: { id: "asc" } })).toEqual(before);
    const log = await db.auditLog.findFirst({ where: { accountId, action: "import.confirm" } });
    expect(log).not.toBeNull();
  });

  it("an oath date and a unit change in the same row are refused", async () => {
    const { ctx, u } = await setup();
    const a = await createMember(ctx, "SATHI", { orgUnitId: u.w1, name: "ভাই", joiningDate: THIS_MONTH });
    const p = await createImportPreview(ctx, "SATHI", await xlsx([[a.code, "ভাই", "দক্ষিণ থানা / ওয়ার্ড ৩", null, null, null, OLD, TODAY]]), "x.xlsx");
    expect(p.rows[0]!.status).toBe("ERROR");
    expect(p.rows[0]!.errors.some((e) => e.column === "শপথের তারিখ")).toBe(true);
  });
});

describe("import permissions", () => {
  it("cannot update other accounts' people or use their units; batches are private", async () => {
    const a = await setup();
    const b = await makeAccount({ username: "other", rootName: "অন্য শাখা" });
    const bm = await createMember(b.ctx, "SATHI", { orgUnitId: b.rootUnitId, name: "অন্যের", joiningDate: OLD });
    const p = await createImportPreview(
      a.ctx,
      "SATHI",
      await xlsx([
        [bm.code === "M-00001" ? "M-00777" : bm.code, "x", "উত্তর থানা / ওয়ার্ড ১", null, null, null, OLD, null],
        [null, "y", "অন্য শাখা", null, null, null, OLD, null],
      ]),
      "x.xlsx",
    );
    expect(p.rows.map((r) => r.status)).toEqual(["ERROR", "ERROR"]);
    // B's member has code M-00001; A has no such member in its account
    const p2 = await createImportPreview(a.ctx, "SATHI", await xlsx([[bm.code, "হ্যাক", "উত্তর থানা / ওয়ার্ড ১", null, null, null, OLD, null]]), "x.xlsx");
    expect(p2.rows[0]!.errors[0]!.column).toBe("আইডি");
    // B cannot confirm or cancel A's batch
    expect((await err(confirmImport(b.ctx, p.batchId, {}))).code).toBe("NOT_FOUND");
    expect((await err(cancelImport(b.ctx, p.batchId))).code).toBe("NOT_FOUND");
    await cancelImport(a.ctx, p.batchId);
    expect((await err(confirmImport(a.ctx, p.batchId, {}))).code).toBe("CONFLICT");
    const wardCtx = { ...a.ctx, scopeOrgUnitId: a.u.w1, scopeLevel: "WARD" as const };
    expect((await err(buildExport(wardCtx, "SATHI", {}))).code).toBe("FORBIDDEN");
    expect((await err(buildTemplate(wardCtx, "SODOSSO"))).code).toBe("FORBIDDEN");
  });
});

describe("import into সেক্রেটারিয়েট / দায়িত্বশীল", () => {
  it("people already in সাথী / সদস্য are not duplicates there; a repeat within the roster is", async () => {
    const { ctx } = await setup();
    const root = ctx.scopeOrgUnitId;
    await createMember(ctx, "SATHI", { orgUnitId: root, name: "করিম উদ্দিন", joiningDate: OLD });
    await createMember(ctx, "SODOSSO", { orgUnitId: root, name: "রহিম উদ্দিন", joiningDate: OLD });
    await createMember(ctx, "SECRETARIAT", { orgUnitId: root, name: "আগের সেক্রেটারি", joiningDate: OLD });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildTemplate(ctx, "SECRETARIAT")) as unknown as ExcelJS.Buffer);
    const ws = wb.getWorksheet("জনশক্তি")!;
    for (const n of ["করিম উদ্দিন", "রহিম উদ্দিন", "আগের সেক্রেটারি"]) ws.addRow([n, "রেডিয়্যান্ট একাডেমি", OLD]);
    const p = await createImportPreview(ctx, "SECRETARIAT", Buffer.from(await wb.xlsx.writeBuffer()), "s.xlsx");
    expect(p.rows.map((r) => r.status)).toEqual(["OK", "OK", "DUPLICATE"]);
    expect((await confirmImport(ctx, p.batchId, {})).created).toBe(2);
  });
});
