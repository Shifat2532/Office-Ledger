# Production-এ যাওয়ার আগে Checklist

প্রতিটি লাইনে টিক দিয়ে এগোবেন। বিস্তারিত নির্দেশনা আছে `docs/DEPLOYMENT.md`-এ (বন্ধনীতে অনুচ্ছেদ)।

## A. Server ও network
- [ ] Ubuntu 22.04/24.04 LTS, RAM ≥ 4 GB (2 GB হলে `PDF_MAX_PAGES=60`), swap ≥ 2 GB (§১, §৩)
- [ ] আলাদা sudo user, শুধু SSH key, `PasswordAuthentication no`, `PermitRootLogin no` (§৩)
- [ ] `unattended-upgrades` চালু (§৩)
- [ ] ufw: শুধু OpenSSH, 80, 443 খোলা; `ufw status verbose` দেখে নিশ্চিত (§৪)
- [ ] DNS A (ও প্রয়োজনে AAAA) record VPS-এর দিকে, `dig +short` দিয়ে যাচাই করা (§২)

## B. Software
- [ ] Docker Engine ও Compose v2.20+ official repo থেকে (§৫)
- [ ] Caddy official repo থেকে, `/etc/caddy/Caddyfile` = `deploy/Caddyfile` (§৬)
- [ ] `/etc/caddy/office-ledger.env`-এ আসল `DOMAIN` ও `ACME_EMAIL` (§৬)
- [ ] `caddy validate … --envfile …` → "Valid configuration" (§৬)

## C. Configuration
- [ ] Read-only deploy key (write access ছাড়া) দিয়ে কোড `/opt/office-ledger`-এ clone, পরীক্ষিত commit checkout করা (§৭)
- [ ] `.env.docker` তৈরি, `chmod 600` (§৮)
- [ ] `POSTGRES_PASSWORD` = `openssl rand -hex 24`-এর নতুন মান, অন্য কোথাও ব্যবহৃত নয়, নিরাপদ জায়গায় (password manager) রাখা (§৮)
- [ ] `APP_DB_PASSWORD` = আরেকটি আলাদা `openssl rand -hex 24`-এর মান (app-এর সীমিত role `ledger_app`), `POSTGRES_PASSWORD`-এর থেকে আলাদা (§৮)
- [ ] `APP_ORIGIN=https://<আসল domain>`, শেষে `/` নয় (§৮)
- [ ] `COOKIE_SECURE=true`, `APP_BIND=127.0.0.1` (§৮)
- [ ] `BACKUP_DIR=/var/backups/office-ledger`, folder mode 700 (§৮)
- [ ] `sudo scripts/ops/check-env.sh .env.docker` → `RESULT: OK` (§৮)
- [ ] `.env.docker` কখনো git-এ নয় (`git status`-এ দেখা যাবে না)

## D. প্রথম deploy
- [ ] `sudo scripts/ops/deploy.sh --allow-signup` → "✔ deployed <commit>" (§৯)
- [ ] `https://<domain>/signup` দিয়ে প্রথম account ও কাঠামো তৈরি (§৯)
- [ ] `ALLOW_SIGNUP=false`, তারপর `check-env.sh` OK, তারপর app recreate (§৯)
- [ ] `/signup` "বন্ধ" দেখায়; login পেজে signup লিংক নেই (§৯)

## E. যাচাই
- [ ] `/api/health` → `"status":"ok"` ও সঠিক version (§১০)
- [ ] HSTS, CSP, X-Frame-Options header আছে; http থেকে https-এ redirect হয় (§১০)
- [ ] বাইরে থেকে 3000 ও 5432 বন্ধ; `ss -tlnp`-এ 3000 শুধু 127.0.0.1-এ (§১০)
- [ ] `check-integrity.mjs` → `RESULT: OK` (§১০)
- [ ] App সত্যিই `ledger_app` হিসেবে সংযুক্ত: `sudo docker compose --env-file .env.docker exec db psql -U ledger -d office_ledger -Atc "select distinct usename from pg_stat_activity where datname = current_database()"` → `ledger` (এই psql নিজে) ও `ledger_app` (app) (`docs/DB-ROLES.md`)
- [ ] ব্রাউজারে লগইন, একটি সেশনে উপস্থিতি, মাসিক রিপোর্ট, PDF ও Excel download কাজ করে
- [ ] মোবাইলে একবার লগইন করে দেখা
- [ ] **`sudo scripts/ops/verify-production.sh` → `RESULT: OK`** (§১০)

## F. Backup ও পুনরুদ্ধার
- [ ] `/etc/cron.d/office-ledger` ও `/etc/logrotate.d/office-ledger` বসানো (§১১)
- [ ] একবার হাতে backup: `docker compose … run --rm --no-deps backup` → `ok …dump` (§১১)
- [ ] `restore-verify.sh <সর্বশেষ dump>` → "✔ … restorable and consistent" (§১২)
- [ ] পরদিন `/var/log/office-ledger/backup.log`-এ রাতের backup সফল দেখা গেছে (§১১)
- [ ] age key জোড়া **নিজের কম্পিউটারে** বানানো; private key password manager-এ আর ছাপা কপি নিরাপদ জায়গায়; VPS-এ শুধু public key (§১১ক ধাপ ১)
- [ ] Off-site storage: মোছার অধিকারহীন key, versioning বা lifecycle নিয়ম; `/etc/office-ledger` (700) আর `rclone.conf` (600) (§১১ক ধাপ ২–৩)
- [ ] `.env.docker`-এ `OFFSITE_REMOTE`, `BACKUP_AGE_RECIPIENT`, `BACKUP_PING_URL`; `check-env.sh` OK (§১১ক ধাপ ৪)
- [ ] `docker compose … run --rm offsite` → "encrypted, uploaded, verified"; `offsite-status.sh` → "current" (§১১ক ধাপ ৫)
- [ ] **প্রথম restore drill সফল:** `offsite-restore-drill.sh --identity …` → "can be recovered with this key"; তারপর key VPS থেকে `shred` (§১১ক ধাপ ৬)
- [ ] Ping সেবায় (যেমন healthchecks.io) দৈনিক check আর email সতর্কতা চালু
- [ ] Backup-এ ব্যক্তিগত তথ্য আছে: কারা backup দেখতে পারে, সেটা সীমিত করা

## G. পর্যবেক্ষণ ও প্রক্রিয়া
- [ ] বাইরের uptime monitor `https://<domain>/api/health`-এ, ব্যর্থ হলে email (§১৫)
- [ ] Disk ব্যবহারের সতর্কতা ৮০%-এ (backup, log আর Docker build cache বাড়তে থাকে); মাসে একবার `docker builder prune -f` (§১৬)
- [ ] দলের সবাই জানে: deploy শুধু `scripts/ops/deploy.sh` দিয়ে, rollback `rollback.sh` দিয়ে, সরাসরি `docker compose up` নয় (§১৩, §১৪, §১৬)
- [ ] পাসওয়ার্ড ভুলে গেলে `reset-password.mjs` কে চালাবেন, তা নির্ধারিত (§১৬)
- [ ] পুরোনো image মুছবেন না (rollback-এর জন্য); disk ভরলে শুধু শেষ ৩টি version রেখে বাকিগুলো মুছবেন

## H. প্রতিটি নতুন release-এর আগে
- [ ] নতুন migration থাকলে সেটা শুধু-যোগ-করা (additive) কি না দেখা; মোছা বা নাম বদলানো দুই release-এ ভাগ করা (§১৪)
- [ ] Release-এর আগে সর্বশেষ backup-এর `restore-verify.sh` সফল
- [ ] কম ব্যস্ত সময়ে `deploy.sh` চালানো (app বদলের সময় ~১ সেকেন্ডের বিরতি)
- [ ] Deploy-এর পরে health, লগইন আর একটা রিপোর্ট দেখা; সমস্যা হলে `rollback.sh`
