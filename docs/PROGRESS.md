# Progress

## Phase 1: Foundation ✅

**Built**
- Project setup: Next.js 15, TypeScript strict, Tailwind 4, Prisma 6, PostgreSQL 16, ESLint, Vitest.
- Full database schema for all phases. The initial migration includes raw-SQL integrity rules: hierarchy trigger, closure table, one root per account, unique sibling names, no overlapping assignments, unique attendance per session and member.
- Authentication: Argon2id hashing, DB-backed sessions (token stored hashed), HttpOnly/SameSite cookies, logout revocation, account lockout, per-IP rate limiting, CSRF origin check, security headers.
- Sign-up wizard in 3 steps:
  1. Select the level.
  2. Build the dynamic tree: enter a count to generate name fields, use "আরও যুক্ত করুন", nest optional sub-levels.
  3. Enter username, password and confirm password.

  The account, all units and the owner user are created in one transaction.
- Structure settings: view the tree, add units (several at once), rename, check impact, archive the subtree, restore, and delete permanently. Permanent delete works only when no data references the subtree.
- Dashboard (real data only): organisation name, current month, total workforce, unit counts, ledger modules by level, recent activity from the audit log, quick actions.
- Multi-user-ready: `users.scopeOrgUnitId` and `role` (`ACCOUNT_OWNER` / `UNIT_ADMIN`). All services already enforce scope by subtree.
- Docker multi-stage image, docker compose (db + migrate job + app), `.env.example`, README, ARCHITECTURE.

**Tested**: 43 automated tests against real PostgreSQL. A browser E2E run covered sign-up, structure editing, archive and restore, login and logout, and the mobile layout.

**Not yet**: ledger pages (Phase 2), and the UI for creating additional unit admins (the schema and permission layer are ready).

## Phase 2: Workforce Management ✅

**Built**
- **Permanent identity.** A new `persons` table holds each person's permanent code (`M-00001`, per account). Each period in a ledger is a membership row, so promotion keeps the same person and code. The migration converts existing rows without losing data.
- **Ledger modules.** Each ledger has its own sidebar: list, level-wise list, Excel Import, plus placeholders for Phases 3–5. Ledgers follow the level rule: শাখা/থানা get all three, ওয়ার্ড/উপশাখা get only কর্মী.
- **Workforce list:**
  - Columns: serial number, name and ID, organisation path, Department, Series, joining date, actions.
  - Filters: all, by level (থানা/ওয়ার্ড/উপশাখা), by unit (subtree or direct only), by status.
  - Search by name, ID or mobile. Sort by unit, name, ID or joining date.
  - Pagination with 25/50/100/200 rows per page. Filters are kept in the URL.
  - Desktop shows a table; mobile shows cards.
- **Add and edit** with duplicate warning (name + unit, or mobile) and an explicit "save anyway" option.
- **Bulk operations:**
  - Bulk add: a multi-row grid with per-row errors and duplicates.
  - Bulk edit of Department/Series.
  - Bulk unit assignment with an effective date.
  - Bulk deactivation.
  - All bulk operations are all-or-nothing.
- **Unit transfer** with an effective date. The old assignment closes the day before, and the new one opens from that date.
- **Ledger change and promotion, deactivation, reactivation.** The member page shows the full timeline of ledger periods and unit assignments.
- **History guard:** changes can't alter sessions from past months or contradict recorded attendance.
- **Excel:**
  - Template with a unit-list sheet, dropdown validation and instructions.
  - Export of the current filter, which can be re-imported.
  - Import:
    1. Upload.
    2. Full preview: new, update (field-by-field diff), unchanged, duplicate (against the database and within the file) and error, with **row + column** messages.
    3. Confirm. You can include specific duplicate rows or skip error rows. The file is re-checked and saved in one transaction.
  - Import never touches attendance, joining dates or status.

**Tested**
- 74 Vitest tests against real PostgreSQL. They cover account isolation, thana scope and ward ledger rules on every operation, the history guard, promotions, bulk operations, the Excel round-trip and import classification. They also check that attendance is byte-identical after an import.
- Browser E2E (`e2e/ledger.e2e.cjs`), desktop 1366px plus mobile 390px. It checks there is no horizontal scroll and no console errors.

**Not yet**: programme list (Phase 3), attendance (Phase 4), reports and PDF (Phase 5).

## Phase 3: Programme Management ✅

**Built**
- Each ledger (সদস্য, সাথী, কর্মী) has its own programme catalogue. You can create, edit (name and description), activate/deactivate, reorder, archive, restore and delete. Delete works only when the programme has no sessions; otherwise it must be archived. Suggested names appear when the list is empty.
- Renaming is safe for history. Sessions and attendance link to the programme by id, and each session also keeps the name it was created under. The UI shows that original name when it differs.
- Sessions (one per occasion):
  - The same programme can be held several times a month, each time with its own date, org unit and optional title.
  - Duplicates on the same day and unit are blocked.
  - Each session shows attendance counts, ready for Phase 4.
- Year / Month / Programme selector (a reusable component). It defaults to the current year and month, has previous/next month buttons, and keeps the selection in the URL. The page shows per-programme counts for the month.
- History lock is unchanged. Past-month sessions can't be created, edited or deleted, and they show a lock badge and banner. A session's date and unit are frozen once attendance exists.
- Dormant historical-correction architecture: `history_corrections` table (with a four-eyes CHECK), a `users.permissions` column, and the central `history-policy.ts` gate. It is not reachable through any API, so nobody can change history yet.
- Permissions: programme ownership by unit. A thana admin uses shakha programmes read-only, manages their own, and sees only their own subtree's sessions plus ancestor sessions (read-only). Account isolation and ledger-by-level rules are enforced in the backend, with DB triggers as a backstop.
- Database ready for Phases 4–5: `attendance(sessionId, status)` index, session name snapshot, `monthly_reports` and `notes` tables.

**Tested**: 89 Vitest tests (15 new for Phase 3: catalogue, rename-safety, archive/delete/restore, sessions, lock, permissions, the dormant correction gate, HTTP). Browser E2E `e2e/programmes.e2e.cjs` passes on desktop (1366px) and mobile (390px). The Phase 2 E2E suite was re-run as regression.

**Not yet**: attendance sheet (Phase 4); reports and PDF (Phase 5).

## Phase 4: Attendance System ✅

**Built**
- **Attendance sheet modelled on the paper "কার্য বিবরণী":**
  - Header with branch, month, programme, date, unit and total count.
  - Names grouped by unit with counts, continuous serial numbers, and totals at the bottom.
  - Grouping options: unit-wise, থানা-wise, ওয়ার্ড-wise, উপশাখা-wise, or everyone.
- **Status buttons** P / ছুটি / অনুপস্থিত / লেট, one tap each. Taps save automatically. Each row has a clear (×) button back to unmarked and a per-cell change-history button.
- **Summary cards:** total, present (incl. late), late, leave, absent and unmarked, updated live. The rule `total = present + leave + absent + unmarked` always holds.
- **Search, filters and bulk actions:**
  - Search by name or ID; filter by unit or group and by status.
  - Bulk set for selected or all visible rows.
  - "Mark the rest absent" in one click.
- **One status per person per session**, enforced by a DB unique constraint and the service.
- **Concurrency safety:** per-cell versions from a global sequence, row locks and insert-conflict handling. A stale write comes back as a highlighted conflict with the latest value; nothing is silently lost.
- **Audit history:** an append-only `attendance_events` table filled by a DB trigger (from → to, by whom, when), plus summary audit logs.
- **Scope:** a thana admin sees and marks only their part of a shakha-wide session. Other accounts get 404.
- **Monthly view:**
  - Person × session matrix, like the paper form, with "প্রোগ্রামের তারিখ" and "মোট উপস্থিতি" rows.
  - Per-person totals and an overall summary.
  - Joining date and transfers respected (cells before joining show "—").
  - Legend and programme filter.
- **Locks:** past months are read-only and future sessions can't be marked yet.

**Tested**
- 105 Vitest tests, 16 of them new for attendance. They cover counting, upsert and clear, the audit trail and append-only rule, stale and parallel concurrency including the clear-and-remark (ABA) case, the roster under joining, deactivation and transfer, locks, scope and isolation, DB integrity triggers, 405-row bulk speed, the monthly matrix totals, and HTTP.
- Browser E2E `e2e/attendance.e2e.cjs` with 480 people on desktop and mobile:
  - The sheet opens in about 0.3 s and click-to-highlight takes under 10 ms.
  - Bulk actions work.
  - Totals still reconcile after a page reload.
  - Two admins working at the same time lose nothing.
  - The change history dialog works.
  - The monthly matrix renders.
  - Mobile has no horizontal page scroll.
- The Phase 2 and Phase 3 E2E suites were re-run as regression.

**Moved to Phase 5 (as agreed)**: কর্মসূচি / পরামর্শ / সিদ্ধান্ত, PDF and Excel report export, and the multi-month report.

## Phase 5: Reporting ✅

**Built**
- **Monthly report:**
  - Person × session matrix from live data. Programme names are column headers, with separate "প্রোগ্রামের তারিখঃ" and "মোট উপস্থিতিঃ" rows.
  - Per-person totals for present (incl. late), late, leave, absent and unmarked.
  - Summary cards, with "not applicable" counted separately from "unmarked".
  - Programme filter, unit (subtree) filter, and grouping by unit, thana, ward, uposhakha or all.
- **Multi-month report:**
  - Choose up to 12 months; the default is the last three.
  - A month header row identifies each session's month, plus programme and date.
  - Rows follow joining dates and assignment history, and use the unit held at the end of the range.
- **কর্মসূচি / পরামর্শ / সিদ্ধান্ত:** add, edit and delete per month, audited and scoped to the admin's unit. They appear in the preview, the PDF (right-hand column as on the paper form, or below for wide reports) and the Excel file.
- **PDF:**
  - A4 landscape, following the reference layout: title "… কার্য বিবরণী- YYYY", the branch, month and total lines, grouped unit cells "নাম (n)", notes, legend, summary, and "Page x of y".
  - Noto Sans Bengali is embedded, and wide reports are split into column chunks.
- **Preview before download:** the exact same HTML is shown in a sandboxed iframe, with PDF and Excel buttons.
- **Excel:** formatted report with AutoFilter, frozen panes and colour-coded cells, plus summary, notes and legend sheets.
- **Docker:** the runtime image installs headless Chromium for PDFs. Fonts are traced into the standalone build.

**Bangla rendering verified for real**: `pdffonts` shows NotoSansBengali embedded (subset). `pdftotext` returns correct Unicode for names with conjuncts (আব্দুল্লাহ, সাব্বির, বদরুদ্দিন, মোঃ, প্রশিক্ষণ). Rasterised pages were inspected visually.

**Tested**: 116 Vitest tests, 11 of them new. They cover the engine, joining date and transfers, unmarked vs N/A, filters, isolation, notes CRUD and scope, HTML escaping, a real PDF (page size, fonts, text), the wide multi-month PDF, Excel structure, the guarantee that history is unchanged after generating every format, and parameter validation. The browser E2E `e2e/reports.e2e.cjs` passes on desktop and mobile, and all four E2E suites were re-run.

**Fixed along the way**: download links used an empty `download` attribute and non-ASCII file names. Chromium saved those files as "download"; names are now ASCII and meaningful.

## Phase 6: Production Readiness & Final Audit

### Step 1: Phase 5 verification ✅
Local HEAD and `origin/claude/office-ledger-app-xl50i3` are both `e324993`, with no diff and a clean tree.

### Step 2: Security audit & fixes ✅
- **S1:** duplicate warnings mask people outside the caller's scope. This applies to manual add, bulk add and the Excel import preview.
- **S2:** report programme filter limited to programmes the caller may use.
- **S3:** audit entries added for `import.cancel` and `auth.logout`.
- **S4:** app-wide CSP (no eval in production), COOP. `X-Powered-By` stays hidden.
- **Password:**
  - Self-service change: requires the current password, is rate-limited, signs out other sessions and is audited.
  - Operator reset CLI `scripts/reset-password.mjs`: works only in an interactive terminal with DB credentials, needs the username retyped, uses Argon2id, clears lockout, signs out all sessions and is audited.
- **`ALLOW_SIGNUP`:** sign-up is off unless the value is exactly `"true"` (the API, the page and the login link all respect it). Defaults to `false` in `.env.example`, `.env.docker.example` and docker compose.
- **Dependencies:** compatible fixes applied, plus `overrides` for transitive `postcss` 8.5.32, `uuid` 11, `deepmerge-ts` 8.
  - The only production advisory left is zod (no v3 fix; per your decision v4 is deferred). It is mitigated by the 2 MB body limit and capped array sizes.
  - Remaining dev-only advisories (vitest/tinypool, typescript-eslint/minimatch) need major upgrades and are not part of the production image.
- **Verification:**
  - New permission-matrix test over HTTP with real cookies. A thana admin and another account each try about 37 calls on foreign resources, and every one is refused (403/404). List endpoints, the sheet, reports, notes and the Excel export contain only own data. Every mutating route rejects 3 kinds of bad Origin, even with a valid cookie. SQL metacharacters are treated as data. Tampered cookies get 401. Database snapshots are unchanged after every attack.
  - New `e2e/security.e2e.cjs`: stored XSS payloads in unit, member, programme, session title and note never execute on 11 pages or in the history dialog, and are shown literally. The preview iframe is fully sandboxed. Password-change UI works end-to-end. With `ALLOW_SIGNUP` off, the link, wizard and API are closed.
  - Regression: 135 Vitest tests and all 5 E2E suites pass with the new CSP, with no console errors.

### Step 3: Data integrity ✅
- New `scripts/check-integrity.mjs` runs read-only (READ ONLY transaction) with 13 checks plus locked-month fingerprints:
  - closure table
  - hierarchy, root, user scope
  - membership status, one active per person, no overlap
  - assignment timeline: starts on joining date, contiguous, ends on leftDate
  - attendance vs. membership, ledger, date and unit snapshot; no marks on future sessions
  - latest history event equals the current cell
  - session and programme, archive flag, note parent
- Run on the dev DB (30 accounts, 3,304 persons, 3,327 assignments, 2,469 attendance, 2,489 events): **0 violations**.
- New tests (`tests/integrity.test.ts`):
  - A realistic workflow with two locked months, followed by every allowed operation this month and all report formats, ends with 0 violations. The locked-month fingerprints are byte-for-byte identical before and after.
  - The checker itself changes nothing.
  - Corruption made directly in SQL (missing closure row, membership closed without its assignment, joining date moved after recorded attendance) is detected.
  - Constraint, trigger and index inventory is checked, so an incomplete migration cannot slip through.
  - 10 kinds of bad direct DB writes are rejected, including rewriting or deleting attendance history, a second root, moving a unit, and a wrong unit snapshot.
- Regression: 140/140 Vitest. No application code changed in this step.

### Step 4: Performance ✅ (full report: [`PERFORMANCE.md`](PERFORMANCE.md))
- **Dataset:** a separate `office_ledger_perf` DB with 5,000 workforce, 12 months, 106 sessions, 353,502 attendance records and the same number of history events. The production and dev databases were not used.
- **Measurement:** cold and warm runs, the median of 7 runs, CPU, peak RSS and file size, plus EXPLAIN ANALYZE.
- **Optimisations:**
  - Fixed the generic-plan slowdown in the member list and the report attendance query with `unnest … WITH ORDINALITY`.
  - Report attendance is loaded in packed form.
  - Excel uses shared styles and conditional formatting.
  - Removed the PDF row-break rule.
- **Results:**
  - 12-month JSON: 4.0 s → 0.64 s.
  - 12-month Excel: 10.7 s → 2.8 s.
  - Monthly PDF: 9.4 s → 6.3 s.
  - Member list no longer jumps to 315 ms from the 6th call.
- **12-month whole-shakha PDF:**
  - Before, it caused an OOM and an HTTP 500.
  - Now a page estimate runs first. Above `PDF_MAX_PAGES` (default 200) the server returns a controlled 409 and the UI disables the PDF button with a message. Excel still works. `PDF_CONCURRENCY` defaults to 1.
- **No new index, migration, data change or business logic change.**
- **Regression:**
  - typecheck, lint, 142/142 Vitest.
  - All 5 E2E suites pass: ledger 26, programmes 22, attendance 27, reports 31, security 23 checks.
  - The guard was checked in the browser with `PDF_MAX_PAGES=1`.
- **Waiting for approval:** full 12-month PDF via batched rendering (new dependency, architectural change).

### Step 5: Docker production test ✅
- **Setup:** the production image was built from the unchanged `Dockerfile`, in an isolated compose project `oltest` with its own volume, a random DB password and its own ports. The dev and production DBs were not touched.
- **Bug found and fixed (standalone build only):** every route that loads exceljs failed in the container with `Cannot find module …/generator-function/require.mjs`. This affected reports (JSON, PDF, Excel), member export/import and the template.
  - Cause: these packages use Node 22's `module-sync` export condition, which Next's file tracer does not follow.
  - Fix: `next.config.ts` `outputFileTracingIncludes`.
- **PDF out of memory:** when the renderer is OOM-killed, the user now gets a clear Bangla 409 (`PDF_RENDER_FAILED`) instead of a generic 500, and a dead browser is relaunched (`src/server/reports/pdf.ts`).
- **Image contents:** `.dockerignore` now excludes `scripts/perf` (dev-only tools with a fixture password) and test output from the image.
- **Verified in the container:**
  - migrate applied all migrations, and "No pending migrations" on the second start
  - healthcheck
  - security headers
  - all 5 E2E suites (26+22+27+31+23 checks, including closed sign-up)
  - Bangla PDF: Noto Sans Bengali embedded and subset; conjuncts checked visually (ক্ষ, জ্ঞ, ন্দ্র, স্ত্রী, ষ্ণু, ঙ্ক, reph, ন্ত্র, ক্তি, হ্ম, ঋদ্ধি …)
  - PDF and Excel downloads
  - auth/API: 401/403/CSRF/tampered cookie/logout; `Secure` cookie with `COOKIE_SECURE=true`
  - operator password reset (TTY only, audited) and integrity check
- **Persistence:** after `restart` and after `down`/`up` (volume kept), the counts and the attendance checksum are identical and existing sessions stay valid. The container restarts automatically after the app process exits by itself. `docker stop` shuts down gracefully in 0.23 s.
- **Memory:** see `PERFORMANCE.md` §8.
- **Secrets:** none found.
  - Image env has only `NODE_ENV`, `PORT` and similar; history contains no secrets.
  - No `.env` files in the image.
  - The test DB password appears 0 times in the image filesystem.
  - No sandbox proxy settings or CA left behind.
  - Runs as the non-root user `app`.
- **Regression:** typecheck, lint, 142/142 Vitest.

### Step 6: Responsive testing ✅
- **New suite:** `e2e/responsive.e2e.cjs` (`npm run e2e:responsive`) covers 24 pages and flows at 390, 768, 1024, 1366 and 1920 px.
  - **Interactions, not screenshots alone:**
    - menu drawer / sidebar, and the horizontal ledger menu (last item reachable)
    - search and filters; add-member modal (fits the screen, save works); programme and session modals
    - tapping a status on the attendance sheet (saved)
    - horizontal scroll of the report matrix; adding a note
    - PDF and Excel downloads (file type checked); PDF preview panning; multi-month toggle
    - password field, signup wizard
  - **Measured on every page:**
    - page-level horizontal overflow
    - controls outside the viewport
    - clipped text, and Bangla words squeezed into narrow columns
    - console errors, failed requests, HTTP ≥ 400
  - **Data:**
    - **Small dataset:** a separate `office_ledger_responsive` DB.
    - **Large dataset:** the read-only perf DB (5,000 people, 4,362-row matrix).
- **Problems found and fixed** (CSS/UI only, no logic or schema change):
  1. **1024 px:** the app sidebar and the ledger sidebar both appeared at `lg`, leaving ~440 px for content. Summary cards and notes were squeezed into 41–55 px. The ledger menu is now a vertical sidebar only from `xl` (1280 px), so the content gets ~704 px.
  2. **390 px structure page:** unit names broke in the middle of Bangla words (35 px column). The name now gets a base width and the action buttons wrap instead.
  3. **Phones, report matrix:** the sticky unit column took ~60 % of the screen and the person's name scrolled away. Below `sm`, the name column is now sticky (max 10rem, wraps at word boundaries) and the unit column is narrow.
  4. **Member list (all viewports):** opening a member within 350 ms of typing in the search box could send the user back to the list when the server was slow. The debounced `router.replace` overrode the navigation; reproduced 4/4 with a 1 s slower detail page. A pending search update is now cancelled when a link is followed (0/4). A regression check was added.
- **Result:** 120/120 page checks pass, no warnings. Regression: typecheck, lint, 142/142 Vitest, and all 5 functional E2E suites.

### Step 7: Full regression ✅ (details: [`REGRESSION.md`](REGRESSION.md))
- **Phase 1 E2E added to the repo:** `e2e/foundation.e2e.cjs` (25 checks) is now part of `npm run e2e`. It previously existed only as an unchecked scratch script.
- **Requirement traceability matrix:** every approved requirement (master prompt, plan decisions, Phase 2–6 conditions) is mapped to the test that proves it.
- **Problems found and fixed:**
  - Stale dashboard placeholder text.
  - The approved *Dashboard → Attendance Summary* had never been implemented. It is now a read-only current-month summary per ledger, with the same scope and counting rules as the reports; tests were mutation-checked.
  - Notes typed during a report reload were lost (5/6 → 0/6).
  - A type error that Vitest alone did not catch.
- **Final run** (fresh `office_ledger_regression` DB, production build):
  - tsc and ESLint clean
  - 145/145 Vitest
  - E2E: foundation 25, ledger 26, programmes 22, attendance 27, reports 33, security 23 (incl. closed sign-up), responsive 120/120
  - the same 6 suites against the rebuilt Docker image: 156 checks
  - integrity checks OK
- **History:** the 11 locked months of the perf DB have identical fingerprints at the start and end of the step. All their history events date from seeding.

### Step 8: Deployment preparation ✅ (guide: [`DEPLOYMENT.md`](DEPLOYMENT.md), checklist: [`DEPLOYMENT-CHECKLIST.md`](DEPLOYMENT-CHECKLIST.md))
- **`GET /api/health`:**
  - Covers the app, the database (2 s timeout) and migrations (running → 200 "running", failed → 503).
  - Reveals no details and is not cached. Used by the Docker HEALTHCHECK.
  - `APP_VERSION` shows the deployed commit.
- **Compose:**
  - `APP_ORIGIN` is required and `COOKIE_SECURE` defaults to true.
  - Images are tagged by commit; log rotation added.
  - `backup-pre-migrate` makes a **verified backup mandatory before every migration**. If it fails, the migration does not run.
- **`scripts/ops/` (all tested in an isolated staging deployment):**
  - `check-env.sh`: rejects dev credentials and insecure settings.
  - `deploy.sh`: the running app is untouched if the backup or a migration fails.
  - `rollback.sh`: refuses when the database has a migration unknown to the target version.
  - `pg-backup.sh`: verified dump, sha256, 0600/0700 permissions, retention by class.
  - `restore-verify.sh`: throw-away database, integrity check, locked-month fingerprint comparison, leaves nothing behind.
  - `restore.sh`: never drops data; `--to-version` option.
- **`deploy/`:** `Caddyfile` (HTTPS, HSTS, 6 MB body limit, deliberately no active health check), cron and logrotate files.
- **Staging test** (5,000 people, 11 locked months, Caddy HTTPS): first deploy, failed-backup deploy, normal deploy, simple rollback, migration rollback (refused), `restore.sh --to-version`, failed migration and `migrate resolve`, DB outage, cron-like backup, retention, sign-up closing, E2E through HTTPS (84 checks).
  - **History unchanged:** all 11 locked-month fingerprints and all row counts were identical after restore. Members, transfers, promotions, attendance, notes and audit all came back.
- **Defects found by the staging test and fixed:**
  1. A failed backup took the app down, because `compose up` recreated it first.
  2. The `current` tag moved before the migration had succeeded.
  3. Restoring re-applied the newer migration (`--to-version` added).
  4. The cron backup could recreate the database container (`--no-deps`).
  5. `deploy.sh` under sudo failed on git "dubious ownership".
  6. Health reported 503 while a migration was running.
  7. Caddy's active health check would have turned a failed migration into a full outage.
  8. `restore-verify.sh` leaked a full database copy as an anonymous Docker volume on every run.
- **DB roles:** the app currently connects as a PostgreSQL superuser. Separation is proposed in [`DB-ROLES.md`](DB-ROLES.md) and **not implemented, pending approval**.
- **Not testable in the sandbox:** apt install on a real Ubuntu VPS, Let's Encrypt, ufw, off-site backup copies.
- **Regression:** tsc and ESLint clean, 148/148 Vitest.

### DB role separation (final Phase 6 security improvement) ✅ (details: [`DB-ROLES.md`](DB-ROLES.md))
- **New role `ledger_app` for the app:** `LOGIN` only (no superuser, no createrole/createdb, no replication or RLS bypass, no memberships).
  - Ordinary tables: SELECT/INSERT/UPDATE/DELETE.
  - `attendance_events` and `audit_logs`: **INSERT + SELECT only**.
  - `_prisma_migrations`: SELECT only.
  - Sequences: USAGE/SELECT (no setval).
  - Default privileges are set for the table owner.
- **Single source:** `scripts/ops/db-roles.sql` (idempotent; password read via `\getenv APP_DB_PASSWORD`, never on a command line or in a file).
- **Wiring:**
  - Compose order: db → backup-pre-migrate → migrate → **db-roles** → app.
  - The app's `DATABASE_URL` uses `ledger_app`; migrations, backups and restores keep the owner.
  - `restore.sh` restores `--no-acl` and then re-creates privileges, so it works on a new server.
  - `check-env.sh` requires a separate `APP_DB_PASSWORD`.
- **No schema, data, trigger, constraint or business-logic change.**
- **Tests:**
  - `TEST_AS_APP_ROLE=1`: the whole Vitest suite runs with the app code as `ledger_app` (154/154). Normal mode: 148 passed, 6 role tests skipped.
  - `tests/db-roles.test.ts`: 29 forbidden operations refused via direct SQL (history/audit rewrite, TRUNCATE, DISABLE TRIGGER, `session_replication_role`, DROP/ALTER, CREATE, COPY PROGRAM, `pg_read_file`, `pg_authid`, CREATE ROLE/DATABASE, ALTER ROLE SUPERUSER, setval, migration bookkeeping, self-GRANT, terminating other backends). Mutation-checked.
  - Local app as `ledger_app`: 6 E2E suites (156 checks) and responsive (105). Expired-session cleanup and the integrity CLI work. 0 permission errors in server logs.
- **Docker staging (isolated):**
  - **Upgrade** from the step-8 version (app as superuser) with 5,000 people: refused until `APP_DB_PASSWORD` was set, then backup → migrate → db-roles → app as `ledger_app`. Locked-month fingerprints and counts identical before and after.
  - E2E through Caddy/HTTPS: all 6 suites (156 checks) and responsive at 5 viewports with the large dataset (120/120).
  - 18 direct-SQL attacks inside the production db container refused.
  - Operator password reset worked; the health 503/200 cycle worked.
  - Cron backup and `restore-verify` (11/11 fingerprints).
  - **Disaster recovery onto a brand-new server** without the role: role created, fingerprints and counts identical.
  - **Rollback** to the pre-role version: its code works as `ledger_app` (reports E2E 33/33). Roll forward OK. 0 permission errors.
- **Found during testing (not caused by the role):** the sandbox disk filled up with Docker build cache (22 GB), which made the test browser fail downloads (`ERR_INSUFFICIENT_RESOURCES`) and the PDF renderer fail.
  - Cache pruned; no database damage (logs clean, integrity OK on staging, dev, regression and perf).
  - Disk monitoring and cleanup added to DEPLOYMENT.md §16 and the checklist.
