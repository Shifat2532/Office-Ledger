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
| Deploy | Docker multi-stage image + docker compose (app, db, migrate job) |

## Data model

| Table | Purpose |
|---|---|
| `accounts` | A tenant: one organisation tree. `rootLevel` is the level chosen at sign-up. |
| `users` | Logins. `scopeOrgUnitId` limits the user to that unit and its descendants. `role` = `ACCOUNT_OWNER` today; `UNIT_ADMIN` is reserved for future thana/ward admins. |
| `auth_sessions` | Server-side sessions keyed by **SHA-256 of the cookie token**. |
| `org_units` | Adjacency list (`parentId`, `level`, `name`, `archivedAt`). |
| `org_unit_closure` | Every (ancestor, descendant, depth) pair incl. self, maintained by a trigger. |
| `members` | A person in one ledger (`ledgerType`), with `joiningDate`, `leftDate`, `status` (ACTIVE/INACTIVE/PROMOTED), optional mobile, free-text department/series. |
| `member_assignments` | Which unit a member belonged to over time (`effectiveFrom`..`effectiveTo`). |
| `programmes` | Programme catalogue per account + ledger (ACTIVE / INACTIVE / ARCHIVED). |
| `programme_sessions` | One held occurrence of a programme on a date (many per month allowed). |
| `attendance` | Status per (session, member): PRESENT / LEAVE / ABSENT / LATE + the member's unit snapshot. No row = **not recorded**. |
| `monthly_reports` | Per ledger + unit + month header (notes, optional lock). |
| `notes` | কর্মসূচি / পরামর্শ / সিদ্ধান্ত items attached to a session **or** a monthly report. |
| `import_batches` | Parsed Excel imports awaiting confirmation. |
| `audit_logs` | Who did what, with before/after JSON. |

### Integrity rules enforced by the database

These are in `prisma/migrations/*_init/migration.sql` and hold even if application code has a bug:

* Exactly **one root unit per account**.
* A child's level must be **exactly one below** its parent, the parent must be in
  the **same account** and **not archived** (trigger `org_units_validate`).
* `parentId`, `level` and `accountId` of a unit are **immutable**. Moving a unit is
  not allowed, so the closure table can't go stale.
* Active sibling names are unique (case-insensitive, trimmed); archived names are freed.
* Programme names are unique per account + ledger.
* A member's assignment periods **cannot overlap** (GiST exclusion constraint).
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
* Promotion (e.g. কর্মী → সাথী) closes the old ledger record (`status = PROMOTED`,
  `leftDate`) and creates a new record linked by `promotedFromId`. Old attendance is
  untouched.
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
* **Headers**: `X-Frame-Options: DENY`, `nosniff`, strict referrer, permissions policy.
* **Audit log**: account creation, logins/failed logins/lockouts, every structure change.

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
```
