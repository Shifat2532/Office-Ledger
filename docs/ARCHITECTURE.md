# Office Ledger — Architecture

## Overview

Office Ledger is a hierarchical workforce and attendance management system for
organisations structured as **শাখা → থানা → ওয়ার্ড → উপশাখা**, with three
workforce ledgers: **সদস্য**, **সাথী** and **কর্মী**.

```
Browser (React, Bangla UI)
   │  fetch (JSON, same-origin cookie)
   ▼
Next.js Route Handlers  (src/app/api/**)
   │  publicRoute / authedRoute wrappers: origin check, rate limit, session → AuthContext
   ▼
Service layer  (src/server/services/**)   ← ALL permission checks happen here
   │
   ▼
Prisma ORM  ──►  PostgreSQL 16  (constraints, triggers, closure table)
```

* **Single deployable** Next.js app (App Router, TypeScript, `output: "standalone"`).
* **Business logic** lives in `src/server/services`. Route handlers are thin, so the
  services can be moved behind another API later without changing behaviour.
* **Validation** uses shared Zod schemas (`src/lib/validation.ts`) on both client and server.

## Tech stack

| Concern | Choice |
|---|---|
| Framework | Next.js 15 (App Router) + React 19 + TypeScript (strict) |
| Database | PostgreSQL 16, Prisma 6 migrations |
| Styling | Tailwind CSS 4, self-hosted Noto Sans Bengali + Inter |
| Auth | Argon2id password hashing, opaque DB-backed sessions |
| Tests | Vitest against a real PostgreSQL test database |
| Reports | Headless Chromium via `playwright-core` (PDF), ExcelJS (xlsx) |
| Deploy | Docker multi-stage image + docker compose (app, db, migrate job) |

## Data model

| Table | Purpose |
|---|---|
| `accounts` | A tenant: one organisation tree. `rootLevel` is the level chosen at sign-up. |
| `users` | Logins. `scopeOrgUnitId` limits the user to that unit and its descendants. `role` = `ACCOUNT_OWNER` today; `UNIT_ADMIN` is reserved for future thana/ward admins. |
| `auth_sessions` | Server-side sessions keyed by **SHA-256 of the cookie token**. |
| `org_units` | Adjacency list (`parentId`, `level`, `name`, `archivedAt`). |
| `org_unit_closure` | Every (ancestor, descendant, depth) pair incl. self, maintained by a trigger. |
| `persons` | A real person: **permanent identity** (`id` + per-account code `M-00001`), name, mobile, free-text Department/Series. Never changes on promotion or transfer. |
| `members` | One **membership period** of a person in one ledger (`ledgerType`): `joiningDate`, `leftDate` (inclusive), `status` (ACTIVE/INACTIVE/PROMOTED), `promotedFromId`. Attendance references the membership valid at the time. |
| `member_assignments` | Which unit a membership belonged to over time (`effectiveFrom`..`effectiveTo`, inclusive). |
| `programmes` | Programme catalogue, **separate per ledger**. Has an owning unit (`orgUnitId`), a description, a status (ACTIVE / INACTIVE / ARCHIVED + `archivedAt`) and a `sortOrder`. |
| `programme_sessions` | One held occurrence of a programme: date + org unit (whose members attend) + optional title, plus a `programmeName` snapshot. There can be many per month. Unique per (programme, unit, date). |
| `history_corrections` | *Dormant.* Approved requests to change locked history (four-eyes). Not reachable through any API yet. |
| `attendance` | Status per (session, member): PRESENT / LEAVE / ABSENT / LATE + the member's unit snapshot. No row = **not recorded**. |
| `monthly_reports` | Per ledger + unit + month header (notes, optional lock). |
| `notes` | কর্মসূচি / পরামর্শ / সিদ্ধান্ত items attached to a session **or** a monthly report. |
| `import_batches` | Parsed Excel imports awaiting confirmation. |
| `audit_logs` | Who did what, with before/after JSON. |

### Integrity rules enforced by the database

These are in `prisma/migrations/*/migration.sql` and hold even if application code has a bug:

* Exactly **one root unit per account**.
* A child's level must be **exactly one below** its parent, the parent must be in
  the **same account** and **not archived** (trigger `org_units_validate`).
* `parentId`, `level` and `accountId` of a unit are **immutable**. Moving a unit is
  not allowed, so the closure table can't go stale.
* Active sibling names are unique (case-insensitive, trimmed); archived names are freed.
* Programme names are unique per account + ledger.
* A member's assignment periods **cannot overlap** (GiST exclusion constraint), and
  must lie inside the membership period and the same account (trigger).
* A person has **at most one ACTIVE membership**, and membership periods of one person
  **never overlap**. Memberships must belong to the person's account (composite FK).
* `status = ACTIVE` ⇔ `leftDate IS NULL`.
* Attendance rows can't cross accounts (trigger).
* A session's programme must be of the same account **and ledger**, and its unit of the same account (trigger).
  A programme's ledger and account are immutable.
* `programmes.status = ARCHIVED` ⇔ `archivedAt IS NOT NULL`.
* History corrections: `toDate ≥ fromDate`, the reason has at least 10 characters, the approver differs from the
  requester, and approval fields are consistent with the status.
* One attendance record per (session, member) (unique constraint).
* `leftDate ≥ joiningDate`, valid assignment ranges, a note has exactly one parent.
* Foreign keys are `RESTRICT` for anything history depends on, so a unit, member or
  session that is still referenced cannot be deleted.

### History preservation

* **Units are archived, not deleted**, whenever anything references them. Permanent
  delete is only allowed for a subtree with no members, assignments, sessions,
  attendance, reports or users (`deleteUnit` checks this and the FKs back it up).
* Archiving a unit archives its subtree. Restoring brings back only the sub-units
  archived together with it (or after it).
* Moving a member to another unit closes the old assignment and opens a new one.
  Attendance keeps `orgUnitIdSnapshot`, so old reports keep their original grouping.
* Promotion (e.g. কর্মী → সাথী) closes the old membership (`status = PROMOTED`,
  `leftDate = effectiveDate - 1`) and opens a new one for the **same person** linked by
  `promotedFromId`. Old attendance stays with the old membership.
* Deactivation closes the membership; reactivation opens a new period for the same person.
* **Past-month protection** (`history-guard.ts`): every workforce change has an
  effective date range during which it changes session rosters (joining, transfer,
  deactivation, promotion, joining-date correction). A change is rejected if that range
  touches an existing programme session **held before the current month** that covers
  the affected unit(s). It is also rejected if it contradicts the member's own
  recorded attendance (even in the current month). Effective dates can't be in the future.
* **Excel import** only creates people/memberships and updates name, mobile,
  Department, Series, plus unit transfers with an explicit effective date that pass
  the guard. It can never change joining dates, statuses or attendance. Confirming
  re-analyses the file inside a transaction and aborts if anything changed since the
  preview.
* **Joining date rule:** a member appears in a month's sheet only if
  `joiningDate ≤ last day of month` and (`leftDate` is null or `≥ first day of month`).

## Security model

* **Passwords**: Argon2id (19 MiB, t=2, p=1). Plain text is never stored or logged.
* **Sessions**: a 256-bit random token in an `HttpOnly`, `SameSite=Lax` cookie
  (`Secure` when `COOKIE_SECURE=true`). Only its SHA-256 hash is stored. Sliding
  7-day expiry, server-side revocation on logout.
* **Brute force**: 5 consecutive failures lock the user for 15 minutes, plus per-IP
  rate limiting on login/sign-up. Unknown users and wrong passwords get the same
  message and similar timing.
* **CSRF**: every mutating request must carry an `Origin` matching the app host /
  `APP_ORIGIN` and a JSON body. Together with SameSite cookies this blocks
  cross-site requests.
* **Tenant isolation & scope**: `accountId` and scope always come from the
  session, never from the request. `getUnitInScope()` loads a unit only if it is in
  the caller's account **and** under the caller's scope unit (closure join). Other
  ids return 404, so a caller can't tell whether another tenant's unit exists.
* **Headers**: a strict Content-Security-Policy (same-origin only, no `eval` in
  production, `object-src 'none'`, `frame-ancestors 'self'`), `X-Frame-Options: SAMEORIGIN`
  (the app frames its own report preview), `nosniff`, `Cross-Origin-Opener-Policy`, a strict
  referrer policy and a permissions policy. The report-preview document has its own CSP
  (no scripts at all) and is shown in a fully sandboxed iframe. HSTS is set by the TLS
  reverse proxy.
* **Passwords:** users can change their own password (current password required,
  rate-limited). Other sessions are signed out and the change is audited. A forgotten
  password is reset by a server operator with `scripts/reset-password.mjs`, run inside the
  app container. Shell access to the server is the authorisation. The script hashes
  with the same Argon2id parameters, clears lockouts, signs the user out everywhere and
  writes an audit entry (operator OS user and host, never the password).
* **Sign-up:** public account creation is enabled only when `ALLOW_SIGNUP=true`. It is
  off by default, including in docker compose.
* **Out-of-scope data:** duplicate warnings never reveal people outside the caller's
  scope (they show "আপনার সীমার বাইরের একজন"). Report programme filters accept only
  programmes the caller may use.
* **Audit log**: account creation, logins, logouts, failed logins and lockouts, password changes and resets, every structure
  change, every workforce change (with before/after), Excel exports and imports.
* **Ledger access**: শাখা/থানা scopes may use all five ledgers (সেক্রেটারিয়েট, দায়িত্বশীল বৈঠক, সদস্য, সাথী, কর্মী); ওয়ার্ড/উপশাখা only কর্মী. Promotion / ledger change moves people only between কর্মী, সাথী and সদস্য.
  This is enforced in the backend for every list, mutation, import and export.
* **Uploads**: Excel only (`.xlsx` magic bytes), at most 5 MB and 5,000 rows. Import batches
  are private to the user who uploaded them and expire after 30 minutes.

## Programmes & sessions

* **Visibility:** a user *uses* programmes owned by any ancestor-or-self of their scope
  unit or by any unit inside their scope. They *manage* only programmes owned inside
  their scope. A thana admin therefore sees the shakha's programmes read-only and can
  hold their own sessions of them.
* **Renaming** is safe. Sessions reference the programme by id, and each session also
  keeps the name it was created under.
* **Deleting** is allowed only for programmes that never had a session. Otherwise the
  programme is archived: it is hidden from new sessions but stays in history and
  reports, and it can be restored. Inactive programmes stay listed but can't get new sessions.
* **Sessions** can be created for the current month and later (up to one year ahead).
  The date and unit can't change once attendance exists. Sessions with attendance
  can't be deleted.

## Attendance

* **Roster** of a session (date d, unit U) for a user with scope S: memberships of the
  session's ledger active on d (`joiningDate ≤ d ≤ leftDate`) whose assignment on d lies in
  subtree(U) ∩ subtree(S). A thana admin therefore marks only their own part of a
  shakha-wide session. A roster member without a row is **unmarked**.
* **Counting:** present = PRESENT + LATE, and late is also shown separately. For every
  session, row and month: `total = present + leave + absent + unmarked`, so nothing is
  counted twice.
* **Concurrency:** the client sends, per cell, the `version` it last saw (null if unmarked).
  Rows are locked with `SELECT … FOR UPDATE`. A mismatch is returned as a *conflict* with
  the current value instead of overwriting it. Inserts use `ON CONFLICT DO NOTHING`, so two
  simultaneous first-marks can't both win. Versions come from one global sequence and are
  never reused, so a cell that was cleared and re-marked can't match an old version.
  Independent cells never conflict.
* **Audit:** the `attendance_record_event` trigger writes every insert, update and delete
  to `attendance_events`, attributed through the transaction-local `app.user_id`. Another
  trigger makes that table append-only. Each save also writes a summary `audit_logs` row.
* **Integrity (DB):** the same account and ledger, the membership active on the session
  date, the unit snapshot equal to the assignment on that date, and (session, member)
  immutable and unique.
* **Dates:** every earlier month is open. Attendance can be taken ahead up to the last
  day of next month (a January programme held in late December); later dates are refused.
* **UI performance:** rows are memoised components. Clicks update the screen
  immediately and are batched to the server (350 ms debounce, serialized requests).
  Long sections use `content-visibility: auto`. A background refresh every 20 s picks up
  other admins' changes and never overwrites pending edits. Measured with 480 people:
  the sheet opens in about 0.3 s, click-to-highlight takes under 10 ms, and saving 405
  cells in one request takes about 0.35 s.
* **Monthly matrix:** rows are people (grouped by unit, thana or ward, as on the paper
  form), columns are the month's sessions. Header rows show "প্রোগ্রামের তারিখ" and
  "মোট উপস্থিতি". Cells are a status, `·` unmarked, `—` not applicable (before joining, or
  not in that session's unit), or blank for a future session.

## Reports

* **One engine** (`services/reports.ts → buildMatrix`) serves the monthly report, the
  multi-month report (any set of up to 12 months), the in-app matrix, the PDF and the
  Excel file. In the app both are one "রিপোর্ট" page: one selected month gives the
  monthly report, several give the multi-month one. It reads live data only. A test snapshots the attendance, events,
  membership, assignment, session and person tables before and after generating every
  format and checks they are identical.
* **Rows** are people active on at least one day of the selected months, grouped under
  the unit they held on their last active day in the range. Promotions and transfers
  are respected, and a person with two memberships (after reactivation) gets one merged row.
* **Columns** are sessions, each carrying programme name, date and month/year.
  Multi-month reports add a month header row.
* **Cells:** a status sign (✓ উপস্থিত, ✓• লেট, ◐ ছুটি, ⊖ অনুপস্থিত), `·` (unmarked: on the roster but not recorded), `—` (not
  applicable), or blank for a future session. Unmarked and not applicable are counted
  separately. Present includes late, and late is shown separately.
* **Filters:** programme, unit (subtree), and grouping (unit, thana, ward, uposhakha, or all).
* **Notes** (`monthly_reports` + `notes`): কর্মসূচি / পরামর্শ / সিদ্ধান্ত per ledger, scope
  unit and month, with add/edit/delete and audit. They stay editable for past months
  because they are commentary, not attendance.
* **PDF** (`reports/html.ts` + `reports/pdf.ts`): one HTML template, modelled on the
  paper কার্য বিবরণী, is used for both the preview (iframe, CSP: no scripts or external
  loads) and the PDF.
  * Headless Chromium prints A4 with repeating table headers and "Page x of y": portrait
    up to 12 programme columns, landscape above that. The status signs are drawn with CSS,
    so they need no font.
  * Noto Sans Bengali (OFL) is inlined as a data URI and embedded as a subset. Chromium
    shapes conjuncts with HarfBuzz; this was verified with `pdffonts`/`pdftotext` and by
    rasterising pages.
  * More than 14 session columns are split into consecutive tables.
  * Rendering runs with JavaScript disabled and all network requests blocked, with at most 2 concurrent jobs.
* **Excel** (`reports/xlsx.ts`): report sheet (header rows for month, programme, date and
  total; AutoFilter; frozen panes; colour-coded cells; numeric totals) plus summary,
  notes and legend sheets.
* Download file names are ASCII (`sathi-monthly-report-2026-11.pdf`), because some
  Chromium builds ignore non-ASCII RFC 5987 names.

## History rules & future corrections

`src/server/services/history-policy.ts` is the single source of truth:

* Since December 2026 **no month is locked** (business rule changed by the owner):
  attendance, sessions, notes and back-dated joining / transfer / removal dates are open
  in every earlier month. `lockBoundary()` returns the floor date `2000-01-01`.
* `latestAttendanceDate()` is the last day of next month (Asia/Dhaka); attendance and
  notes after it are refused.
* What still protects history: a workforce change can never contradict attendance that is
  already recorded (`ATTENDANCE_CONFLICT` in `history-guard.ts`); `attendance_events`
  stays append-only and every change is audit-logged.
* `authorizeHistoricalChange()` is the only gate that could unlock a range. It requires
  all of the following, and otherwise throws `PAST_MONTH_LOCKED`:
  * an `APPROVED`, unexpired `history_corrections` row for the same account, ledger and covering date range;
  * an approver different from the requester (enforced by a DB CHECK);
  * a caller holding the `HISTORY_CORRECTION` permission in `users.permissions`;
  * a caller who is not the approver.

  This workflow is dormant: with no month locked it is never reached, and no API accepts
  a correction id or grants the permission. Enabling it later means adding request/approve
  endpoints and passing the id through, with audit logging already in place.

## Integrity verification

`scripts/check-integrity.mjs` (also `npm run check-integrity`, and present in the Docker image)
re-verifies everything from the raw tables inside a **READ ONLY** transaction. Checks:
* the closure table equals the recomputed hierarchy;
* level, root and scope rules;
* membership status and overlaps;
* the assignment timeline (starts on joining, contiguous, ends on leftDate);
* attendance vs. membership, ledger, date and unit snapshot;
* the latest audit event equals the current cell;
* session and programme consistency, and the note parent.

It also prints a SHA-256 fingerprint per locked month (sessions + attendance incl.
versions + event counts). Run it before and after a deployment: identical fingerprints
prove history did not change. The exit code is 0 when everything holds, 1 on violations.

## Duplicate detection

A new or edited person is flagged when another person in the same account (any
ledger, any status) has the **same mobile** (normalised: Bangla digits and +880 are
handled), or the **same normalised name in the same org unit**. The user sees the
candidates and can still save explicitly (`allowDuplicate`, `allowDuplicateRows`,
`includeDuplicateRows`). Bulk add and import also detect duplicates *within* the batch.

## Code layout

```
prisma/                 schema + migrations (raw SQL constraints/triggers)
src/app/(auth)/         login, signup wizard
src/app/(app)/          authenticated pages (dashboard, settings)
src/app/api/            JSON route handlers
src/components/         UI kit
src/lib/                shared client/server code (levels, validation, Bangla helpers)
src/server/             server-only: db, auth, http wrappers, services
tests/                  Vitest integration tests (real PostgreSQL)
e2e/                    Playwright browser E2E script (run against a live server)
```
