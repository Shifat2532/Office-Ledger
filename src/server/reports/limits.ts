import type { Matrix } from "../services/reports";
import { COLS_PER_TABLE } from "./html";

/*
 * Resource limits for PDF generation, measured on a 4-vCPU machine with the
 * production template (Phase 6 performance report):
 *   Chromium needs ≈ 400 MB + ≈ 14 MB per A4 page and ≈ 50 ms per page.
 * A single huge report (e.g. 12 months × 4,700 people ≈ 1,400 pages) would need
 * ~18 GB and crash the process, so oversized PDFs are refused with guidance.
 */
export const ROWS_PER_PAGE = 28;

export function pdfMaxPages(): number {
  const n = Number(process.env.PDF_MAX_PAGES);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 200;
}

/** Estimated A4 pages: every column chunk repeats all rows. */
export function estimatePdfPages(m: Pick<Matrix, "rows" | "sessions">): number {
  const chunks = Math.max(1, Math.ceil(m.sessions.length / COLS_PER_TABLE));
  return chunks * Math.max(1, Math.ceil(m.rows.length / ROWS_PER_PAGE)) + 1;
}

export function pdfLimitInfo(m: Pick<Matrix, "rows" | "sessions">) {
  const estimatedPages = estimatePdfPages(m);
  const maxPages = pdfMaxPages();
  return { estimatedPages, maxPages, allowed: estimatedPages <= maxPages };
}
