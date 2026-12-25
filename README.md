# অফিস লেজার (Office Ledger)

সাংগঠনিক জনশক্তি (সদস্য, সাথী, কর্মী) ও প্রোগ্রামভিত্তিক উপস্থিতি ব্যবস্থাপনার Web Application।
কাঠামো: **শাখা → থানা → ওয়ার্ড → উপশাখা**।

Architecture, database design এবং security model: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)।
Phase-ভিত্তিক অগ্রগতি: [`docs/PROGRESS.md`](docs/PROGRESS.md)।
Performance measurements ও VPS সুপারিশ: [`docs/PERFORMANCE.md`](docs/PERFORMANCE.md)।

## Requirements

- Node.js ≥ 20.11 (22 recommended)
- PostgreSQL 16 (extension `btree_gist` must be available; it ships with PostgreSQL)

## Local development

```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env        # then set DATABASE_URL / TEST_DATABASE_URL

# 3. Create the database schema
npx prisma migrate deploy   # or `npm run db:migrate` while developing the schema

# 4. Run
npm run dev                 # http://localhost:3000
```

Example PostgreSQL setup for development:

```sql
CREATE USER ledger WITH PASSWORD 'ledger' CREATEDB;
CREATE DATABASE office_ledger OWNER ledger;
CREATE DATABASE office_ledger_test OWNER ledger;
```

## PDF reports outside Docker

PDF generation uses headless Chromium via `playwright-core`. On a plain server, run
`npx playwright-core install --with-deps chromium-headless-shell` once, or point
`CHROMIUM_PATH` at an installed Chromium.

## Tests

The test suite runs against a **separate** PostgreSQL database (`TEST_DATABASE_URL`).
Migrations are applied automatically and all tables are **truncated before every test**,
so never point it at a database you care about.

```bash
npm test            # vitest run
TEST_AS_APP_ROLE=1 npx vitest run   # same suite with the app code connected as the restricted ledger_app role
                                    # (needs local cluster-admin access via runuser -u postgres)
npm run typecheck   # tsc --noEmit
npm run lint        # eslint
npm run build       # production build

# Browser E2E (needs a running server + Playwright/Chromium)
npm run build && npm start &
BASE_URL=http://localhost:3000 npm run e2e   # functional suites (ledger, programmes, attendance, reports, security)
BASE_URL=http://localhost:3000 npm run e2e:responsive   # 390/768/1024/1366/1920 px, ~15 min; screenshots in e2e/.output/responsive/
```

## Environment variables

| Variable | Description |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `TEST_DATABASE_URL` | Test database (wiped by tests) |
| `SESSION_TTL_DAYS` | Session lifetime (default 7) |
| `COOKIE_SECURE` | `true` behind HTTPS (production) |
| `APP_ORIGIN` | Public origin, e.g. `https://ledger.example.org` (CSRF origin check) |
| `ALLOW_SIGNUP` | `true` enables public sign-up. **Default: disabled.** Enable only to create the first account. |
| `CHROMIUM_PATH` | Optional Chromium binary for PDF reports (the Docker image ships one) |
| `PDF_MAX_PAGES` | Largest PDF (estimated pages) the server will render; bigger reports are refused for PDF and should be filtered or exported to Excel. Default 200 |
| `PDF_CONCURRENCY` | Number of PDF jobs rendered at the same time. Default 1 |
| `CLIENT_IP_HEADER` | Optional. Header the hosting platform sets to the real client IP, used for rate limiting and the audit log. Leave unset behind Caddy (VPS). On Render set `true-client-ip`: Render keeps a client-supplied `X-Forwarded-For`, so that header can be spoofed there |

## Deployment (VPS with Docker Compose)

Step-by-step Ubuntu guide: **[`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)**.
Go-live checklist: [`docs/DEPLOYMENT-CHECKLIST.md`](docs/DEPLOYMENT-CHECKLIST.md).

```bash
cp .env.docker.example .env.docker && chmod 600 .env.docker   # fill in (openssl rand -hex 24 …)
sudo scripts/ops/check-env.sh .env.docker     # refuses dev credentials / insecure settings
sudo scripts/ops/deploy.sh                    # build → verified backup → migrate → switch app → health
```

| Script (`scripts/ops/`) | Purpose |
|---|---|
| `check-env.sh` | Production environment preflight |
| `deploy.sh` | Deploy the checked-out commit. Images are tagged with the commit. If the backup or a migration fails, the running app is left untouched |
| `rollback.sh [VERSION]` | Switch back to an earlier image. Refuses when the database has a migration the old version does not know |
| `pg-backup.sh` | Verified `pg_dump` with checksum and retention. Runs before every migration and from cron: `docker compose --env-file .env.docker run --rm --no-deps backup` |
| `restore-verify.sh DUMP` | Restore into a throw-away database and compare integrity and locked-month fingerprints with the live one. Production is not touched |
| `restore.sh [--to-version V] DUMP` | Disaster recovery. The current database is renamed and kept, never dropped |
| `offsite-backup.sh` (service `offsite`) | Encrypts each new backup with the age **public** key, uploads it with rclone (S3/B2/SFTP…), downloads it again to verify, and pings `BACKUP_PING_URL`. Runs from cron after the local backup |
| `offsite-status.sh` | Checks that off-site copies are current (no key needed) |
| `offsite-restore-drill.sh --identity KEY` | Downloads, decrypts and verifies the newest off-site copy, then runs `restore-verify.sh` |
| `verify-production.sh` | Read-only go-live and monthly verification of server, firewall, TLS, app role, backups and off-site copies |

- **Health:** `GET /api/health` returns 200 when the app is up, the database is reachable and no migration has failed (a migration still running reports `running`, also 200). Otherwise it returns 503 and reveals no details. Docker and external uptime monitors use it.
- **Memory:** a PDF with `PDF_MAX_PAGES=200` uses up to ~2.1 GB in the container. Use at least 4 GB RAM (8 GB recommended), or `PDF_MAX_PAGES=60` on 2 GB. See [`docs/PERFORMANCE.md`](docs/PERFORMANCE.md).
- **Database roles:** the app connects as the restricted role `ledger_app` (`APP_DB_PASSWORD`). It can only read and write rows, has no DDL, and can only append to history and the audit log. Migrations, backups and restores use the owner. See [`docs/DB-ROLES.md`](docs/DB-ROLES.md).

## Forgotten password (server operator)

```bash
docker compose --env-file .env.docker exec -it app node scripts/reset-password.mjs <username>             # prompts twice
docker compose --env-file .env.docker exec -it app node scripts/reset-password.mjs <username> --generate  # prints a temporary password once
```

The command asks you to retype the username. It signs the user out everywhere and is
recorded in the audit log. Users can change their own password under **অ্যাকাউন্ট সেটিংস**.

## Integrity check (read-only)

```bash
docker compose --env-file .env.docker exec app node scripts/check-integrity.mjs   # exit 0 = OK
```

Keep the "Locked-month fingerprints" output from before an upgrade and compare it afterwards.

## Security notes

- Never commit `.env` or `.env.docker`. Only the `*.example` files are tracked.
- Design-reference PDFs that contain real people's names belong in `docs/reference/`, which is git-ignored.
