import type { LedgerType } from "@prisma/client";
import { z } from "zod";
import { db } from "../db";
import { AppError } from "../errors";
import { audit } from "../audit";
import type { LedgerCtx } from "../services/scope";
import { buildMatrix, loadNotes, parseReportQuery } from "../services/reports";
import { renderReportHtml, type GroupLevel } from "./html";
import { renderReportXlsx } from "./xlsx";
import { htmlToPdf } from "./pdf";
import { pdfLimitInfo, pdfMaxPages } from "./limits";
import { personPdfPages, renderPersonReportHtml } from "./person";
import { toISODate } from "@/lib/dates";
import { toPrintDocument } from "./print";
import { toBnDigits } from "@/lib/bn";
import { LEDGER_SLUG } from "@/lib/org-levels";

export type ReportKind = "monthly" | "multi";
export type ReportFormat = "json" | "html" | "pdf" | "xlsx" | "print";

const groupSchema = z.enum(["", "THANA", "WARD", "UPOSHAKHA", "ALL"]).optional().default("");

/**
 * Builds a report from live data in the requested format. Read-only with respect
 * to all ledger data; only an audit entry is written for downloads.
 */
export async function generateReport(ctx: LedgerCtx, ledger: LedgerType, kind: ReportKind, format: ReportFormat, query: Record<string, string>) {
  const opts = parseReportQuery(kind, query);
  const g = groupSchema.safeParse(query.group ?? "");
  if (!g.success) throw new AppError("VALIDATION", "অবৈধ তালিকার ধরন");
  const groupLevel = g.data as GroupLevel;
  const matrix = await buildMatrix(ctx, ledger, opts);
  const notes = await loadNotes(ctx, ledger, opts.periods, matrix.sessions);
  if (query.person !== undefined) return personReport(ctx, ledger, kind, format, matrix, query.person);
  const pdf = pdfLimitInfo(matrix);
  if (format === "json") return { type: "json" as const, body: { ...matrix, notes, pdf } };
  const tooBig = `রিপোর্টটি PDF-এর জন্য অনেক বড় (আনুমানিক ${toBnDigits(pdf.estimatedPages)} পৃষ্ঠা; সর্বোচ্চ ${toBnDigits(pdf.maxPages)})। কম মাস নির্বাচন করুন, অথবা Excel ডাউনলোড করুন।`;
  if (!pdf.allowed && (format === "pdf" || format === "html")) {
    if (format === "pdf") throw new AppError("CONFLICT", tooBig, { reason: "PDF_TOO_LARGE", ...pdf });
    return {
      type: "html" as const,
      body: `<!doctype html><html lang="bn"><head><meta charset="utf-8"><title>PDF অনেক বড়</title></head><body style="font-family:sans-serif;padding:24px;color:#92400e;background:#fffbeb"><p>${tooBig}</p></body></html>`,
    };
  }

  const generatedAt = new Date();
  const html = renderReportHtml(matrix, notes, { groupLevel, generatedAt, kind });
  if (format === "html") return { type: "html" as const, body: html };

  const ym = opts.periods.map((p) => `${p.year}-${String(p.month).padStart(2, "0")}`);
  const auditExport = () =>
    audit(db, ctx, "report.export", "report", null, {
      after: { ledger, kind, format, months: ym, programmeId: opts.programmeId ?? null, unitId: opts.unitId ?? null, rows: matrix.rows.length },
    });
  // Browser print: the same document, paginated by the user's browser. No server
  // Chromium is involved, so the server-PDF page limit above does not apply.
  if (format === "print") {
    await auditExport();
    return { type: "print" as const, body: toPrintDocument(html) };
  }

  const base = `${LEDGER_SLUG[ledger]}-${kind === "monthly" ? "monthly" : "multi-month"}-report-${ym.length > 1 ? `${ym[0]}_to_${ym[ym.length - 1]}` : ym[0]}`;
  const body = format === "pdf" ? await htmlToPdf(html) : await renderReportXlsx(matrix, notes, { groupLevel, generatedAt });
  await auditExport();
  return { type: format, body, fileName: `${base}.${format}` };
}

/**
 * One person's report (PDF, or HTML for checks) for the same months as the ledger
 * report. The person must be a row of that report, i.e. in the caller's scope.
 */
async function personReport(ctx: LedgerCtx, ledger: LedgerType, kind: ReportKind, format: ReportFormat, matrix: Awaited<ReturnType<typeof buildMatrix>>, personId: string) {
  if (format !== "pdf" && format !== "html") throw new AppError("VALIDATION", "অবৈধ ফরম্যাট");
  const row = /^[0-9a-f-]{36}$/i.test(personId) ? matrix.rows.find((r) => r.personId === personId) : undefined;
  if (!row) throw new AppError("NOT_FOUND", "এই রিপোর্টে তাঁকে পাওয়া যায়নি");
  const pages = personPdfPages(matrix, row);
  if (format === "pdf" && pages > pdfMaxPages()) {
    throw new AppError("CONFLICT", `ব্যক্তিগত রিপোর্টটি PDF-এর জন্য অনেক বড় (আনুমানিক ${toBnDigits(pages)} পৃষ্ঠা; সর্বোচ্চ ${toBnDigits(pdfMaxPages())})। কম মাস নির্বাচন করুন।`);
  }
  const members = await db.member.findMany({
    where: { id: { in: row.memberIds }, accountId: ctx.accountId, ledgerType: ledger },
    select: { joiningDate: true },
    orderBy: { joiningDate: "asc" },
    take: 1,
  });
  const html = renderPersonReportHtml(matrix, row, { oathDate: members[0] ? toISODate(members[0].joiningDate) : null, generatedAt: new Date() });
  if (format === "html") return { type: "html" as const, body: html };
  const ym = matrix.periods.map((p) => `${p.year}-${String(p.month).padStart(2, "0")}`);
  const body = await htmlToPdf(html);
  await audit(db, ctx, "report.export", "report", null, { after: { ledger, kind, format, months: ym, person: personId } });
  const span = ym.length > 1 ? `${ym[0]}_to_${ym[ym.length - 1]}` : ym[0];
  return { type: "pdf" as const, body, fileName: `${LEDGER_SLUG[ledger]}-person-report-${personId.slice(0, 8)}-${span}.pdf` };
}
