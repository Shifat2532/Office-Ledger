import type { LedgerType } from "@prisma/client";
import { z } from "zod";
import { db } from "../db";
import { AppError } from "../errors";
import { audit } from "../audit";
import { parse } from "../validate";
import { assertLedgerAllowed, type LedgerCtx } from "./scope";
import { loadNotes, NOTE_KINDS } from "./reports";

/*
 * কর্মসূচি / পরামর্শ / সিদ্ধান্ত for a monthly report. Notes belong to the
 * caller's own scope unit (a thana's notes are separate from the shakha's).
 * They are commentary written about a month, often after it ends, so they stay
 * editable for past months too; every change is audit-logged. Attendance and
 * other historical data are never touched here.
 */

const MAX_PER_KIND = 50;
const period = { year: z.coerce.number().int().min(2000).max(2100), month: z.coerce.number().int().min(1).max(12) };
const content = z
  .string({ required_error: "লেখা আবশ্যক" })
  .transform((s) => s.normalize("NFC").trim())
  .pipe(z.string().min(1, "লেখা আবশ্যক").max(1000, "সর্বোচ্চ ১০০০ অক্ষর"));
const addSchema = z.object({ ...period, kind: z.enum(NOTE_KINDS), content });
const updateSchema = z.object({ content });

export async function listNotes(ctx: LedgerCtx, ledger: LedgerType, query: unknown) {
  assertLedgerAllowed(ctx, ledger);
  const q = parse(z.object(period), query);
  return (await loadNotes(ctx, ledger, [q]))[0]!;
}

export async function addNote(ctx: LedgerCtx, ledger: LedgerType, input: unknown) {
  assertLedgerAllowed(ctx, ledger);
  const d = parse(addSchema, input);
  return db.$transaction(async (tx) => {
    const report = await tx.monthlyReport.upsert({
      where: { accountId_ledgerType_orgUnitId_year_month: { accountId: ctx.accountId, ledgerType: ledger, orgUnitId: ctx.scopeOrgUnitId, year: d.year, month: d.month } },
      create: { accountId: ctx.accountId, ledgerType: ledger, orgUnitId: ctx.scopeOrgUnitId, year: d.year, month: d.month },
      update: {},
    });
    const count = await tx.note.count({ where: { monthlyReportId: report.id, kind: d.kind } });
    if (count >= MAX_PER_KIND) throw new AppError("VALIDATION", `প্রতিটি অংশে সর্বোচ্চ ${MAX_PER_KIND}টি লেখা যুক্ত করা যায়`);
    const max = await tx.note.aggregate({ where: { monthlyReportId: report.id, kind: d.kind }, _max: { sortOrder: true } });
    const n = await tx.note.create({ data: { monthlyReportId: report.id, kind: d.kind, content: d.content, sortOrder: (max._max.sortOrder ?? -1) + 1 } });
    await audit(tx, ctx, "note.create", "note", n.id, { after: { ledger, year: d.year, month: d.month, kind: d.kind, content: d.content } });
    return { id: n.id, kind: n.kind, content: n.content, sortOrder: n.sortOrder };
  });
}

async function getOwnNote(ctx: LedgerCtx, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError("NOT_FOUND", "লেখা পাওয়া যায়নি");
  const n = await db.note.findFirst({
    where: { id, monthlyReport: { accountId: ctx.accountId, orgUnitId: ctx.scopeOrgUnitId } },
    include: { monthlyReport: true },
  });
  if (!n || !n.monthlyReport) throw new AppError("NOT_FOUND", "লেখা পাওয়া যায়নি");
  assertLedgerAllowed(ctx, n.monthlyReport.ledgerType);
  return n;
}

export async function updateNote(ctx: LedgerCtx, id: string, input: unknown) {
  const d = parse(updateSchema, input);
  const n = await getOwnNote(ctx, id);
  return db.$transaction(async (tx) => {
    const u = await tx.note.update({ where: { id: n.id }, data: { content: d.content } });
    await audit(tx, ctx, "note.update", "note", n.id, { before: { content: n.content }, after: { content: u.content } });
    return { id: u.id, kind: u.kind, content: u.content, sortOrder: u.sortOrder };
  });
}

export async function deleteNote(ctx: LedgerCtx, id: string) {
  const n = await getOwnNote(ctx, id);
  return db.$transaction(async (tx) => {
    await tx.note.delete({ where: { id: n.id } });
    await audit(tx, ctx, "note.delete", "note", n.id, {
      before: { kind: n.kind, content: n.content, year: n.monthlyReport!.year, month: n.monthlyReport!.month },
    });
    return { deleted: true };
  });
}
