# Database owner ও application user আলাদা (বাস্তবায়িত)

**অবস্থা:** আপনার অনুমোদনে বাস্তবায়িত হয়েছে (Phase 6-এর শেষ নিরাপত্তা-উন্নয়ন)। পরীক্ষার ফলাফল §৬-এ।

## ১. আগের অবস্থা ও ঝুঁকি

- App, migration আর backup একই database user (`POSTGRES_USER`) দিয়ে চলত। Official `postgres:16` image এই user-কে **superuser** বানায়।
- তাই app-এ কোনো SQL injection বা যুক্তির ভুল থাকলে নিচের সবগুলো সম্ভব হতো:
  - trigger বন্ধ করে ইতিহাস বদলানো
  - table drop
  - `COPY … PROGRAM` দিয়ে container-এ OS command চালানো
  - role তৈরি
  - audit log মোছা

  `audit_logs`-এর কোনো append-only trigger নেই। তাই এই পরিবর্তনের আগে audit log-কে database স্তরে কিছুই রক্ষা করত না।

## ২. এখনকার কাঠামো

| Role | কে ব্যবহার করে | অধিকার |
|---|---|---|
| owner (`POSTGRES_USER`, যেমন `ledger`) | `migrate`, `backup-pre-migrate`, `backup`, `db-roles`, `restore.sh`, অপারেটরের `psql` | সব কিছু, আগের মতো |
| **`ledger_app`** | শুধু `app` container (আর তার ভেতরে চালানো `check-integrity.mjs` ও `reset-password.mjs`) | নিচের তালিকা |

`ledger_app`-এর বৈশিষ্ট্য: `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT`। কোনো role-এর সদস্য নয়।

- **Owner superuser হলে (VPS-এর `postgres:16`):** script ওপরের সব বৈশিষ্ট্য স্পষ্টভাবে সেট করে।
- **Owner superuser না হলে (যেমন Neon-এর `neondb_owner`):** `NOSUPERUSER`, `NOREPLICATION` আর `NOBYPASSRLS` বদলানোর অধিকার PostgreSQL তাকে দেয় না, তাই script এগুলো বাদ দেয়। এমন owner-এর তৈরি role কখনো এই ক্ষমতা পায় না, পরেও দেওয়া যায় না।
- **দুই ক্ষেত্রেই শেষ যাচাই:** script শেষে পরীক্ষা করে `ledger_app` login করতে পারে কি না, আর তার কোনো বিশেষ ক্ষমতা বা role-এর সদস্যপদ আছে কি না। নিয়ম না মিললে কোনো অনুমতি দেওয়ার আগেই error দিয়ে থেমে যায়।

| বস্তু | অধিকার |
|---|---|
| Database | `CONNECT` |
| Schema `public` | `USAGE` (কোনো `CREATE` নয়) |
| সাধারণ সব table | `SELECT, INSERT, UPDATE, DELETE` (`TRUNCATE`, `REFERENCES` বা `TRIGGER` নয়) |
| **`attendance_events`**, **`audit_logs`** | শুধু **`SELECT, INSERT`**, ইতিহাস ও audit-এ শুধু যোগ করা যায় |
| `_prisma_migrations` | শুধু `SELECT` (`/api/health`-এর জন্য) |
| Sequence | `USAGE, SELECT`, অর্থাৎ `nextval` (`setval` নয়) |
| ভবিষ্যৎ table ও sequence | Owner-এর নামে default privilege দিয়ে একই সারি-অধিকার। Append-only তালিকা প্রতিটি migration-এর পরে আবার বসানো হয় |

**ইতিহাস এখন দুই স্তরে সুরক্ষিত:**
1. App role-এর UPDATE/DELETE অধিকার নেই।
2. Trigger (`attendance_events_append_only`) owner-কেও আটকায়।

App আর owner-এর পাসওয়ার্ড আলাদা।

## ৩. ফাইল

| ফাইল | কাজ |
|---|---|
| `scripts/ops/db-roles.sql` | **একমাত্র উৎস:** role তৈরি বা হালনাগাদ, GRANT/REVOKE, default privilege। Idempotent। পাসওয়ার্ড `\getenv APP_DB_PASSWORD` দিয়ে পড়ে (command line-এ নয়, ফাইলেও নয়)। পাসওয়ার্ড না থাকলে ব্যর্থ হয় |
| `scripts/ops/db-roles.sh` | Docker-এর `db-roles` service: পাসওয়ার্ড যাচাই (≥ 24 অক্ষর, owner-এর থেকে আলাদা), তারপর উপরের SQL |
| `docker-compose.yml` | ক্রম: `db` → `backup-pre-migrate` → `migrate` → **`db-roles`** → `app`। App-এর `DATABASE_URL` হলো `ledger_app:${APP_DB_PASSWORD}` |
| `scripts/ops/deploy.sh` | `compose run --rm db-roles` চালায়, যা backup, migrate আর role তিনটিই চালায়। ব্যর্থ হলে app বদলায় না |
| `scripts/ops/restore.sh` | `pg_restore --no-acl`, তারপর `db-roles`। ফলে নতুন server-এও restore হয়, যেখানে role আগে থেকে নেই |
| `scripts/ops/check-env.sh` | `APP_DB_PASSWORD` বাধ্যতামূলক: দৈর্ঘ্য, placeholder বা dev মান নয়, URL-নিরাপদ, owner পাসওয়ার্ড থেকে আলাদা |
| `tests/db-roles.test.ts` | সরাসরি SQL-এ ২৯টি নিষিদ্ধ কাজের চেষ্টা আর অনুমোদিত কাজ (§৬) |
| `tests/global-setup.ts`, `tests/setup.ts`, `tests/helpers.ts` | `TEST_AS_APP_ROLE=1`: পুরো Vitest suite-এর app code `ledger_app` হিসেবে চলে। শুধু fixture (TRUNCATE ইত্যাদি) `ownerDb` দিয়ে |

Schema, ডেটা, trigger, constraint বা business logic-এ **কোনো পরিবর্তন নেই।**

## ৪. বিদ্যমান installation-এ upgrade (Phase 6 ধাপ ৮ থেকে)

1. `.env.docker`-এ একটা নতুন লাইন যোগ করুন:

   ```bash
   echo "APP_DB_PASSWORD=$(openssl rand -hex 24)" >> .env.docker
   ```

2. `git pull` বা checkout করুন, তারপর `sudo scripts/ops/check-env.sh .env.docker`।
3. `sudo scripts/ops/deploy.sh` চালান:
   - migration-এর আগে backup
   - migration (নতুন কিছু নেই)
   - `db-roles` role তৈরি করে
   - app `ledger_app` হিসেবে চালু হয়

ডেটা অক্ষত থাকে। Staging-এ upgrade-এর আগে ও পরের fingerprint হুবহু মিলেছে (§৬)।

**ফেরার পথ:** `sudo scripts/ops/rollback.sh <আগের version>`। আগের image নতুন compose-এর অধীনে `ledger_app` দিয়েই চলে, কারণ আগের কোড একই query চালায় আর schema একই। Staging-এ পরীক্ষিত: rollback, তারপর reports E2E ৩৩/৩৩ (PDF/Excel-সহ), তারপর আবার নতুন version, permission error ০। Database-এ `ledger_app` role থেকে গেলেও কোনো ক্ষতি নেই।

## ৫. রক্ষণাবেক্ষণের নিয়ম

- নতুন **append-only** table যোগ করলে `scripts/ops/db-roles.sql`-এর §৪-এ সেই table-এর নাম যোগ করুন, আর `tests/db-roles.test.ts`-এ test লিখুন।
- `psql` দিয়ে হাতে কাজ (restore, তদন্ত) সবসময় owner দিয়ে করুন: `docker compose exec db psql -U <POSTGRES_USER>`।
- `APP_DB_PASSWORD` বদলাতে:
  1. `.env.docker`-এ নতুন মান বসান।
  2. `sudo docker compose --env-file .env.docker run --rm --no-deps db-roles`
  3. `… up -d --no-deps --force-recreate app`
- **Local development:** PostgreSQL role ও পাসওয়ার্ড পুরো cluster-এর জন্য একটাই। `TEST_AS_APP_ROLE=1 npx vitest run` প্রতিবার `ledger_app`-এর পাসওয়ার্ড নতুন random মানে বদলায়। তাই একই local cluster-এ `ledger_app` দিয়ে চলা অন্য server-এর পাশাপাশি এটা চালাবেন না। Production-এ প্রতিটি deployment-এর নিজস্ব PostgreSQL container থাকে।

## ৬. পরীক্ষার ফলাফল

পূর্ণ তালিকা আছে `docs/PROGRESS.md`-এর "DB role separation" অংশে।
