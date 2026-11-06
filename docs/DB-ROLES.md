# প্রস্তাব: Database owner ও application user আলাদা করা

**অবস্থা: শুধু প্রস্তাব, বাস্তবায়িত হয়নি।** আপনার অনুমতি ছাড়া এটা বাস্তবায়ন করা হবে না, কারণ এতে deployment-এর কাঠামো (credential, compose, migration-এর ধাপ) বদলায়।

## ১. বর্তমান অবস্থা (staging-এ যাচাই করা)

- App, migration আর backup তিনটিই একই database user (`POSTGRES_USER`, যেমন `ledger`) দিয়ে সংযোগ করে।
- Official `postgres:16` image এই user-কে **superuser** বানায়। Staging-এর `pg_roles`-এ দেখা গেছে: `rolsuper = t`, `rolcreaterole = t`, `rolcreatedb = t`।
- তাই app-এর database সংযোগের ক্ষমতা সীমাহীন।

এটা কেন ঝুঁকি: app-এ কখনো কোনো SQL injection বা যুক্তির ভুল ঢুকলে (permission test-এ বর্তমানে পাওয়া যায়নি, `tests/permission-matrix.test.ts`), সেই ত্রুটি দিয়ে করা যাবে:

| সম্ভাব্য অপব্যবহার | কেন সম্ভব |
|---|---|
| `ALTER TABLE attendance_events DISABLE TRIGGER …`, তারপর ইতিহাস বদলানো বা মোছা | Table-এর owner বা superuser trigger বন্ধ করতে পারে। ইতিহাস-সুরক্ষা trigger-এর উপর নির্ভরশীল |
| `DROP TABLE`, `TRUNCATE` | Owner |
| `COPY … FROM PROGRAM '…'` দিয়ে database container-এ OS command চালানো | Superuser |
| অন্য database বা role তৈরি, পাসওয়ার্ড বদলানো | `CREATEROLE` আর `CREATEDB` |
| `audit_logs` মুছে চিহ্ন লুকানো | পূর্ণ লেখার অধিকার |

## ২. App আসলে কী চায় (কোড বিশ্লেষণ)

- Runtime-এ **কোনো DDL নেই**: CREATE, ALTER, DROP, TRUNCATE বা COPY কিছুই চলে না। Schema শুধু `prisma migrate deploy` বদলায়।
- দরকার শুধু `SELECT`, `INSERT`, `UPDATE`, `DELETE`। DELETE ব্যবহার হয় শুধু এগুলোতে:
  - session
  - নোট
  - খালি ইউনিট
  - অব্যবহৃত প্রোগ্রাম
  - খালি সেশন
- Sequence: `attendance_version_seq` (`nextval`) আর serial/identity column।
- `audit_logs` ও `attendance_events`-এ app কখনো UPDATE বা DELETE করে না, শুধু INSERT ও SELECT।
- `/api/health` `_prisma_migrations` শুধু পড়ে।
- সব trigger function `SECURITY INVOKER`। তাই trigger-এর ভেতরের INSERT (যেমন `attendance_events`, `org_unit_closure`) app-এর role-এর অধিকারে চলে। App role-কে এগুলোতে INSERT দিতে হবে।

## ৩. প্রস্তাবিত কাঠামো

| Role | কে ব্যবহার করে | অধিকার |
|---|---|---|
| `ledger` (বিদ্যমান, superuser/owner) | `migrate`, `backup-pre-migrate`, `backup`, অপারেটর (`psql`, restore) | সব কিছু, আগের মতোই |
| `ledger_app` (নতুন, `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION`) | শুধু `app` container | নিচের তালিকা |

`ledger_app`-এর অধিকার:
- `CONNECT` on database, `USAGE` on schema `public`।
- সব table-এ `SELECT, INSERT, UPDATE, DELETE`, **তিনটি ব্যতিক্রম ছাড়া:**
  - `attendance_events`: শুধু `SELECT, INSERT` (ইতিহাস privilege স্তরেও append-only হবে, trigger-এর পাশাপাশি)
  - `audit_logs`: শুধু `SELECT, INSERT` (audit মোছা বা বদলানো যাবে না)
  - `_prisma_migrations`: শুধু `SELECT`
- সব sequence-এ `USAGE, SELECT, UPDATE`।
- `ALTER DEFAULT PRIVILEGES FOR ROLE ledger IN SCHEMA public GRANT …`, যাতে ভবিষ্যতের migration-এ তৈরি table-ও নিজে থেকে অধিকার পায়। তবে append-only table-গুলো নিজস্ব migration-এ আলাদা করে সীমিত করতে হবে।

ফলাফল:
- App owner নয়, তাই trigger বন্ধ, table drop, OS command, role তৈরি কোনোটাই করতে পারবে না।
- ইতিহাস আর audit log app-এর পক্ষে কোনোভাবেই বদলানো যাবে না।

## ৪. বাস্তবায়নের পরিকল্পনা (অনুমতি পেলে)

1. **নতুন script `scripts/ops/db-roles.sh` (idempotent):**
   - `ledger_app` role তৈরি বা হালনাগাদ করবে, পাসওয়ার্ড নেবে নতুন env `APP_DB_PASSWORD` থেকে।
   - উপরের GRANT/REVOKE আর default privilege প্রয়োগ করবে।
   - এটা migration নয়, কারণ role ও পাসওয়ার্ড cluster-স্তরের আর গোপন। Migration ফাইলে পাসওয়ার্ড রাখা যায় না।
2. **`docker-compose.yml`:** শুধু `app`-এর `DATABASE_URL` হবে `ledger_app:${APP_DB_PASSWORD}`। Migrate আর backup আগের মতো `ledger` দিয়ে চলবে।
3. **`deploy.sh`:** migration-এর পরে প্রতিবার `db-roles.sh` চালাবে, যাতে নতুন table-এ অধিকার নিশ্চিত হয়।
4. **`check-env.sh`:** `APP_DB_PASSWORD` বাধ্যতামূলক হবে (দৈর্ঘ্য ও placeholder যাচাই, `POSTGRES_PASSWORD` থেকে আলাদা)।
5. **নতুন test:**
   - App role দিয়ে সব E2E suite (foundation, ledger, programmes, attendance, reports, security) ও health check চালানো, যাতে কোনো অধিকার বাদ না পড়ে।
   - App role দিয়ে ১০টি নিষিদ্ধ কাজের চেষ্টা প্রত্যাখ্যাত হয় কি না: DISABLE TRIGGER, DROP, TRUNCATE, `attendance_events`/`audit_logs` UPDATE/DELETE, COPY PROGRAM, CREATE ROLE ইত্যাদি।
6. **বিদ্যমান installation-এ rollout:**
   - Backup নেওয়া।
   - `APP_DB_PASSWORD` যোগ করা।
   - `deploy.sh`।
7. **ফেরত যাওয়ার পথ:** `DATABASE_URL` আগের মতো `ledger`-এ ফিরিয়ে app recreate করা। ডেটায় কোনো পরিবর্তন হয় না।

## ৫. প্রভাব ও ঝুঁকি

- **ডেটা:** কোনো পরিবর্তন নেই। Schema-ও বদলায় না, শুধু অধিকার।
- **প্রধান ঝুঁকি:** কোনো বিরল code path-এর অধিকার বাদ পড়লে সেখানে runtime-এ 500 আসবে।
  - প্রতিকার: পুরো E2E ও Vitest app role দিয়ে চালানো, আর ধাপ ৭-এর requirement matrix ধরে মিলিয়ে দেখা।
- **রক্ষণাবেক্ষণ:** ভবিষ্যতের প্রতিটি migration-এ নতুন append-only table থাকলে তার অধিকার আলাদা করে সীমিত করতে হবে। এটা `docs/DEPLOYMENT.md`-এর migration নিয়মে যোগ হবে।
- **Dev ও test:** আগের মতো owner দিয়েই চলবে। শুধু production compose বদলাবে, আর একটা আলাদা test app role দিয়ে চালানো হবে।
- **আনুমানিক কাজ:** script, compose, check-env, test আর staging-এ পুরো যাচাই।

**সিদ্ধান্ত প্রয়োজন:** এটা বাস্তবায়ন করব কি না।
