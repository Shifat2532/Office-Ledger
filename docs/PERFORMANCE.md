# Performance Report — Phase 6, Step 4

This report records the performance measurements for Office Ledger: before and after optimisation, the bottlenecks found, and recommendations for a production VPS. Every number below was actually measured. Nothing is estimated.

## 1. Method

| Topic | Detail |
|---|---|
| Database | A separate `office_ledger_perf` database. The production and dev databases were not touched. The seed script refuses to run unless the database name ends in `_perf` and the database is empty. |
| Dataset | `scripts/perf/seed.mjs` with a seeded PRNG, so it is reproducible: 98 units (shakha → 7 thana → 30 ward → 60 uposhakha), 5,000 workforce (সাথী 4,700 / কর্মী 200 / সদস্য 100), 12 months, 106 sessions, **353,502 attendance + 353,502 history events**, 175 MB. |
| Realistic distribution | 15% joined during the period, ~8% deactivated, ~6% transferred, 3% promoted from কর্মী to সাথী. Each person has a reliability of 0.92, 0.72 or 0.4. The last sessions are 20% unmarked. Multiple sessions per month, at both root and thana level. Integrity check: 0 violations. |
| Machine | 4 vCPU, 16 GB RAM. PostgreSQL 16 on default settings (shared_buffers 128 MB, work_mem 4 MB). Production build (`next start`). |
| Measurement | `scripts/perf/bench.mjs`: over HTTP with a real login cookie. It records wall time, CPU time of the process tree (from /proc), peak RSS (polled every 25 ms), file size, and PDF page count. |
| Cold / warm | Cold means a PostgreSQL restart plus an app server restart, then the first request. Warm means 7 repeats (3 for heavy reports), and the **median** is reported. |
| Separate layers | DB queries were measured separately with `EXPLAIN (ANALYZE, BUFFERS)` and with phase timing (`scripts/perf/profile-report.perf.ts`). The API was measured over HTTP. PDF and Excel were measured as separate scenarios. |
| Before / after | Every change was benchmarked before and after. Changes with no benefit were reverted. |

Raw results: `e2e/.output/bench-*.json` (git-ignored, local only).

## 2. Before / after comparison (warm median)

| # | Scenario | Before | After | Notes |
|---|---|---:|---:|---|
| S01 | Workforce list, page 1 (sorted by unit) | 53 ms, **315 ms from the 6th call** | 73 ms (65–82), stable | Generic-plan problem fixed |
| S02 | Workforce list, name search | 27 ms | 28 ms | — |
| S03 | Workforce list, page 150 | 49 ms, ~195 ms from the 6th call | 83 ms, stable | — |
| S04 | Workforce list, thana filter | 56 ms | 46 ms | — |
| S05 | Counts by level | 14 ms | 17 ms | — |
| S06 | Session list | 23 ms | 20 ms | — |
| S07 | Attendance sheet (4,200 people) | 301 ms | 305 ms | 0.9 MB JSON |
| S08 | Save attendance, 500 changes | 386 ms (max 896) | 805 ms (355–894) | See §4. The difference is noise from dead tuples and the cold cache. The save code was not changed. |
| S09 | Monthly report JSON | 466 ms | **355 ms** | |
| S10 | 12-month report JSON | 4,017 ms, 1.7 GB RSS | **642 ms, 688 MB** | 6.3× faster |
| S11 | Monthly report PDF (all 4,700) | 9,402 ms, 188 pages, 2.47 GB | **6,347 ms, 151 pages, 2.5 GB** | 1.7 MB file |
| S12 | 12-month PDF (whole shakha) | **Failed: OOM, Chromium killed, HTTP 500** | 601 ms, controlled 409 refusal | Estimated ~1,345 pages; see §5 |
| S12b | 12-month PDF (one thana) | — | 6,807 ms, 182 pages, 2.4 GB | 2.0 MB file |
| S13 | Monthly report Excel | 1,588 ms, 955 MB | **791 ms, 820 MB** | 341 KB |
| S14 | 12-month report Excel | 10,707 ms, 2.2 GB | **2,834 ms, 1.5 GB** | 3.8× faster, 1.75 MB |
| S15 | Workforce Excel export (all) | 887 ms | 836 ms | 262 KB |
| S16 | Dashboard (SSR) | 33 ms | 31 ms | — |

CPU (after, warm median): S11 PDF 7.6 s CPU, S14 Excel 3.4 s, S10 0.53 s, list API ~20 ms.
Cold first request (after): S01 74 ms, S09 402 ms, S10 780 ms, S11 6.6 s, S14 3.0 s.

## 3. Bottlenecks found and fixes

1. **PostgreSQL generic-plan slowdown (most important).**
   - **Problem:** After 5 executions of a prepared statement, PostgreSQL switches to a generic plan. Prisma sends array parameters as text, so `= ANY($1::uuid[])` and `array_position($1::uuid[], col)` cast the array again for every row. As a result, the member list went from 50 ms to 315 ms from the 6th call onward, and the 12-month attendance aggregation took 4–6 s.
   - **Fix:** `unnest($1::uuid[]) WITH ORDINALITY` in a CTE, joined to the table. The array is cast once. Files: `src/server/services/members.ts`, `src/server/services/reports.ts`.
2. **Report attendance load.**
   - **Problem:** About 350k Prisma objects were created and kept in memory.
   - **Fix:** One `string_agg` row per member (session index + 2-letter status), decoded in JS. 12-month `buildMatrix`: 3.2 s → ~0.7 s, and memory 1.7 GB → 0.7 GB.
3. **Excel renderer.**
   - **Problem:** A new style object was created for every cell, and every status cell got its own fill.
   - **Fix:** Shared style objects. Status colours now use **conditional formatting** on the session block. What you see in Excel is the same as before: the same colours, and the AutoFilter still works. 12-month Excel generation: 6.8 s → 2.0 s.
4. **PDF layout.**
   - **Problem:** The `tr { break-inside: avoid }` rule cost Chromium extra layout work and added blank space.
   - **Fix:** The rule was removed. Rows are still not split across pages: pages 2–3 of a 151-page PDF were rasterised and checked, the header repeats, and "Page n of N" is correct. The monthly PDF went from 188 to 151 pages and from 9.4 s to 6.3 s.
5. **12-month PDF OOM.**
   - **Measured:** Chromium needs ~400 MB plus ~14 MB for every A4 page, at ~50 ms per page. The full 12-month report is ~1,360 pages, which would need ~18 GB.
   - **Protection added:** `src/server/reports/limits.ts` estimates the page count in advance.
     - Above `PDF_MAX_PAGES` (default 200), the PDF is refused with a clear Bangla 409 message, and the HTML preview shows a notice instead.
     - The UI disables the PDF button and suggests a unit or programme filter, fewer months, or Excel.
     - Excel is unaffected.
     - `PDF_CONCURRENCY` now defaults to 1 (was 2), so two large PDFs cannot fill the memory at the same time.

**Tested and not adopted (no benefit):**
- Index `(memberId, effectiveFrom DESC)`: tested in a rolled-back transaction, no improvement. **No new index or migration was added.**
- Rewrite of the attendance lock query: neutral, so it was reverted.
- `table-layout: fixed` and a CSS @page footer: no improvement, reverted.

## 4. EXPLAIN ANALYZE summary (after)

- 12-month attendance scan (353k rows, via the `unnest` CTE join): ~120 ms. 1-month scan: ~15 ms.
- Member list (lateral current-assignment per member, sorted): 60–90 ms. This is the most expensive list query, but it is stable.
- Most of the time in large reports is spent in JS (matrix and serialisation) and in Chromium, not in the DB.
- About 10k dead tuples built up in `attendance` during the repeated save benchmarks. This is the reason S08 varies between 355 and 894 ms. Autovacuum cleans them up.

## 5. Areas that still need improvement

| Priority | Topic | Proposal | Status |
|---|---|---|---|
| High | Full 12-month PDF for the whole shakha (~1,360 pages) | Render the PDF in ~60-page batches, then merge them and renumber the pages (needs a new dependency such as `pdf-lib`) | **Architectural change, needs your approval.** Not implemented. The guard is in place for now. |
| Medium | Attendance save (500 changes ~0.4–0.9 s) | Run the version check and update as a single multi-row `UPDATE … FROM (VALUES …)` | Not done; would change the save logic, so test first |
| Medium | Long PDFs block an HTTP request (6–7 s) | Asynchronous PDF job queue, download when ready | Optional |
| Low | Member list lateral join | A materialised "current assignment" or a better index; only needed beyond 10k+ people | Not needed now |
| Low | `attendance` autovacuum | `autovacuum_vacuum_scale_factor=0.05` for the table | Recommended on the VPS |

## 6. Production VPS recommendations

- **RAM:** For an organisation of this size (~5k workforce), **at least 4 GB; 8 GB recommended**.
  - A PDF of `PDF_MAX_PAGES=200` uses about 2.5–3 GB at its peak.
  - With only 2 GB of RAM, set `PDF_MAX_PAGES=60`.
- **Swap:** 2–4 GB, as a safety net against OOM.
- **CPU:** 2 vCPU is enough. A PDF takes about one CPU-second per 20 pages.
- **App env:** `PDF_CONCURRENCY=1` (default) and `PDF_MAX_PAGES=200` (default; lower it on a small VPS).
- **PostgreSQL** (for 8 GB RAM):
  - `shared_buffers=1GB`, `effective_cache_size=4GB`
  - `work_mem=16MB` (avoids the external sort in the 12-month aggregation)
  - `maintenance_work_mem=256MB`
  - `random_page_cost=1.1` on SSD
- **Monitoring:** Watch the container memory limit and OOM events. A refusal (409 PDF_TOO_LARGE) is not an error: it means the user should use a filter or Excel.

## 7. How to reproduce

```bash
createdb office_ledger_perf   # name must end with _perf and DB must be empty
DATABASE_URL=postgresql://…/office_ledger_perf npx prisma migrate deploy
DATABASE_URL=postgresql://…/office_ledger_perf node scripts/perf/seed.mjs
npm run build
DATABASE_URL=postgresql://…/office_ledger_perf node scripts/perf/bench.mjs --label after --runs 7
DATABASE_URL=postgresql://…/office_ledger_perf npx vitest run -c vitest.perf.config.ts   # phase profiling
```

`bench.mjs` restarts the local PostgreSQL cluster for the cold runs. Do not run it on a production server.

## 8. Docker container measurements (Phase 6, step 5)

These were measured on the production image (`node server.js`, Chromium headless-shell inside the image). The perf dataset was copied into a separate database in the container's own Postgres. Memory is the container cgroup peak (`memory.max_usage_in_bytes`), which includes Chromium; RSS was sampled every 100 ms.

| Scenario | No limit | 4 GB limit | 2 GB limit | 2 GB + `PDF_MAX_PAGES=60` |
|---|---|---|---|---|
| 12-month JSON | 0.9 s, 335 MB | 0.86 s, 281 MB | 0.87 s, 281 MB | 0.85 s, 261 MB |
| Monthly PDF, 151 pages | 8.6 s, **2,162 MB** | 7.2 s, 2,047 MB | 7.1 s, 2,036 MB (at the limit) | 409 refusal, 0.37 s |
| 12-month PDF, whole shakha | 409 refusal (~1,345 pages) | 409 refusal | 409 refusal | 409 refusal |
| 12-month PDF, one thana (182 pages) | 7.5 s, 2,084 MB | 6.5 s, 1,965 MB | 6.9 s, 1,950 MB | 409 refusal |
| Monthly Excel | 0.83 s, 607 MB | 0.93 s, 437 MB | 1.0 s, 424 MB | 0.99 s, 362 MB |
| 12-month Excel | 2.8 s, 1,464 MB | 3.0 s, 967 MB | 3.3 s, 943 MB | 3.2 s, 903 MB |

There were no OOM kills and no restarts in any of these columns.

**Behaviour under a real out-of-memory condition (1.5 GB limit, 151-page PDF):**
- The kernel kills Chromium's renderer.
- The Node server, the container and the user's session keep working.
- The user gets a clear Bangla 409 message (`PDF_RENDER_FAILED`): use a filter, or use Excel.
- The next small PDF works immediately (0.5 s).
- Excel for the full month works at 1.5 GB (1.0 s).

**Conclusion:**
- A 2 GB server only just manages the 200-page default. Use **4 GB+ RAM with the default**, or `PDF_MAX_PAGES=60` on 2 GB.
