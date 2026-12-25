import type { Matrix } from "../services/reports";
import { columnChunks, isLandscape } from "./html";

/*
 * Resource limits for PDF generation, measured on a 4-vCPU machine with the
 * production template (Phase 6 performance report; rows per page re-measured for
 * A4 portrait: ≈ 40, so 36 keeps the estimate on the safe side):
 *   Chromium needs ≈ 400 MB + ≈ 14 MB per A4 page and ≈ 50 ms per page.
 * A single huge report (e.g. 12 months × 4,700 people ≈ 1,400 pages) would need
 * ~18 GB and crash the process, so oversized PDFs are refused with guidance.
 */
export const ROWS_PER_PAGE = 36;
/** A4 landscape (more than 12 programme columns): measured ≈ 26–28 rows per page (300 × 20 → 23 pages, 300 × 101 → 68). */
export const ROWS_PER_PAGE_LANDSCAPE = 24;

export function pdfMaxPages(): number {
  const n = Number(process.env.PDF_MAX_PAGES);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 200;
}

/** Estimated A4 pages: every column chunk repeats all rows. */
export function estimatePdfPages(m: Pick<Matrix, "rows" | "sessions"> & { periods?: unknown[] }): number {
  // Several months: one portrait table of per-person totals.
  if ((m.periods?.length ?? 1) > 1) return Math.max(1, Math.ceil(m.rows.length / ROWS_PER_PAGE)) + 1;
  const chunks = columnChunks(m.sessions.length).length;
  const perPage = isLandscape(m.sessions.length) ? ROWS_PER_PAGE_LANDSCAPE : ROWS_PER_PAGE;
  return chunks * Math.max(1, Math.ceil(m.rows.length / perPage)) + 1;
}

export function pdfLimitInfo(m: Pick<Matrix, "rows" | "sessions"> & { periods?: unknown[] }) {
  const estimatedPages = estimatePdfPages(m);
  const maxPages = pdfMaxPages();
  return { estimatedPages, maxPages, allowed: estimatedPages <= maxPages };
}
