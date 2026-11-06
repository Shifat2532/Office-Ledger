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
import { LEDGER_SLUG } from "@/lib/org-levels";

export type ReportKind = "monthly" | "multi";
export type ReportFormat = "json" | "html" | "pdf" | "xlsx";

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
  const notes = await loadNotes(ctx, ledger, opts.periods);
  if (format === "json") return { type: "json" as const, body: { ...matrix, notes } };

  const generatedAt = new Date();
  const html = renderReportHtml(matrix, notes, { groupLevel, generatedAt, kind });
  if (format === "html") return { type: "html" as const, body: html };

  const ym = opts.periods.map((p) => `${p.year}-${String(p.month).padStart(2, "0")}`);
  const base = `${LEDGER_SLUG[ledger]}-${kind === "monthly" ? "monthly" : "multi-month"}-report-${ym.length > 1 ? `${ym[0]}_to_${ym[ym.length - 1]}` : ym[0]}`;
  const body = format === "pdf" ? await htmlToPdf(html) : await renderReportXlsx(matrix, notes, { groupLevel, generatedAt });
  await audit(db, ctx, "report.export", "report", null, {
    after: { ledger, kind, format, months: ym, programmeId: opts.programmeId ?? null, unitId: opts.unitId ?? null, rows: matrix.rows.length },
  });
  return { type: format, body, fileName: `${base}.${format}` };
}
