import ExcelJS from "exceljs";
import type { LedgerType, Prisma } from "@prisma/client";
import { db, type Tx } from "../db";
import { AppError } from "../errors";
import { audit } from "../audit";
import { assertLedgerAllowed, type LedgerCtx } from "./scope";
import { loadUnitTree, pathKey, type UnitTree } from "./unit-tree";
import { assertNoHistoryImpact, assertNotFuture } from "./history-guard";
import { changeJoiningDate, checkJoiningDateChange, findDuplicates, insertMembers, listAllMembers, transferOne, type CleanCreate, type DuplicateCandidate } from "./members";
import { personFields } from "@/lib/member-validation";
import { bnToEnDigits, normalizeMobile, normalizeName } from "@/lib/normalize";
import { formatDMY, isValidISODate, toDate, toISODate, todayISO } from "@/lib/dates";
import { LEDGER_LABEL, LEDGER_TITLE } from "@/lib/org-levels";
import { z } from "zod";

// ---------------------------------------------------------------------------
// Column definitions (shared by template, export and import)
// ---------------------------------------------------------------------------

export type ColKey = "code" | "name" | "unit" | "mobile" | "department" | "series" | "joiningDate" | "transferDate" | "status";

/**
 * Template and export show only নাম, ইউনিট and শপথের তারিখ (`visible`). The other
 * columns are still understood when a file made by an older version is uploaded.
 */
export const COLUMNS: { key: ColKey; header: string; aliases: string[]; width: number; required?: boolean; importable: boolean; visible?: boolean }[] = [
  { key: "code", header: "আইডি", aliases: ["id", "আইডি (id)", "code", "member id"], width: 12, importable: true },
  { key: "name", header: "নাম", aliases: ["name", "নাম *"], width: 32, required: true, importable: true, visible: true },
  { key: "unit", header: "সাংগঠনিক ইউনিট", aliases: ["organisation", "organization", "unit", "সাংগঠনিক ইউনিট *"], width: 34, required: true, importable: true, visible: true },
  { key: "mobile", header: "মোবাইল", aliases: ["mobile", "phone"], width: 16, importable: true },
  { key: "department", header: "Department", aliases: ["ডিপার্টমেন্ট", "বিভাগ"], width: 18, importable: true },
  { key: "series", header: "Series", aliases: ["সিরিজ"], width: 12, importable: true },
  { key: "joiningDate", header: "শপথের তারিখ", aliases: ["joining date", "oath date", "শপথের তারিখ *", "যোগদানের তারিখ", "যোগদানের তারিখ *"], width: 18, required: true, importable: true, visible: true },
  { key: "transferDate", header: "ইউনিট পরিবর্তনের কার্যকর তারিখ", aliases: ["transfer date", "effective date"], width: 22, importable: true },
  { key: "status", header: "অবস্থা", aliases: ["status"], width: 12, importable: false },
];
const COLUMN_LABEL = Object.fromEntries(COLUMNS.map((c) => [c.key, c.header])) as Record<ColKey, string>;

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 5000;
const DATA_SHEET = "জনশক্তি";
const UNITS_SHEET = "ইউনিট তালিকা";

function styleHeader(ws: ExcelJS.Worksheet) {
  const row = ws.getRow(1);
  row.font = { bold: true, color: { argb: "FFFFFFFF" } };
  row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF047857" } };
  row.alignment = { vertical: "middle", wrapText: true };
  row.height = 30;
  ws.views = [{ state: "frozen", ySplit: 1 }];
}

function addUnitsSheet(wb: ExcelJS.Workbook, tree: UnitTree) {
  const ws = wb.addWorksheet(UNITS_SHEET);
  ws.columns = [{ header: "সাংগঠনিক ইউনিট (এই লেখা হুবহু ব্যবহার করুন)", key: "path", width: 50 }];
  const active = tree.ordered.filter((u) => !u.archived);
  for (const u of active) ws.addRow({ path: u.path });
  styleHeader(ws);
  return active.length;
}

function addDataSheet(wb: ExcelJS.Workbook, unitCount: number) {
  const ws = wb.addWorksheet(DATA_SHEET);
  const cols = COLUMNS.filter((c) => c.visible);
  ws.columns = cols.map((c) => ({ header: c.required ? `${c.header} *` : c.header, key: c.key, width: c.width }));
  styleHeader(ws);
  const unitCol = ws.getColumn("unit").letter;
  const ref = `'${UNITS_SHEET}'!$A$2:$A$${Math.max(2, unitCount + 1)}`;
  (ws as unknown as { dataValidations: { add(range: string, v: ExcelJS.DataValidation): void } }).dataValidations.add(`${unitCol}2:${unitCol}${MAX_IMPORT_ROWS + 1}`, {
    type: "list",
    allowBlank: true,
    formulae: [ref],
    showErrorMessage: true,
    errorTitle: "অবৈধ ইউনিট",
    error: `'${UNITS_SHEET}' শিট থেকে একটি ইউনিট নির্বাচন করুন`,
  });
  ws.getColumn("joiningDate").numFmt = "dd/mm/yyyy";
  return ws;
}

function addInstructions(wb: ExcelJS.Workbook, ledger: LedgerType) {
  const ws = wb.addWorksheet("নির্দেশনা");
  ws.getColumn(1).width = 110;
  const lines = [
    `${LEDGER_TITLE[ledger]} লেজার — Excel Import নির্দেশনা`,
    "",
    `১. '${DATA_SHEET}' শিটে প্রতি সারিতে একজনের নাম, ইউনিট ও শপথের তারিখ দিন।`,
    `২. 'সাংগঠনিক ইউনিট' ঘরে '${UNITS_SHEET}' শিটের নাম হুবহু লিখুন বা ড্রপডাউন থেকে বাছাই করুন।`,
    "৩. তারিখ দিন/মাস/বছর ফরম্যাটে দিন (যেমন 15/09/2026)।",
    "৪. নতুন সারি = নতুন জনশক্তি। শপথের তারিখ ঠিক করতে: অ্যাপ থেকে 'বর্তমান তালিকা Export' নিন, সেই ফাইলেই তারিখ বদলে Import করুন (ফাইলের লুকানো আইডি কলাম মুছবেন না, সারি অন্য ফাইলে কপি করবেন না)।",
    "৫. Import করার আগে সম্পূর্ণ প্রিভিউ দেখানো হবে — নতুন, ডুপ্লিকেট ও ভুল আলাদাভাবে।",
  ];
  lines.forEach((l, i) => {
    const r = ws.getRow(i + 1);
    r.getCell(1).value = l;
    if (i === 0) r.font = { bold: true, size: 14 };
  });
}

export async function buildTemplate(ctx: LedgerCtx, ledger: LedgerType): Promise<Buffer> {
  assertLedgerAllowed(ctx, ledger);
  const tree = await loadUnitTree(db, ctx, ledger);
  const wb = new ExcelJS.Workbook();
  wb.creator = "Office Ledger";
  addInstructions(wb, ledger);
  const n = countActive(tree);
  addDataSheet(wb, n);
  addUnitsSheet(wb, tree);
  wb.views = [{ x: 0, y: 0, width: 10000, height: 20000, firstSheet: 0, activeTab: 1, visibility: "visible" }];
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function countActive(tree: UnitTree) {
  return tree.ordered.filter((u) => !u.archived).length;
}

export async function buildExport(ctx: LedgerCtx, ledger: LedgerType, query: unknown): Promise<Buffer> {
  const items = await listAllMembers(ctx, ledger, query);
  const tree = await loadUnitTree(db, ctx, ledger);
  const wb = new ExcelJS.Workbook();
  wb.creator = "Office Ledger";
  const ws = addDataSheet(wb, countActive(tree));
  // Hidden ID column: lets an edited export (e.g. corrected শপথের তারিখ) be imported back as updates.
  const idCol = ws.getColumn(ws.columnCount + 1);
  idCol.header = COLUMN_LABEL.code;
  idCol.key = "code";
  idCol.hidden = true;
  ws.getRow(1).getCell(idCol.number).font = { bold: true, color: { argb: "FFFFFFFF" } };
  for (const m of items) ws.addRow({ name: m.name, unit: m.unitPath, joiningDate: toDate(m.joiningDate), code: m.code });
  addUnitsSheet(wb, tree);
  addInstructions(wb, ledger);
  await audit(db, ctx, "member.export", "member", null, { after: { ledger, count: items.length } });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ---------------------------------------------------------------------------
// Import: parse → analyse → preview (stored) → confirm
// ---------------------------------------------------------------------------

/** `absent`: optional columns the file does not have; an update keeps the stored value for those. */
export type RawRow = { row: number; values: Partial<Record<ColKey, string>>; absent?: ColKey[] };
export type CellError = { column: string; message: string };
export type Change = { field: string; from: string | null; to: string | null };

export type PreviewRow = {
  row: number;
  kind: "NEW" | "UPDATE" | "UNCHANGED";
  status: "OK" | "DUPLICATE" | "ERROR";
  values: Partial<Record<ColKey, string>>;
  memberId?: string;
  changes: Change[];
  errors: CellError[];
  duplicates: DuplicateCandidate[];
  inFileDuplicates: number[];
};

export type ImportPreview = {
  batchId: string;
  ledger: LedgerType;
  fileName: string;
  summary: { total: number; new: number; update: number; unchanged: number; duplicate: number; error: number };
  rows: PreviewRow[];
};

function cellText(cell: ExcelJS.Cell): string {
  const v = cell.value;
  if (v == null) return "";
  if (v instanceof Date) return toISODate(v);
  if (typeof v === "object") {
    if ("result" in v) return v.result instanceof Date ? toISODate(v.result) : String(v.result ?? "");
    if ("richText" in v) return v.richText.map((t) => t.text).join("");
    if ("text" in v) return String(v.text);
    return "";
  }
  return String(v).trim();
}

/** Accepts YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY (Bangla digits too) and Excel serial numbers. */
export function parseDateCell(raw: string): string | null {
  const s = bnToEnDigits(raw).trim();
  if (!s) return null;
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(s)) {
    const [y, m, d] = s.split("-");
    const iso = `${y}-${m!.padStart(2, "0")}-${d!.padStart(2, "0")}`;
    return isValidISODate(iso) ? iso : null;
  }
  const dm = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (dm) {
    const iso = `${dm[3]}-${dm[2]!.padStart(2, "0")}-${dm[1]!.padStart(2, "0")}`;
    return isValidISODate(iso) ? iso : null;
  }
  if (/^\d{4,5}(\.\d+)?$/.test(s)) {
    const serial = Math.floor(Number(s));
    const d = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
    return toISODate(d);
  }
  return null;
}

/** Reads the uploaded workbook into raw rows. Throws on structural problems. */
export async function parseWorkbook(buf: Buffer): Promise<RawRow[]> {
  if (buf.length > MAX_IMPORT_BYTES) throw new AppError("VALIDATION", "ফাইলের আকার ৫ MB-এর বেশি হতে পারবে না");
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
    throw new AppError("VALIDATION", "শুধু .xlsx ফরম্যাটের Excel ফাইল গ্রহণযোগ্য");
  }
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
  } catch {
    throw new AppError("VALIDATION", "Excel ফাইলটি পড়া যায়নি। ফাইলটি নষ্ট বা ভুল ফরম্যাটের হতে পারে।");
  }
  const ws = wb.getWorksheet(DATA_SHEET) ?? wb.worksheets.find((w) => w.name !== UNITS_SHEET && w.name !== "নির্দেশনা");
  if (!ws) throw new AppError("VALIDATION", `'${DATA_SHEET}' শিট পাওয়া যায়নি`);

  const header = ws.getRow(1);
  const colIndex = new Map<ColKey, number>();
  const unknown: string[] = [];
  header.eachCell((cell, col) => {
    const t = cellText(cell).replace(/\s*\*\s*$/, "").trim().toLowerCase();
    if (!t) return;
    const def = COLUMNS.find((c) => c.header.toLowerCase() === t || c.aliases.includes(t));
    if (def) colIndex.set(def.key, col);
    else unknown.push(cellText(cell));
  });
  const missing = COLUMNS.filter((c) => c.required && !colIndex.has(c.key)).map((c) => c.header);
  if (missing.length) {
    throw new AppError("VALIDATION", `প্রয়োজনীয় কলাম পাওয়া যায়নি: ${missing.join(", ")}। Template ফাইল ব্যবহার করুন।`, {
      missingColumns: missing,
      unknownColumns: unknown,
    });
  }

  const absent = (["mobile", "department", "series"] as const).filter((k) => !colIndex.has(k));
  const rows: RawRow[] = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const values: Partial<Record<ColKey, string>> = {};
    let any = false;
    for (const [key, col] of colIndex) {
      if (!COLUMNS.find((c) => c.key === key)!.importable) continue;
      const t = cellText(row.getCell(col));
      if (t) {
        values[key] = t;
        any = true;
      }
    }
    if (!any) continue;
    rows.push(absent.length ? { row: r, values, absent } : { row: r, values });
    if (rows.length > MAX_IMPORT_ROWS) throw new AppError("VALIDATION", `একবারে সর্বোচ্চ ${MAX_IMPORT_ROWS}টি সারি Import করা যায়`);
  }
  if (!rows.length) throw new AppError("VALIDATION", "ফাইলে কোনো তথ্য পাওয়া যায়নি");
  return rows;
}

type Resolved = {
  create?: CleanCreate;
  update?: {
    memberId: string;
    personId: string;
    person: { name: string; mobile: string | null; department: string | null; series: string | null };
    transfer?: { orgUnitId: string; effectiveDate: string };
    joiningDate?: string;
  };
};

const personSchema = z.object(personFields);

/**
 * Classifies every row against the current database state. Pure read — it never
 * writes. Attendance and membership dates are never candidates for change.
 */
export async function analyseRows(tx: Tx, ctx: LedgerCtx, ledger: LedgerType, tree: UnitTree, raw: RawRow[]) {
  const today = todayISO();
  const out: (PreviewRow & { resolved: Resolved })[] = [];

  const codes = [...new Set(raw.map((r) => r.values.code?.trim().toUpperCase()).filter((c): c is string => !!c))];
  const existing = codes.length
    ? await tx.member.findMany({
        where: { accountId: ctx.accountId, ledgerType: ledger, status: "ACTIVE", person: { code: { in: codes } } },
        include: { person: true, assignments: { orderBy: { effectiveFrom: "desc" } } },
      })
    : [];
  const byCode = new Map(existing.map((m) => [m.person.code.toUpperCase(), m]));
  const seenCodes = new Map<string, number>();

  for (const { row, values, absent } of raw) {
    const errors: CellError[] = [];
    const errAt = (key: ColKey, message: string) => errors.push({ column: COLUMN_LABEL[key], message });

    const p = personSchema.safeParse({
      name: values.name ?? "",
      mobile: values.mobile ?? null,
      department: values.department ?? null,
      series: values.series ?? null,
    });
    if (!p.success) for (const i of p.error.issues) errAt(i.path[0] as ColKey, i.message);

    let unitId: string | null = null;
    if (!values.unit) errAt("unit", "সাংগঠনিক ইউনিট আবশ্যক");
    else {
      const u = tree.byPath.get(pathKey(values.unit));
      if (!u) errAt("unit", `"${values.unit}" নামে কোনো সক্রিয় ইউনিট আপনার কাঠামোতে নেই`);
      else unitId = u.id;
    }

    const joining = values.joiningDate ? parseDateCell(values.joiningDate) : null;
    if (!values.joiningDate) errAt("joiningDate", "শপথের তারিখ আবশ্যক");
    else if (!joining) errAt("joiningDate", "তারিখ বোঝা যায়নি (দিন/মাস/বছর দিন, যেমন 15/09/2026)");
    else if (joining > today) errAt("joiningDate", "শপথের তারিখ ভবিষ্যতের হতে পারে না");

    const transferDate = values.transferDate ? parseDateCell(values.transferDate) : null;
    if (values.transferDate && !transferDate) errAt("transferDate", "তারিখ বোঝা যায়নি (দিন/মাস/বছর দিন, যেমন 15/09/2026)");

    const code = values.code?.trim().toUpperCase();
    const base = { row, values, changes: [] as Change[], errors, duplicates: [] as DuplicateCandidate[], inFileDuplicates: [] as number[] };

    if (code) {
      if (seenCodes.has(code)) errAt("code", `এই আইডি ${seenCodes.get(code)} নম্বর সারিতেও আছে`);
      seenCodes.set(code, row);
      const m = byCode.get(code);
      const curUnit = m?.assignments[0]?.orgUnitId;
      if (!m || !curUnit || !tree.byId.has(curUnit)) {
        errAt("code", `এই আইডির কোনো সক্রিয় ${LEDGER_LABEL[ledger]} আপনার সীমার মধ্যে নেই`);
        out.push({ ...base, kind: "UPDATE", status: "ERROR", resolved: {} });
        continue;
      }
      // শপথের তারিখ: same checks as the edit form; the reason is shown per row.
      let newJoining: string | undefined;
      if (joining && joining <= today && joining !== toISODate(m.joiningDate)) {
        if (unitId && unitId !== curUnit) errAt("joiningDate", "একই সারিতে শপথের তারিখ ও ইউনিট একসাথে বদলানো যায় না; আগে একটি, পরে অন্যটি করুন");
        else {
          try {
            await checkJoiningDateChange(tx, ctx, m, joining);
            newJoining = joining;
          } catch (e) {
            errAt("joiningDate", (e as Error).message);
          }
        }
      }
      let transfer: { orgUnitId: string; effectiveDate: string } | undefined;
      if (unitId && unitId !== curUnit) {
        if (!transferDate) errAt("transferDate", "ইউনিট পরিবর্তনের জন্য কার্যকর তারিখ দিন");
        else if (transferDate > today) errAt("transferDate", "কার্যকর তারিখ ভবিষ্যতের হতে পারে না");
        else if (transferDate < toISODate(m.assignments[0]!.effectiveFrom)) errAt("transferDate", "কার্যকর তারিখ বর্তমান ইউনিটে যুক্ত হওয়ার আগের হতে পারে না");
        else {
          try {
            await assertNoHistoryImpact(tx, { accountId: ctx.accountId, ledgerType: ledger, unitIds: [curUnit, unitId], from: transferDate, to: null, memberId: m.id });
            transfer = { orgUnitId: unitId, effectiveDate: transferDate };
          } catch (e) {
            errAt("transferDate", (e as Error).message);
          }
        }
      }
      if (errors.length || !p.success) {
        out.push({ ...base, kind: "UPDATE", status: "ERROR", memberId: m.id, resolved: {} });
        continue;
      }
      // A column the file does not have (e.g. মোবাইল in an exported list) leaves that detail as it is.
      const keep = new Set(absent ?? []);
      const next = {
        ...p.data,
        mobile: keep.has("mobile") ? m.person.mobile : p.data.mobile,
        department: keep.has("department") ? m.person.department : p.data.department,
        series: keep.has("series") ? m.person.series : p.data.series,
      };
      const changes: Change[] = [];
      const cmp = (field: string, from: string | null, to: string | null) => {
        if ((from ?? "") !== (to ?? "")) changes.push({ field, from, to });
      };
      cmp(COLUMN_LABEL.name, m.person.name, next.name);
      cmp(COLUMN_LABEL.mobile, m.person.mobile, next.mobile);
      cmp(COLUMN_LABEL.department, m.person.department, next.department);
      cmp(COLUMN_LABEL.series, m.person.series, next.series);
      if (transfer) cmp(COLUMN_LABEL.unit, tree.byId.get(curUnit)!.path, `${tree.byId.get(transfer.orgUnitId)!.path} (${transfer.effectiveDate} থেকে)`);
      if (newJoining) cmp(COLUMN_LABEL.joiningDate, formatDMY(toISODate(m.joiningDate)), formatDMY(newJoining));
      const nameChanged = normalizeName(next.name) !== m.person.nameNormalized;
      const mobileChanged = normalizeMobile(next.mobile) !== m.person.mobileNormalized;
      let duplicates: DuplicateCandidate[] = [];
      if (nameChanged || mobileChanged || transfer) {
        [duplicates] = (await findDuplicates(
          tx,
          ctx.accountId,
          tree,
          ledger,
          [{ nameNormalized: normalizeName(next.name), mobileNormalized: normalizeMobile(next.mobile), unitId: unitId! }],
          [m.personId],
        )) as [DuplicateCandidate[]];
      }
      out.push({
        ...base,
        kind: changes.length ? "UPDATE" : "UNCHANGED",
        status: changes.length && duplicates.length ? "DUPLICATE" : "OK",
        memberId: m.id,
        changes,
        duplicates,
        resolved: changes.length ? { update: { memberId: m.id, personId: m.personId, person: next, transfer, joiningDate: newJoining } } : {},
      });
      continue;
    }

    // New member
    if (unitId && joining && joining <= today) {
      try {
        await assertNoHistoryImpact(tx, { accountId: ctx.accountId, ledgerType: ledger, unitIds: [unitId], from: joining, to: null });
      } catch (e) {
        errAt("joiningDate", (e as Error).message);
      }
    }
    if (errors.length || !p.success) {
      out.push({ ...base, kind: "NEW", status: "ERROR", resolved: {} });
      continue;
    }
    out.push({
      ...base,
      kind: "NEW",
      status: "OK",
      resolved: { create: { orgUnitId: unitId!, joiningDate: joining!, ...p.data } },
    });
  }

  // Duplicate detection for new rows: vs database and within the file.
  const newRows = out.filter((r) => r.kind === "NEW" && r.status === "OK");
  const probes = newRows.map((r) => ({
    nameNormalized: normalizeName(r.resolved.create!.name),
    mobileNormalized: normalizeMobile(r.resolved.create!.mobile),
    unitId: r.resolved.create!.orgUnitId,
  }));
  const dbDups = await findDuplicates(tx, ctx.accountId, tree, ledger, probes);
  newRows.forEach((r, i) => {
    const pr = probes[i]!;
    r.duplicates = dbDups[i]!;
    r.inFileDuplicates = newRows
      .filter((o, j) => j !== i && ((pr.mobileNormalized && probes[j]!.mobileNormalized === pr.mobileNormalized) || (probes[j]!.nameNormalized === pr.nameNormalized && probes[j]!.unitId === pr.unitId)))
      .map((o) => o.row);
    if (r.duplicates.length || r.inFileDuplicates.length) r.status = "DUPLICATE";
  });
  return out;
}

function summarise(rows: PreviewRow[]) {
  return {
    total: rows.length,
    new: rows.filter((r) => r.kind === "NEW" && r.status === "OK").length,
    update: rows.filter((r) => r.kind === "UPDATE" && r.status === "OK").length,
    unchanged: rows.filter((r) => r.kind === "UNCHANGED").length,
    duplicate: rows.filter((r) => r.status === "DUPLICATE").length,
    error: rows.filter((r) => r.status === "ERROR").length,
  };
}

const strip = (rows: (PreviewRow & { resolved: Resolved })[]): PreviewRow[] =>
  rows.map((r) => ({
    row: r.row,
    kind: r.kind,
    status: r.status,
    values: r.values,
    memberId: r.memberId,
    changes: r.changes,
    errors: r.errors,
    duplicates: r.duplicates,
    inFileDuplicates: r.inFileDuplicates,
  }));

const fingerprint = (rows: PreviewRow[]) => JSON.stringify(rows.map((r) => [r.row, r.kind, r.status, r.memberId ?? null, r.changes]));

export async function createImportPreview(ctx: LedgerCtx, ledger: LedgerType, buf: Buffer, fileName: string): Promise<ImportPreview> {
  assertLedgerAllowed(ctx, ledger);
  const raw = await parseWorkbook(buf);
  const tree = await loadUnitTree(db, ctx, ledger);
  const analysed = await analyseRows(db, ctx, ledger, tree, raw);
  const rows = strip(analysed);
  const batch = await db.importBatch.create({
    data: {
      accountId: ctx.accountId,
      userId: ctx.userId,
      ledgerType: ledger,
      expiresAt: new Date(Date.now() + 30 * 60_000),
      preview: { fileName: fileName.slice(0, 200), raw, fingerprint: fingerprint(rows) } as unknown as Prisma.InputJsonValue,
    },
  });
  await audit(db, ctx, "import.preview", "import_batch", batch.id, { after: { ledger, fileName, ...summarise(rows) } });
  return { batchId: batch.id, ledger, fileName, summary: summarise(rows), rows };
}

const confirmSchema = z.object({
  includeDuplicateRows: z.array(z.number().int()).optional().default([]),
  skipErrorRows: z.boolean().optional().default(false),
});

export async function confirmImport(ctx: LedgerCtx, batchId: string, input: unknown) {
  const opts = confirmSchema.parse(input ?? {});
  if (!/^[0-9a-f-]{36}$/i.test(batchId)) throw new AppError("NOT_FOUND", "Import পাওয়া যায়নি");
  return db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "import_batches" WHERE id = ${batchId}::uuid FOR UPDATE`;
      const batch = await tx.importBatch.findFirst({ where: { id: batchId, accountId: ctx.accountId, userId: ctx.userId } });
      if (!batch) throw new AppError("NOT_FOUND", "Import পাওয়া যায়নি");
      if (batch.status !== "PENDING") throw new AppError("CONFLICT", "এই Import ইতোমধ্যে সম্পন্ন বা বাতিল হয়েছে");
      if (batch.expiresAt.getTime() < Date.now()) throw new AppError("CONFLICT", "প্রিভিউয়ের মেয়াদ শেষ। ফাইলটি আবার আপলোড করুন।");
      assertLedgerAllowed(ctx, batch.ledgerType);
      const stored = batch.preview as unknown as { raw: RawRow[]; fingerprint: string; fileName: string };

      // Re-analyse against the current state; abort if anything changed since preview.
      const tree = await loadUnitTree(tx, ctx, batch.ledgerType);
      const analysed = await analyseRows(tx, ctx, batch.ledgerType, tree, stored.raw);
      if (fingerprint(strip(analysed)) !== stored.fingerprint) {
        throw new AppError("CONFLICT", "প্রিভিউয়ের পর ডাটাবেসের তথ্য পরিবর্তিত হয়েছে। ফাইলটি আবার আপলোড করে প্রিভিউ দেখুন।");
      }
      const errorRows = analysed.filter((r) => r.status === "ERROR");
      if (errorRows.length && !opts.skipErrorRows) {
        throw new AppError("VALIDATION", `${errorRows.length}টি সারিতে ভুল আছে। ফাইল সংশোধন করুন অথবা ভুল সারি বাদ দিয়ে Import করুন।`);
      }
      const apply = analysed.filter(
        (r) => r.status === "OK" || (r.status === "DUPLICATE" && opts.includeDuplicateRows.includes(r.row)),
      );

      const creates = apply.filter((r) => r.resolved.create).map((r) => r.resolved.create!);
      const created = creates.length ? await insertMembers(tx, ctx, batch.ledgerType, creates) : [];
      let updated = 0;
      for (const r of apply) {
        const u = r.resolved.update;
        if (!u) continue;
        await tx.person.update({
          where: { id: u.personId },
          data: {
            name: u.person.name,
            nameNormalized: normalizeName(u.person.name),
            mobile: u.person.mobile,
            mobileNormalized: normalizeMobile(u.person.mobile),
            department: u.person.department,
            series: u.person.series,
          },
        });
        if (u.joiningDate) {
          const m = await tx.member.findFirst({
            where: { id: u.memberId, accountId: ctx.accountId, ledgerType: batch.ledgerType },
            include: { assignments: { orderBy: { effectiveFrom: "desc" } } },
          });
          if (!m) throw new AppError("CONFLICT", "প্রিভিউয়ের পর ডাটাবেসের তথ্য পরিবর্তিত হয়েছে। ফাইলটি আবার আপলোড করে প্রিভিউ দেখুন।");
          await changeJoiningDate(tx, ctx, m, u.joiningDate);
        }
        if (u.transfer) {
          assertNotFuture(u.transfer.effectiveDate);
          await transferOne(tx, ctx, tree, u.memberId, u.transfer.orgUnitId, u.transfer.effectiveDate);
        }
        updated++;
      }
      const result = {
        created: created.length,
        updated,
        skippedDuplicates: analysed.filter((r) => r.status === "DUPLICATE").length - apply.filter((r) => r.status === "DUPLICATE").length,
        skippedErrors: errorRows.length,
        unchanged: analysed.filter((r) => r.kind === "UNCHANGED").length,
      };
      await tx.importBatch.update({ where: { id: batch.id }, data: { status: "CONFIRMED" } });
      await audit(tx, ctx, "import.confirm", "import_batch", batch.id, {
        after: { ledger: batch.ledgerType, fileName: stored.fileName, ...result, codes: created.map((c) => c.code) },
      });
      return result;
    },
    { timeout: 120_000 },
  );
}

export async function cancelImport(ctx: LedgerCtx, batchId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(batchId)) throw new AppError("NOT_FOUND", "Import পাওয়া যায়নি");
  const r = await db.importBatch.updateMany({
    where: { id: batchId, accountId: ctx.accountId, userId: ctx.userId, status: "PENDING" },
    data: { status: "CANCELLED" },
  });
  if (!r.count) throw new AppError("NOT_FOUND", "Import পাওয়া যায়নি");
  await audit(db, ctx, "import.cancel", "import_batch", batchId);
  return { cancelled: true };
}
