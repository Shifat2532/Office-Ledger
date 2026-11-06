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

## Deployment (VPS with Docker Compose)

```bash
cp .env.docker.example .env.docker     # set a strong POSTGRES_PASSWORD, APP_ORIGIN, COOKIE_SECURE=true
docker compose --env-file .env.docker up -d --build
```

Compose starts three services:

1. `db`: PostgreSQL 16 with a named volume `pgdata`, not exposed to the host.
2. `migrate`: a one-shot job that runs `prisma migrate deploy`.
3. `app`: the Next.js server on `127.0.0.1:3000`. It starts only after the migration succeeds.

Put a TLS reverse proxy in front of it, for example Caddy:

```
ledger.example.org {
    reverse_proxy 127.0.0.1:3000
}
```

**Memory:** a PDF with `PDF_MAX_PAGES=200` uses up to ~2.1 GB in the container (measured in the Docker test).
Use a server with at least 4 GB of RAM (8 GB recommended). On a 2 GB server set `PDF_MAX_PAGES=60`.
If the PDF renderer runs out of memory, the user gets a clear message and the app keeps running.
See [`docs/PERFORMANCE.md`](docs/PERFORMANCE.md).

**Updating:** run `git pull && docker compose --env-file .env.docker up -d --build`.
New migrations are applied automatically.

**Backups:** run
`docker compose exec db pg_dump -U ledger office_ledger | gzip > backup-$(date +%F).sql.gz`.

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
