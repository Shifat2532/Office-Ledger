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
