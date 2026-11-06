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
