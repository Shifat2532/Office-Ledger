# Full Regression & Requirement Traceability (Phase 6, step 7)

This document records every approved requirement, the automated test that proves it, and the result of the final full regression run. All results were measured, not assumed.

## 1. How to run the full regression

```bash
npm run typecheck && npm run lint
npx vitest run                                   # unit + integration tests against PostgreSQL (TEST_DATABASE_URL)
BASE_URL=http://localhost:3000 npm run e2e        # foundation, ledger, programmes, attendance, reports, security
BASE_URL=http://localhost:3000 BASE_URL_NO_SIGNUP=http://localhost:3001 node e2e/security.e2e.cjs   # + closed sign-up checks
BASE_URL=http://localhost:3000 npm run e2e:responsive   # 390 / 768 / 1024 / 1366 / 1920 px
DATABASE_URL=… node scripts/check-integrity.mjs  # read-only data-integrity check
```

Requirements for the servers:

- `BASE_URL` must allow sign-up, because every suite creates its own fresh account.
- Sign-up is limited to 10 per hour per IP. The full E2E set uses about 8, so restart the server between repeated full runs.

## 2. Result of the final run

**Environment**
- A fresh database, `office_ledger_regression`, created with `prisma migrate deploy` and used only for this run.
- The production build (`next build` + `next start`).
- The dev and production databases were not used.

| Layer | Result |
|---|---|
| TypeScript (`tsc --noEmit`) | ✅ 0 errors |
| ESLint | ✅ 0 problems |
| Vitest (17 files) | ✅ 145 / 145 |
| E2E foundation (Phase 1, newly added to the repo) | ✅ 25 checks |
| E2E ledger (Phase 2) | ✅ 26 checks |
| E2E programmes (Phase 3) | ✅ 22 checks |
| E2E attendance (Phase 4) | ✅ 27 checks |
| E2E reports (Phase 5) | ✅ 33 checks |
| E2E security (step 2, incl. closed sign-up server) | ✅ 23 checks |
| E2E responsive (step 6, 5 viewports, incl. 5,000-person dataset) | ✅ 120 / 120, no warnings |
| Same 6 functional suites against the rebuilt **Docker production image** (isolated compose project, its own volume) | ✅ 156 checks, no console or server errors, integrity OK |
| Integrity check on the regression DB after all suites | ✅ 13 / 13, 0 violations |
| Console / page errors in every E2E suite | ✅ none |
| `npm audit --omit=dev` | 1 known advisory (zod 3). Deferred by your decision, unchanged |

## 3. Problems found by this regression and fixed

| # | Problem | How it was found | Fix | Proof |
|---|---|---|---|---|
| R1 | The Phase 1 browser E2E existed only outside the repository. It had no assertions and a hard-coded port and user. | Inventory of the test suites | New `e2e/foundation.e2e.cjs` with 25 assertions, added to `npm run e2e` | 25/25 |
| R2 | The dashboard ledger cards still said "উপস্থিতি ও রিপোর্ট পরবর্তী ধাপে যুক্ত হবে", a leftover Phase 1 placeholder, although attendance and reports exist. | Requirement matrix (§4) | Text removed | foundation E2E asserts the text is gone |
| R3 | The approved requirement *Dashboard → Attendance Summary* (master prompt §4) was never implemented. | Requirement matrix | Read-only current-month summary per ledger: programmes, উপস্থিত (লেটসহ), লেট, ছুটি, অনুপস্থিত. It uses the same visibility as the session list and the same counting rule as the sheet and reports. No schema or business-logic change. | `tests/dashboard.test.ts`: 3 tests, mutation-checked (both injected bugs are caught). reports E2E: dashboard numbers equal the monthly report's summary cards. |
| R4 | Monthly report: a note typed right after changing the list type or unit filter was lost. The notes editor unmounted while the report reloaded. | The responsive suite failed intermittently at 1366 px (2 of 9 runs). Reproduced deterministically: lost 5/6 times. | The notes editor stays mounted (notes depend only on the month) | 0/6 after the fix. Permanent regression check in reports E2E. |
| R5 | A type error in the new dashboard test was not noticed by Vitest, which does not type-check. | `tsc` in the regression run | The dashboard takes only the fields it needs | `tsc` passes |

Earlier wrong guesses, recorded for honesty:

- R4 was first thought to be CPU load from a parallel Docker build. Re-running without load reproduced it, so that explanation was rejected.
- A Docker build failure in this step came from the sandbox proxy port changing after a container restart. It was a sandbox-only build shim issue; the product's `Dockerfile` is unchanged.

## 4. Requirement traceability matrix

Sources:

- **MP** = the original master prompt (section number).
- **D1** = decisions approving the plan.
- **P2–P5** = the extra conditions given at the start of each phase.
- **P6** = Phase 6 decisions.

Test notation:

- **V:** a Vitest file > test.
- **E:** an E2E suite: check.

### Authentication, accounts, hierarchy (MP §3, Phase 1)

| Requirement | Evidence |
|---|---|
| Login and Sign-up pages | E foundation: wizard, wrong password, login; V `api.test` auth endpoints |
| Step 1: choose the level (শাখা/থানা/ওয়ার্ড/উপশাখা); the form changes with it | E foundation: "step 1 requires choosing a level"; V `auth.test` supports THANA / WARD / UPOSHAKHA as top level |
| Dynamic sub-units with counts, names and "add more" at every level | E foundation: summary shows root + counts per level; V `auth.test` "creates account, full hierarchy, closure rows…" |
| Structure management later: rename, add, add sub-units, remove | E foundation: add 2 wards, rename, delete empty, archive, restore; V `org.test` (9 tests) |
| Removing a unit with workforce or attendance: warning and integrity validation, history kept | V `org.test` "blocks deletion when the subtree has workforce data and reports the impact", "archives a subtree without touching its historical data" |
| Username, password, confirm password; the password is never stored in plain text | E foundation: mismatch rejected; V `auth.test` "uses argon2id and never stores plain text", "validates password rules and confirmation" |
| Secure authentication and sessions | V `auth.test` (only the token hash is stored, expired/forged sessions rejected, lockout); V `api.test` (HttpOnly cookie, server-side logout, CSRF, rate limit); E foundation: session revoked after logout |
| Every account's data is isolated | V `permission-matrix.test` "another account cannot reach any resource"; V isolation tests in org, members, programmes, attendance, reports and excel |
| Duplicate username refused | E foundation: 409, case-insensitive; V `auth.test` |

### Dashboard and navigation (MP §4–5)

| Requirement | Evidence |
|---|---|
| শাখা/থানা: three ledgers; ওয়ার্ড/উপশাখা: only কর্মী | E foundation: শাখা sees 3; a ওয়ার্ড account sees only কর্মী, cannot open the সাথী ledger (404) and its API is refused; V `members.test` / `programmes.test` "ward scope … only the কর্মী ledger" |
| Dashboard: organisation name, current month, total workforce, recent activity, quick actions | E foundation: dashboard checks |
| Dashboard: attendance summary | **Fixed in this step (R3).** V `dashboard.test`; E reports: equals the monthly report |
| Ledger sidebar: list, by-level list, programmes, attendance, monthly, multi-month | E responsive: navigation (all items reachable at every width) |
| Bangla UI, font and Unicode | E reports: Bangla font embedded in the PDF, correct Unicode; Docker step 5: conjuncts checked visually |

### Workforce (MP §6–7, P2)

| Requirement | Evidence |
|---|---|
| List with serial, name, organisation, department, series, joining date, action | E ledger; E responsive: members (table and cards) |
| Filters by level / unit, search, pagination | V `members.test` "filters by unit subtree, direct unit, level, status and searches"; E ledger: pagination, level filter, search |
| Add form; the unit dropdown shows the user's level and below | E ledger: add dialog; V `members.test` creation |
| Duplicate detection by name + unit or mobile, with an override (D1 §5) | V `members.test` "detects duplicates … allows an explicit override"; E ledger: duplicate by mobile |
| Permanent unique ID that survives promotion (P2.1) | V `members.test` "promotes কর্মী → সাথী → সদস্য keeping one person, one code"; E ledger: same ID after promotion |
| Full ledger-change history (P2.2) | V `members.test` promotion / reactivation; E ledger: history shows সাথী and সদস্য periods |
| Effective-dated assignment history on transfer (P2.3, MP §12) | V `members.test` transfers (3 tests) |
| Old months never change (P2.4) | V `members.test` history protection (3 tests); V `integrity.test` fingerprints; §5 below |
| Excel template, export, import with preview (new / update / duplicate) and row + column errors (MP §7, P2.5–6) | V `excel.test` (9 tests); E ledger: preview classes, row + column errors, confirm blocked while errors remain |
| Import never changes attendance or history (P2) | V `excel.test` "never changes attendance, joining dates or past months" |
| Bulk add / edit / unit assignment (P2.7) | V `members.test` bulk operations; E ledger: bulk add, bulk edit, bulk transfer |
| Account isolation and unit permission on every operation (P2.9, MP §15) | V `members.test` isolation (3 tests); V `permission-matrix.test`; V `security-scope.test` |
| Desktop and mobile UI (P2.10, MP §16) | E responsive (5 viewports) |

### Programmes (MP §8, P3)

| Requirement | Evidence |
|---|---|
| Add, edit, active / inactive, archive; separate per ledger | V `programmes.test` catalogue (5 tests); E programmes |
| Rename keeps history (P3) | V `programmes.test` "renaming keeps sessions, attendance and the session's original name" |
| Several sessions per month with separate dates (D1 §3) | V `programmes.test` "allows the same programme several times a month" |
| Archive instead of delete when used (P3) | V `programmes.test`; E programmes |
| Year / Month / Programme selector, defaulting to the current month (MP §9) | V `programmes.test` "period selector defaults to the current year and month"; E programmes |
| History lock; correction architecture present but dormant (P3) | V `programmes.test` history lock, four-eyes correction never unlocks without approval |

### Attendance (MP §9, P4)

| Requirement | Evidence |
|---|---|
| Sheet follows the paper layout; filters by থানা / ওয়ার্ড / উপশাখা / সকল | E attendance: PDF-style header, grouping, unit filter |
| P / ছুটি / অনুপস্থিত / লেট; one status per person per session; saved to the DB | V `attendance.test` "records one status per person…"; V `org.test` duplicate attendance prevented by a DB constraint |
| Correcting a status | Implemented as direct re-selection (pick another status at any time, or clear) instead of a separate edit mode, plus a per-cell change history. This was approved in Phase 4. V `attendance.test`; E attendance: "changing status replaces the previous one" |
| Late = present and also shown separately; no double counting | V `attendance.test` "late counts as present and separately; totals always add up"; E attendance |
| Unmarked shown separately (D1 §8) | V `reports.test` "unmarked vs N/A separate"; E attendance: all unmarked initially |
| Summary cards per programme | E attendance |
| Audit history of every change (P4) | V `attendance.test` "append-only, attributed history"; E attendance: cell history |
| Concurrent updates lose nothing (P4) | V `attendance.test` concurrency (3 tests) |
| Fast for hundreds of people (MP §16) | V `attendance.test` "marks 400 people in one request"; E attendance: click latency < 250 ms; performance report (4,200-person sheet: 305 ms) |
| Joining date: shown from the joining month only (MP §12) | V `attendance.test` roster follows the joining date; V `reports.test` |

### Reports (MP §10–13, P5)

| Requirement | Evidence |
|---|---|
| Monthly report: rows = people, columns = programmes, with date and month | V `reports.test` monthly; E reports: programme names as headers, separate date row |
| Multi-month report: each session identified by month and date | V `reports.test` multi-month; E reports: month headers |
| PDF A4 landscape, legend, multi-page, Bangla rendered correctly | V `reports.test` PDF (2 tests); E reports; Docker step 5 visual check |
| Excel export with formatting and filters | V `reports.test` Excel; E reports: AutoFilter, frozen header, 4 sheets |
| Notes (কর্মসূচি / পরামর্শ / সিদ্ধান্ত): add / edit / delete, included in the PDF | V `reports.test` notes; E reports: add / edit / delete; **R4 regression** |
| Preview before download | E reports; E responsive: report-preview |
| Reports never change history (P5) | V `reports.test` "generating reports never changes historical data" |
| Large PDFs refused safely (P6 decision) | V `pdf-limit.test`; Docker step 5 memory tests |

### Security, integrity, operations (MP §14–15, P6)

| Requirement | Evidence |
|---|---|
| Backend permission on every request; buttons hidden is not enough | V `permission-matrix.test`: a থানা admin and a foreign account make about 37 calls, all refused |
| CSRF, SQL injection, tampered cookies, stored XSS | V `permission-matrix.test`; E security: XSS on 11 pages |
| Password change and operator reset with audit (P6) | V `password.test` (8 tests); E security; Docker step 5 |
| `ALLOW_SIGNUP` off by default (P6) | V `password.test`; E security (second server) |
| DB constraints: no duplicate attendance, one active membership, hierarchy | V `integrity.test` inventory + 10 rejected direct writes; V `org.test` |
| Integrity check tool | V `integrity.test`; run on the regression DB: OK |
| Docker production image | Phase 6 step 5 report |
| Responsive | Phase 6 step 6 report and E responsive |

**Not covered by this step:**

- Multiple users per account (শাখা / থানা / ওয়ার্ড Admin, D1 §2): the database architecture and scoping are in place and tested through scoped contexts, but creating such users is Phase 7 by your decision.
- Deployment documentation, backup / restore and rollback are step 8.

## 5. Historical data stays unchanged (evidence)

- **Regression DB**, after every suite: the integrity check is OK. Its locked-month fingerprint machinery is itself tested in `integrity.test`.
- **Perf DB** (12 months, 353k attendance; used by the benchmarks, the Docker test and the responsive tests):
  - All 328,753 history events of the 11 locked months were written within the 43 seconds of seeding (10:10:34–10:11:17 UTC).
  - All 35,137 later changes, from the benchmarks, are in the current month.
  - No locked-month attendance row was updated after it was inserted.
  - A fingerprint snapshot (`check-integrity --json`) was taken during this step and compared again at its end, after the responsive run and the Docker tests: all 11 locked months are identical (0 changed).

## Browser Print / Save as PDF (added after Phase 6)

- **What it does:** a "প্রিন্ট / PDF হিসেবে সেভ" button on the monthly report, the multi-month report and the report preview. It opens `…/reports/<kind>?…&format=print` in a new tab.
- **Rendering:** the document is the same `renderReportHtml` output as the preview and the server PDF, plus:
  - a toolbar that is hidden when printing
  - print CSS: keeps cell colours, and adds a "Page n of N" footer in browsers with CSS page-margin boxes (Chrome/Edge 131+)
  - one hashed script that opens the print dialog after the Bangla font has loaded
- **Who renders:** the user's browser makes the PDF, so no Chromium runs on the server. For that reason the server-PDF page limit (`PDF_MAX_PAGES`) does not apply.
- **Audit:** each print view is recorded as `report.export` with `format: "print"`.
- **Server PDF:** unchanged.
- **Security headers:** the report route's own CSP for `format=html|print` was being overridden by the global CSP in `next.config.ts`. Those two formats now keep the route's strict CSP (`default-src 'none'`, plus only the hashed script for print). Every other path keeps the global headers unchanged.

| Check | Result |
|---|---|
| `tests/print-layout.test.ts` | ✅ 3 / 3: print text = preview, escaping, A4 landscape, font, repeated header, toolbar hidden in print, CSP hash, no page limit, audit |
| `e2e/print.e2e.cjs` (`npm run e2e:print`) | ✅ 30 checks, including a browser-made PDF (A4 landscape, 3 pages, Bangla font embedded, "Page n of N", header repeated, all rows, no toolbar), phone width, 401 without login |

## Manual list order (drag to reorder)

- **Migration `20261207090000_member_sort_order`:** additive only. It adds `members."sortOrder"` (INTEGER NOT NULL DEFAULT 0) and an index `(accountId, ledgerType, sortOrder)`. No existing row is updated.
- **Display order:** list, attendance sheet, monthly and multi-month reports, print, PDF and Excel all use unit order, then `sortOrder`, then the name. Rows that existed before the migration all have 0, so they keep the old name order until someone arranges the list.
- **New positions:**
  - People added afterwards go to the end of the list.
  - Re-activation returns a person to their previous position.
  - A ledger change puts the person at the end of the new ledger.
- **Arranging:** `/ledger/<ledger>/order`, via `GET` / `PUT /api/ledgers/<ledger>/members/order`.
  - Ways to move a person: drag with mouse or finger, the ▲/▼ buttons, or the arrow keys.
  - Nothing is stored until "ক্রম সংরক্ষণ করুন".
  - A save rewrites only `sortOrder`. `updatedAt`, dates, status and attendance stay the same.
  - Each save is audited as `member.reorder`.
  - Only active people in the caller's scope can be arranged. Their positions are exchanged among the slots they already hold, so everyone else keeps their place.
- **Neon / VPS schema fingerprint after this migration:** 173 lines, md5 `cbb4e6f61d89a6db005097ef8a3f17e0`. This uses the owner-agnostic query, without NOT-NULL rows and without the extension version. Counts: 65 con, 8 enum, 9 func, 57 idx, 5 mig, 3 seq, 18 table, 8 trigger.

| Check | Result |
|---|---|
| `tests/member-order.test.ts` | ✅ 4 / 4. Covers new-at-end, legacy name order, list/sheet/report/HTML order, nothing else changed, subset arrange, refusals (duplicate, foreign, wrong ledger, out of scope), re-activation and ledger change |
| `e2e/order.e2e.cjs` (`npm run e2e:order`) | ✅ 24 checks. Covers mouse drag, finger drag (touch events), ▲/▼, arrow keys, cancel, save and reload, the same order in list/sheet/report/print, 390 px layout, login required, CSRF |
| Full regression | ✅ Vitest 158 + 6 skipped, and 164/164 as `ledger_app`. E2E: foundation 25, ledger 26, programmes 22, attendance 27, reports 33, print 30, order 24, responsive 105/105, security 23. Integrity OK |

`e2e/ledger.e2e.cjs` now picks the bulk-edit people by ID/name instead of "the first two rows", because the list now follows the manual order.

## Flat units per ledger (step খ of the redesign)

- **Migration `20261208090000_unit_ledger`:**
  - Adds `org_units."ledgerType"`, which is NULL for the root and for older shared units.
  - Replaces the sibling-name unique index so that names are unique per parent **and ledger**. The new index uses `NULLS NOT DISTINCT`, so shared units keep the old rule. This index replacement was approved.
  - Adds index `(accountId, ledgerType)`.
  - Adds two triggers:
    - `org_units_ledger_validate`: a ledger unit sits directly under the root, has no sub-units, and its ledger never changes.
    - `member_assignments_ledger_validate`: a person can only be placed in a shared unit or a unit of their own ledger.
  - No data is updated.
- **App:**
  - Units are added per ledger on `/settings/structure`, renamed as "ইউনিট". The page shows tabs সদস্য / সাথী / কর্মী, and units can be added, renamed, moved ▲▼, and archived or restored.
  - The older multi-level tree is shown below the tabs only when an account has one.
  - Unit dropdowns, imports, the attendance sheet and reports of a ledger only see that ledger's units.
  - Sign-up is one step: the organisation's name and a login. No levels, no tree. After sign-up the user goes straight to the ইউনিট page.
  - The sign-up API still accepts a tree, so older-style accounts and the tests that need one keep working.
- **Schema fingerprint after this migration:** 179 lines, md5 `d6a8634fc86b5a47a505f2b96d093a39`. Counts: 65 con, 8 enum, 11 func, 58 idx, 6 mig, 3 seq, 18 table, 10 trigger.

| Check | Result |
|---|---|
| `tests/ledger-units.test.ts` | ✅ 6 / 6. Covers per-ledger names, sub-unit and ledger-change refusals (app and DB), wrong-ledger placement refused (app and DB), ledger-only lists and reports, unit reorder, and the old shared-name rule |
| Full regression | ✅ Vitest 164 + 6 skipped, and 170/170 as `ledger_app`. E2E: foundation 32 (new sign-up and units page; the older tree is tested on an API-created account), ledger 26, programmes 22, attendance 27, reports 33, print 30, order 24, responsive 105/105, security 23 |

## New attendance page (step ঘ of the redesign)

- **Migration `20261209090000_attendance_note`:**
  - Adds the nullable column `attendance."note"`, a comment of up to 200 characters.
  - Adds CHECK `attendance_note_length`.
  - No data is updated, and existing rows keep `note = NULL`.
- **App:**
  - Clicking a ledger (menu or dashboard) opens `/ledger/{ledger}`, the attendance page. At the top are:
    - month: the current month by default, plus the last 12 months
    - date: today by default
    - programme: the ledger's active programmes, chosen once and listed every month
  - People are grouped under their unit headings, in the manual order. Each row has:
    - উপস্থিত / ছুটি / অনুপস্থিত
    - লেট: a tick that works only with উপস্থিত and is stored as the old `LATE` status, so reports count it as present + late, as before
    - মন্তব্য: a comment
  - Bulk buttons "বাকি সবাই উপস্থিত / অনুপস্থিত".
  - Sticky summary and Save button at the bottom.
  - Reopening the page starts a fresh selection. Choosing a programme + date that was already taken opens that session for correction, and only changed rows are saved.
  - The session is created on the first Save, in the same transaction, so opening the page never leaves empty sessions.
  - The usual rules still apply:
    - future dates are refused
    - past months are read-only (history lock)
    - a person is listed only from the month they joined
    - concurrent edits are reported as conflicts instead of being overwritten
- **Schema fingerprint after this migration:** 181 lines, md5 `fa457ec48c03fa2024d0d09c8a744b06`. Counts: 66 con, 8 enum, 11 func, 58 idx, 7 mig, 3 seq, 18 table, 10 trigger. The only differences from the previous fingerprint are the CHECK constraint and the migration row.

| Check | Result |
|---|---|
| `tests/take-attendance.test.ts` | ✅ 4 / 4. Covers the roster by unit with nothing created, first save creates the session, notes, the same programme + date reusing the session, stale-edit conflicts, future / locked / wrong-ledger refusals, and the DB refusing notes over 200 characters |
| `e2e/take.e2e.cjs` | ✅ 23 / 23. Covers the ledger link, defaults, grouping, উপস্থিত + লেট + মন্তব্য, ছুটি + মন্তব্য, the unsaved-change prompt, save, reopen and correction, report counts, previous month read-only, and at 390 px: no sideways scroll, 40 px buttons, Save visible |
| Full regression | ✅ lint and `tsc` clean. Vitest 170 + 6 skipped, and 176/176 as `ledger_app`. E2E: foundation 32, ledger 30 (the ledger link now opens the attendance page), programmes 22, attendance 27, reports 33, print 30, order 24, responsive 105/105, security 23, take 23 |

## ⋮ menu, earlier attendance, comments in reports (step ঙ of the redesign)

No database change. The schema fingerprint stays at `fa457ec48c03fa2024d0d09c8a744b06`.

- **Ledger menu:** the left list and the horizontal strip are replaced by a top bar. It shows the ledger name, which links back to taking attendance, and a **⋮** button on the right. The ⋮ menu has these items:
  - উপস্থিতি নিন
  - আগের উপস্থিতি
  - তালিকা (যোগ / সম্পাদনা)
  - প্রোগ্রাম তালিকা
  - মাসিক রিপোর্ট
  - একাধিক মাসের রিপোর্ট
  - Excel Import

  "স্তরভিত্তিক তালিকা" is no longer in the menu, but its page still opens by address. "তালিকার ক্রম" stays on the list page.
- **আগের উপস্থিতি** is the former session list, renamed:
  - "খুলুন / সংশোধন" opens a whole-ledger session on the attendance page, with programme and date filled in. Past months are view-only there.
  - Older per-unit sessions still open their own sheet.
- **মন্তব্য in reports:** every report has a মন্তব্য column at the end with the person's comments for the period, for example "০৫/১২: অসুস্থ". The programme name is added when the report has more than one programme. The column appears in:
  - the in-app monthly and multi-month view
  - the preview, the server PDF and browser print, which all share the same HTML
  - Excel, as the last column with wrapped text

  All of it is escaped. The report engine reads comments with one extra small query and still never writes.
- **Labels:** "শাখা" and the other level labels are removed from the dashboard and the side menu.
  - The dashboard shows units per ledger, and its ledger cards open the attendance page.
  - The member list no longer shows Department / Series; the detail page shows them only for older records that have them.

| Check | Result |
|---|---|
| `tests/take-attendance.test.ts` | ✅ 5 / 5. New: comments in report JSON, HTML (escaped) and Excel |
| `e2e/take.e2e.cjs` | ✅ 26 / 26. New: the ⋮ menu items, আগের উপস্থিতি reopening the saved attendance, and the মন্তব্য column in the monthly report |
| `e2e/security.e2e.cjs` | ✅ 26. New: an XSS payload in a মন্তব্য stays text on the attendance page, the monthly view and the report preview |
| Full regression | ✅ lint and `tsc` clean. Vitest 171 + 6 skipped, and 177/177 as `ledger_app`. E2E: foundation 32, ledger 30, programmes 22, attendance 28, reports 33, print 30, order 24, responsive 105/105, security 26, take 26. The E2E changes only follow the new links: ledger cards and the session list open the attendance page, the ⋮ menu replaces the strip, and the bulk Department edit is checked via the API |

## Report totals, A4 portrait, notes per programme (after the redesign)

- **Report totals:** after the programme columns the report shows মোট প্রোগ্রাম, উপস্থিত, লেট, ছুটি, অনুপস্থিত, মন্তব্য.
  - মোট প্রোগ্রাম is the number of programmes that applied to the person.
  - উপস্থিত is a plain count (no more "১/২").
  - The বাকি column is gone from the in-app view, preview, PDF, print and Excel. The attendance page's running summary still shows বাকি while marking.
- **A4 portrait:** the server PDF, the preview and browser print are A4 portrait.
  - Wide reports are split into tables of at most 12 programme columns. The last table, which also carries the totals and মন্তব্য, has at most 5.
  - Notes are always printed below the tables.
  - The PDF page estimate was re-measured on portrait: about 40 rows per page, estimated with 36. For example, 200 rows × 4 programmes measured 6 pages (estimate 7), and 300 × 101 measured 63 (estimate 82).
  - Excel keeps its own page setup.
- **কর্মসূচি / পরামর্শসমূহ / সিদ্ধান্তসমূহ per programme:** three boxes on the attendance page, one item per line, saved with the same "সংরক্ষণ করুন" button.
  - A save may change only the notes, with no marks; the session is then created as on a first save.
  - Only boxes whose lines changed are rewritten, and each change is audit-logged (`session.notes`).
  - Locked past months and future dates are refused, as for attendance.
  - Lines are limited to 1000 characters and 50 lines per box.
  - No database change: the existing `notes` table already allows a note to belong to a session (`notes_exactly_one_parent`).
- **In reports**, each line shows its date and programme, for example "০৭/১২ সাপ্তাহিক বৈঠকঃ …". This applies to the monthly and multi-month views, the preview, PDF, print and Excel; Excel has a new "প্রোগ্রাম" column in its notes sheet.
  - Month-wide notes written earlier are kept unchanged and still shown.
  - The monthly page no longer has the month-wide notes editor; notes are read-only there.

| Check | Result |
|---|---|
| `tests/take-attendance.test.ts` | ✅ 7 / 7. New: notes saved alone or with marks, reopened, unchanged text not rewritten, a box emptied, audit, validation, locked month refused, notes in JSON / HTML (escaped) / Excel. Also checks the totals columns (HTML and Excel) and that বাকি is gone |
| `tests/reports.test.ts`, `pdf-limit`, `print-layout` | ✅ updated for A4 portrait (page size 595 × 842 pt, column split, re-measured page estimate) |
| `e2e/take.e2e.cjs` | ✅ 35. New: three note boxes, saved with the marks, kept on reopening, a note-only save, totals columns in the monthly report, read-only notes with date + programme, portrait PDF document |
| `e2e/reports.e2e.cjs` | ✅ 33. Notes are written on the attendance page and shown in the monthly report and the preview |
| `e2e/print.e2e.cjs` | ✅ 30. The browser-made PDF is A4 portrait. 70 rows now fit on 2 pages, which still checks the header repeating on page 2 |
| `e2e/foundation.e2e.cjs` | ✅ 32 (3 runs). The test now waits for the unit list to reload after the toast; that race was in the test, not in the app |
| Full regression | ✅ lint and `tsc` clean. Vitest 173 + 6 skipped, and 179/179 as `ledger_app`. E2E: foundation 32, ledger 30, programmes 22, attendance 28, reports 33, print 30, order 24, responsive 105/105 (no warnings), security 26, take 35. No database change; the schema fingerprint stays `fa457ec4…` |

## Date rule, two new ledgers, cleaner dashboard, compact ledger page

- **Date rule (changed at the owner's request):** every earlier month is open, with no history lock.
  - Attendance, notes, sessions and back-dated joining / transfer / removal dates are all allowed there.
  - Attendance can be taken ahead up to the last day of next month; later dates are refused.
  - Still enforced: a workforce change can never contradict attendance that is already recorded (`ATTENDANCE_CONFLICT`). `attendance_events` stays append-only, and every change is audit-logged.
  - In reports, a session taken ahead counts with its marks.
- **New ledgers:** সেক্রেটারিয়েট and দায়িত্বশীল বৈঠক, listed before সদস্য, সাথী, কর্মী.
  - Each has its own units, list, programmes, attendance and reports.
  - Promotion / ledger change stays between কর্মী, সাথী and সদস্য only.
  - Migration `20261224090000_more_ledgers` only adds two `LedgerType` enum values; no row, constraint or trigger changes. The schema fingerprint moves from `fa457ec4…` to `128bb583…`.
- **Dashboard:** shows only মোট জনশক্তি (সদস্য + সাথী + কর্মী), a count for each ledger, and one button per ledger.
  - Units, this month's attendance, recent activity and quick actions are removed.
- **Ledger page:** the month, date and programme controls sit in one compact row.
  - Opening a ledger shows the list of people only, with no attendance controls.
  - Picking a programme shows the marks, notes and save button.
  - The programme dropdown has "+ নতুন প্রোগ্রাম যোগ করুন": an inline name box that adds the programme and selects it.

| Check | Result |
|---|---|
| Vitest | ✅ 171 + 6 skipped, and 177/177 as `ledger_app`. The old lock tests now check the new rule: earlier months open, back-dated changes allowed, the limit at the end of next month, recorded attendance still protected. The dashboard test now checks the totals (3 tests → 1) |
| `e2e/take.e2e.cjs` | ✅ 42. New: list-only opening, a compact header (the list starts at 161 px), the previous month open, attendance taken for next month, two months ahead refused (409), adding a programme from the dropdown |
| `e2e/foundation.e2e.cjs` | ✅ 34. New: five ledgers in order, total workforce, a count per ledger, ledger buttons, and nothing else on the dashboard |
| Neon SQL rehearsal | ✅ on a separate cluster at the render-test2 state (fingerprint `fa457ec4…`, with e2e data loaded). A wrong fingerprint rolls everything back. The real run makes the fingerprint equal to a fresh install (`128bb583…`) with data unchanged. A second run stops. `prisma migrate status` is up to date, and `ledger_app` can use the new values |
| Full regression | ✅ lint and `tsc` clean. E2E: foundation 34, ledger 30, programmes 22, attendance 28, reports 33, print 30, order 24, responsive 105/105 (no warnings), security 26, take 42. No page errors |

## Denser attendance page, three-column Excel, no member IDs, one রিপোর্ট page, signs in reports

- **Attendance page on a phone:** each person takes two lines.
  - The first line has the name, লেট and a মন্তব্য icon; the second has উপস্থিত / ছুটি / অনুপস্থিত, still 40 px tall.
  - The মন্তব্য box opens from the icon, or shows by itself when the person already has a মন্তব্য.
  - The save bar is one line.
  - About 7–8 people fit on a 390 × 844 screen, up from 4–5. On a computer the মন্তব্য box stays on the right, as before.
- **Excel:** the template and the export have only নাম, সাংগঠনিক ইউনিট and যোগদানের তারিখ. The unit sheet has only the unit names.
  - Import only adds people. Rows matching existing people are flagged as duplicates.
  - Files from older versions, with আইডি and the other columns, are still read.
- **Member ID:** not shown anywhere in the app or in the Excel report.
  - Removed from the list, the member page, the order editor, the attendance sheet, the import preview, duplicate warnings and the report's Excel sheet.
  - The ID still exists in the database, and searching by it still works.
- **Units page:** only the per-ledger units, in five tabs. The older শাখা/থানা/ওয়ার্ড section is removed from the page; its units and their people are kept unchanged.
- **One "রিপোর্ট" page** replaces মাসিক and একাধিক মাসের রিপোর্ট in the ⋮ menu.
  - One selected month gives the monthly report; several months, up to 12, give the combined report.
  - Old `/monthly` and `/multi-month` links redirect to it.
- **Landscape:** reports with more than 12 programme columns are printed on A4 landscape (PDF, preview and print). Tables then hold up to 20 programme columns, and the last table, with the totals, up to 13.
  - Measured: 300 × 20 → 23 pages (estimated 27); 100 × 40 → 12 (16); 300 × 101 → 68 (79). Smaller reports stay portrait.
- **Signs instead of letters** in the app, preview, PDF, print and Excel: ✓ উপস্থিত (green), ✓• লেট (green tick, amber dot), ◐ ছুটি (blue), ⊖ অনুপস্থিত (red).
  - In the PDF and print they are drawn with CSS, so no font is needed. In the app they are SVG with a Bangla name for screen readers. In Excel they are text characters coloured by conditional formatting.
  - The session attendance sheet's "P" button now reads "উপস্থিত".
- No database change.

## Simpler report and list pages, month line

- **রিপোর্ট page:** only the year selector, the month buttons, the legend and the table.
  - Removed: the programme / list-type / unit selects, the summary boxes, the line under the title, and the কর্মসূচি / পরামর্শ / সিদ্ধান্ত list.
  - The report always covers the whole ledger, grouped by unit.
  - The PDF, print and Excel still include কর্মসূচি / পরামর্শ / সিদ্ধান্ত. The "too big for PDF" message no longer suggests filters.
- **Month line:** in a multi-month report, a thick black line marks where each new month starts. It appears in the app (2 px), the PDF/print (2 pt) and Excel (medium border).
- **Member lists, all ledgers:** only the search box.
  - Removed: the level, unit, status and order selects.
  - Inactive people are reached through a "নিষ্ক্রিয় …দের দেখুন" link under the list, for example to reactivate them.
  - A unit opened from "ইউনিটভিত্তিক সংখ্যা" is named above the list, with a "সবাইকে দেখুন" link.
- No database change.

## Download progress, শপথের তারিখ, no notes in the PDF, complete attendance before saving

- **Downloads** (report PDF / Excel, the preview's PDF / Excel, list Export / Template): the button shows a spinner and "তৈরি হচ্ছে…", and a "… তৈরি হচ্ছে, একটু অপেক্ষা করুন" toast stays until the file arrives. Errors are shown as a message. Without JavaScript the link still downloads.
- **শপথের তারিখ** replaces "যোগদানের তারিখ" in the app, Excel (template, export, report legend) and messages. Same stored value (`joiningDate`); Excel files with the old "যোগদানের তারিখ" header still import.
  - The add/edit form and bulk add now ask for it (default: the 1st of the current month).
  - A person's programmes count from that date: earlier ones show "—" and are not in their "মোট প্রোগ্রাম". This was already the rule; there was just no field to enter the date. Unit test added.
  - Moving the date past attendance already recorded for that person is refused, as before, so history is kept.
- **PDF / print:** কর্মসূচি / পরামর্শ / সিদ্ধান্ত are no longer printed, for one month or several. They remain in the Excel file's own sheet.
- **Attendance page:** saving is refused while anyone is unmarked.
  - The message names them (up to five, then "ও আরও N জন"), the rows are highlighted and the page scrolls to the first one.
  - A row leaves the list once it is marked. Nothing is stored until everyone is marked.
- **PDF page limit (`PDF_MAX_PAGES`) — memory measured** with the production standalone server plus Chromium (PSS):

  | PDF pages | Peak memory |
  |---|---|
  | 5 | ≈ 450 MB |
  | 10 | ≈ 515–520 MB |
  | 13 | ≈ 545 MB |
  | 16 | ≈ 550–570 MB |

  - After the first PDF, an idle Chromium stays at about 125–140 MB.
  - Lighter Chromium flags (`--disable-gpu`, `--renderer-process-limit=1`) did not help, and `--single-process` hung.
  - On a 512 MB host, 15 pages is above the limit, so the value is left to the operator.
- No database change.

## Day-first dates, closing dua, আনুগত্যের হার, multi-month PDF as totals, no "inactive" option

- **Dates** are shown day first: দিন/মাস/বছর, e.g. ২৪/১২/২০২৬.
  - Applies to member lists, the person page, sessions and programmes.
  - Date fields show the date the same way whatever the phone's language; tapping one opens the phone's own calendar.
  - Excel uses dd/mm/yyyy for the oath date and for programme dates. Imports accept DD/MM/YYYY as before, and also YYYY-MM-DD.
- **After saving attendance** a window shows the closing dua of the gathering:
  - সুবহানাকা আল্লাহুম্মা ওয়া বিহামদিকা …, in Arabic and Bangla, with its meaning
  - "জাযাকাল্লাহু খাইরান!"
  - It closes with "আমীন". Any earlier "সংরক্ষণ হয়নি …" message is cleared on a successful save.
- **আনুগত্যের হার** is a new column on the report page, the PDF/print and the Excel file, for one month or several.
  - Rate = (উপস্থিত incl. লেট + ছুটি) ÷ (উপস্থিত + ছুটি + ছুটি ছাড়া অনুপস্থিত).
  - Only absence without leave lowers it; a programme not yet marked counts neither way.
  - Shown as a whole percent. "—" if nothing is recorded.
- **Several months selected:** the PDF and print show one portrait table.
  - Columns: unit, name, মোট প্রোগ্রাম, উপস্থিত, লেট, ছুটি, অনুপস্থিত, আনুগত্যের হার.
  - There are no month-by-month programme columns, so the file is much smaller. The page estimate for the PDF limit follows this layout.
  - The report page and the Excel file still show each programme.
- **No "inactive" option:**
  - removed the নিষ্ক্রিয় button on a person's page
  - removed "নিষ্ক্রিয় করুন" for a selection
  - removed the "নিষ্ক্রিয় …দের দেখুন" link
  - Server behaviour and existing data are unchanged: anyone made inactive earlier stays as they were.
- No database change.

## Numbered boxes for unit names and কর্মসূচি / পরামর্শ / সিদ্ধান্ত

- The ইউনিট page's "নতুন ইউনিট" field and the attendance page's কর্মসূচি / পরামর্শসমূহ / সিদ্ধান্তসমূহ are now numbered boxes (১. ২. ৩. …), one item per box, instead of a free text area.
  - **Enter** or "+ আরেকটি" adds a box below.
  - **×** removes a box; Backspace in an empty box also removes it.
  - Pasting several lines fills several boxes.
- The unit button shows how many will be added ("৩টি ইউনিট যোগ করুন").
- A read-only (locked) programme shows the items as a numbered list.
- Stored values and parsing are unchanged (same newline-separated text). No database change.

## ব্যক্তিগত রিপোর্ট (one person's PDF from the report page)

- The রিপোর্ট page now ends every row with a **"PDF"** download, for one month or several. It gives that person's own report:
  - name, unit, oath date, branch
  - totals: মোট প্রোগ্রাম, উপস্থিত, লেট, ছুটি, অনুপস্থিত
  - **আনুগত্যের হার**
  - a month-wise table, when several months are selected
  - every programme that applied to the person, with its date, mark and মন্তব্য
- Built from the same report data, so numbers match the ledger report. Programmes before the oath date and other units' programmes are not listed.
- API: the same report URL with `person=<personId>&format=pdf` (or `html`).
  - Only a person who is a row of the caller's own report can be fetched; anything else returns NOT_FOUND.
  - Other formats are refused. The PDF page limit applies.
  - The download is written to the audit log.
- No database change.

## শপথের তারিখ সংশোধন via Excel (Export → edit → Import)

- "বর্তমান তালিকা Export" now also writes a **hidden আইডি column**. Edit the শপথের তারিখ cells in that file and import it: matched rows show as **সংশোধন** with old → new date. Nothing new is added, and unchanged rows stay unchanged.
- Each changed date goes through the same checks as the edit form (`checkJoiningDateChange`):
  - the date cannot be in the future
  - it cannot be after the person's first unit change
  - it cannot be changed for a person who came by a ledger change
  - it cannot hide or add recorded attendance (`assertNoHistoryImpact`)
- A refused row shows the reason. Other rows can be imported with "ভুল সারি বাদ দিয়ে".
- The oath date and the unit cannot both change in one row.
- Columns missing from the file (মোবাইল, Department, Series) keep their stored value. They are no longer cleared.
- Confirm re-checks against the database (fingerprint). It updates the membership and its first assignment together and writes an audit entry. Attendance stays byte-identical (tested).
- No schema change.

## Duplicate check per ledger group

- Before this change, the duplicate check (name+unit or mobile) looked at every person in the account. So a সাথী or সদস্য added to সেক্রেটারিয়েট or দায়িত্বশীল বৈঠক was flagged as DUPLICATE and could not be imported or added.
- Now `findDuplicates` takes the ledger and only compares within its group (`duplicateLedgerGroup`):
  - সদস্য / সাথী / কর্মী are checked together, as before.
  - সেক্রেটারিয়েট is checked alone.
  - দায়িত্বশীল বৈঠক is checked alone.
- This covers single add, bulk add, Excel import, edit and the live duplicate check.
- No schema change.
