# Office Ledger — VPS Deployment Guide (Ubuntu)

এই নির্দেশিকা অনুসরণ করে একটি নতুন Ubuntu VPS-এ ধাপে ধাপে Office Ledger চালু করা যাবে। কমান্ডগুলো হুবহু কপি করে চালানোর জন্য লেখা। যেখানে আপনার নিজের মান বসাতে হবে, সেখানে `ledger.example.org` বা `you@example.org` আছে।

> **কী বাস্তবে পরীক্ষিত (Phase 6 ধাপ ৮), আর কী নয়, তা §17-এ আছে।**
> সংক্ষেপে:
> - Docker stack, Caddy reverse proxy (HTTPS, HSTS, body limit), deploy, backup, restore, rollback ও health check এই repository-র script দিয়েই একটি আলাদা staging deployment-এ চালিয়ে পরীক্ষা করা হয়েছে।
> - আসল Ubuntu VPS-এ package install, Let's Encrypt certificate আর ufw sandbox-এ চালানো সম্ভব হয়নি। এগুলো Docker ও Caddy-র official নির্দেশনা অনুযায়ী লেখা।

---

## ০. কাঠামো এক নজরে

```
Internet ──443/80──► Caddy (host, Let's Encrypt TLS, HSTS)
                       │ reverse_proxy 127.0.0.1:3000
                       ▼
               ┌──────── docker compose (/opt/office-ledger) ─────────┐
               │ app      Next.js + Chromium (PDF)   127.0.0.1:3000  │
               │          connects as ledger_app (no DDL, history append-only) │
               │ migrate  prisma migrate deploy (one-shot)           │
               │ backup-pre-migrate  verified pg_dump (one-shot)     │
               │ db-roles  least-privilege role ledger_app (one-shot) │
               │ db       PostgreSQL 16 (port খোলা নয়, শুধু ভেতরের network) │
               └──────────────────────────────────────────────────────┘
               volume: pgdata          backups: /var/backups/office-ledger
```

- বাইরে থেকে খোলা থাকবে শুধু 22 (SSH), 80 ও 443। App আর database কখনো সরাসরি বাইরে খোলা থাকে না।
- প্রতিটি deploy-এ migration-এর আগে **বাধ্যতামূলক, যাচাই করা backup** নেওয়া হয়। Backup ব্যর্থ হলে migration চলে না, আর চলমান app অক্ষত থাকে।

## ১. Server-এর প্রয়োজনীয়তা

| | সর্বনিম্ন | প্রস্তাবিত (~৫,০০০ জনশক্তি) |
|---|---|---|
| OS | Ubuntu 22.04 / 24.04 LTS (64-bit) | Ubuntu 24.04 LTS |
| CPU | 2 vCPU | 2–4 vCPU |
| RAM | 2 GB (তখন `PDF_MAX_PAGES=60`) | **4–8 GB** (`PDF_MAX_PAGES=200`) |
| Disk | 20 GB SSD | 40 GB SSD বা বেশি (backup-এর জায়গাসহ) |
| Swap | 2 GB | 2–4 GB |

পরিমাপ করা তথ্য (`docs/PERFORMANCE.md`):
- ২০০ পৃষ্ঠার PDF-এ container প্রায় ২.১ GB RAM নেয়।
- ৫,০০০ জনের ১২ মাসের ডেটার একটি backup প্রায় ৩০ MB। তৈরি হতে ~৫ সেকেন্ড, restore হতে ~৬ সেকেন্ড লাগে।

## ২. Domain ও DNS

আপনার DNS provider-এ একটি record যোগ করুন:

| Type | Name | Value |
|---|---|---|
| A | `ledger` (অর্থাৎ ledger.example.org) | VPS-এর IPv4 ঠিকানা |
| AAAA (ঐচ্ছিক) | `ledger` | VPS-এর IPv6 ঠিকানা |

যাচাই করুন: `dig +short ledger.example.org` VPS-এর IP দেখাবে। DNS ঠিক না হলে Let's Encrypt certificate পাওয়া যাবে না।

## ৩. Server-এর প্রাথমিক নিরাপত্তা

প্রথমবার root হিসেবে লগইন করে নিচের কাজগুলো করুন।

```bash
# 1) নতুন sudo user তৈরি করুন (root দিয়ে প্রতিদিনের কাজ নয়)
adduser deploy
usermod -aG sudo deploy
rsync --archive --chown=deploy:deploy ~/.ssh /home/deploy   # আপনার SSH key কপি

# 2) সিস্টেম হালনাগাদ ও স্বয়ংক্রিয় নিরাপত্তা আপডেট
apt update && apt -y upgrade
apt -y install unattended-upgrades git curl ca-certificates openssl
dpkg-reconfigure -plow unattended-upgrades

# 3) Swap (RAM কম হলে PDF তৈরির সময় সুরক্ষা)
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

**SSH শক্ত করা:** নতুন terminal-এ `ssh deploy@VPS_IP` দিয়ে লগইন নিশ্চিত করার পরেই এটা করুন। তারপর `/etc/ssh/sshd_config`-এ এই দুটো লাইন দিন:

```
PasswordAuthentication no
PermitRootLogin no
```

```bash
sudo systemctl restart ssh
```

এরপরের সব কমান্ড `deploy` user হিসেবে `sudo` দিয়ে চালাবেন।

## ৪. Firewall (ufw)

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status verbose
```

> **গুরুত্বপূর্ণ:** Docker-এর publish করা port **ufw-কে পাশ কাটিয়ে যায়**।
> - এজন্য app শুধু `127.0.0.1`-এ বাঁধা থাকে (`APP_BIND=127.0.0.1`)। Database-এর কোনো port publish করা নেই।
> - `scripts/ops/check-env.sh` `APP_BIND=0.0.0.0` পেলে deploy আটকে দেয়।
> - Deploy-এর পরে §১০-এ যাচাই করবেন যে 3000 ও 5432 বাইরে খোলা নেই।

## ৫. Docker Engine ও Docker Compose

Docker-এর official repository থেকে install করুন। Ubuntu-র `docker.io` package পুরোনো হতে পারে।

```bash
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt update
sudo apt -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
docker --version && docker compose version     # Compose v2.20 বা নতুন হতে হবে
```

> `deploy` user-কে `docker` group-এ যোগ করলে প্রতিবার sudo লাগে না। তবে docker group কার্যত root-এর সমান ক্ষমতা দেয়। এই নির্দেশিকা সব docker কমান্ড `sudo` দিয়ে চালায়।

## ৬. Caddy (HTTPS reverse proxy)

```bash
sudo apt -y install debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt -y install caddy
```

কোড নামানোর পরে (§৭) Caddy-র config বসান:

```bash
sudo cp /opt/office-ledger/deploy/Caddyfile /etc/caddy/Caddyfile
# domain ও email (Let's Encrypt-এর মেয়াদ সংক্রান্ত নোটিশের জন্য)
printf 'DOMAIN=ledger.example.org\nACME_EMAIL=you@example.org\n' | sudo tee /etc/caddy/office-ledger.env
# systemd যেন এই env file পড়ে
sudo mkdir -p /etc/systemd/system/caddy.service.d
printf '[Service]\nEnvironmentFile=/etc/caddy/office-ledger.env\n' | sudo tee /etc/systemd/system/caddy.service.d/office-ledger.conf
sudo mkdir -p /var/log/caddy && sudo chown caddy:caddy /var/log/caddy
sudo systemctl daemon-reload
sudo caddy validate --config /etc/caddy/Caddyfile --envfile /etc/caddy/office-ledger.env
sudo systemctl restart caddy
```

`deploy/Caddyfile` যা করে:
- স্বয়ংক্রিয় Let's Encrypt certificate, আর http থেকে https-এ redirect।
- HSTS (১ বছর)।
- `Server` header লুকানো।
- 6 MB-এর বড় request আটকানো (Excel import সর্বোচ্চ 5 MB)।
- JSON log (`/var/log/caddy/office-ledger.log`, নিজে থেকে rotate হয়)।

App নিজেই CSP, X-Frame-Options, nosniff, Referrer-Policy আর Permissions-Policy পাঠায়।

> Caddyfile-এ **ইচ্ছা করেই active health check নেই।** App container একটাই, তাই health ব্যর্থ হলে Caddy সেই একমাত্র upstream সরিয়ে দিলে আংশিক সমস্যাও পুরো বিভ্রাটে পরিণত হয়। Staging-এ দেখা গেছে, migration ব্যর্থ হওয়ার সময় পুরোনো app ব্যবহারকারীদের ঠিকঠাক সেবা দিচ্ছিল। `/api/health` তাই শুধু Docker আর বাইরের monitor-এর জন্য (§১৫)।

## ৭. কোড নামানো

Repository-টা **private**, তাই VPS-কে একটা **read-only deploy key** দিন। এতে কোনো পাসওয়ার্ড বা token লাগে না, আর এই key দিয়ে শুধু এই একটা repo পড়া যায়।

```bash
# deploy user হিসেবে (sudo নয়)
ssh-keygen -t ed25519 -N "" -C "office-ledger-vps-deploy" -f ~/.ssh/office_ledger_deploy
cat >> ~/.ssh/config <<'CFG'
Host github-office-ledger
  HostName github.com
  User git
  IdentityFile ~/.ssh/office_ledger_deploy
  IdentitiesOnly yes
CFG
chmod 600 ~/.ssh/config
cat ~/.ssh/office_ledger_deploy.pub        # এই PUBLIC key-টি GitHub-এ যোগ করুন (নিচে)
```

GitHub-এ: repo, তারপর **Settings → Deploy keys → Add deploy key**। Title দিন `office-ledger-vps`, Key-তে উপরের `.pub` লাইনটা দিন। **"Allow write access" টিক দেবেন না।**

```bash
ssh -T github-office-ledger                # "Hi Shifat2532/Office-Ledger! You've successfully authenticated…" আসা উচিত
sudo mkdir -p /opt/office-ledger && sudo chown deploy:deploy /opt/office-ledger
git clone github-office-ledger:Shifat2532/Office-Ledger.git /opt/office-ledger
cd /opt/office-ledger
git log --oneline -1                       # default branch-এর সর্বশেষ commit — এটি release commit-এর সঙ্গে মেলান
# অন্য কোনো নির্দিষ্ট version চাইলে: git checkout --detach <commit-বা-tag>
```

## ৮. Environment configuration

```bash
cd /opt/office-ledger
cp .env.docker.example .env.docker
chmod 600 .env.docker
openssl rand -hex 24      # এই মানটি POSTGRES_PASSWORD হিসেবে বসাবেন
openssl rand -hex 24      # আরেকটি নতুন মান: APP_DB_PASSWORD
nano .env.docker
sudo mkdir -p /var/backups/office-ledger /var/log/office-ledger
sudo chmod 700 /var/backups/office-ledger
```

যে মানগুলো অবশ্যই বদলাতে হবে:

| Variable | মান | কেন |
|---|---|---|
| `POSTGRES_PASSWORD` | `openssl rand -hex 24`-এর ফল (≥ 24 অক্ষর, hex) | Database-এর পাসওয়ার্ড। `@ : / ? # %` চিহ্ন database URL ভেঙে দেয়, তাই hex ব্যবহার করুন |
| `APP_DB_PASSWORD` | আরেকটি আলাদা `openssl rand -hex 24`-এর ফল | App-এর সীমিত database role `ledger_app`-এর পাসওয়ার্ড। এটা শুধু সারি পড়া-লেখা করতে পারে, ইতিহাস ও audit-এ শুধু যোগ করতে পারে, কোনো DDL নয়। `POSTGRES_PASSWORD` (owner) শুধু migration, backup ও restore-এ ব্যবহার হয়। দুটো এক হলে `check-env.sh` আটকে দেয়। বিস্তারিত `docs/DB-ROLES.md` |
| `APP_ORIGIN` | `https://ledger.example.org` (শেষে `/` নয়) | CSRF সুরক্ষা এই origin-এর সঙ্গে মেলায়। Compose এটা ছাড়া চালু হবে না |
| `COOKIE_SECURE` | `true` | Cookie শুধু HTTPS-এ যাবে। এখন default-ও true |
| `ALLOW_SIGNUP` | `false` (শুধু প্রথম account তৈরির সময় `true`, §৯) | খোলা signup বন্ধ |
| `APP_BIND` | `127.0.0.1` | শুধু Caddy app-এ পৌঁছাতে পারবে |
| `BACKUP_DIR` | `/var/backups/office-ledger` | কোডের folder-এর বাইরে, mode 700 |
| `PDF_MAX_PAGES` | 4 GB+ RAM হলে `200`, 2 GB হলে `60` | PDF তৈরির সময় মেমরির সুরক্ষা |

যাচাই করুন:

```bash
sudo scripts/ops/check-env.sh .env.docker
```

এই script development credential বা অনিরাপদ মান পেলে deploy আটকে দেয়:
- template-এর placeholder বা পরিচিত dev পাসওয়ার্ড, ছোট পাসওয়ার্ড
- `http://` বা `localhost` origin
- `COOKIE_SECURE=false`, signup চালু, `0.0.0.0` bind
- ফাইলের permission 600 না হলে

RAM-এর তুলনায় `PDF_MAX_PAGES` বেশি হলে সতর্কবার্তা দেয়।

## ৯. প্রথম deploy ও প্রথম account

```bash
cd /opt/office-ledger
# প্রথম account তৈরির জন্য সাময়িকভাবে: ALLOW_SIGNUP=true (.env.docker-এ)
sudo scripts/ops/deploy.sh --allow-signup
```

`deploy.sh` এই ক্রমে কাজ করে:
1. env যাচাই।
2. Git commit থেকে version নির্ধারণ (কোডে uncommitted পরিবর্তন থাকলে থেমে যায়)।
3. `office-ledger:<commit>` image build।
4. **যাচাই করা backup → migration → app role (`ledger_app`) ও তার অধিকার।** এই সময় পুরোনো app চলতেই থাকে।
5. App বদল।
6. `/api/health` থেকে নতুন version নিশ্চিত হওয়া পর্যন্ত অপেক্ষা।

এরপর:
1. ব্রাউজারে `https://ledger.example.org/signup` খুলে আপনার সাংগঠনিক কাঠামো ও প্রথম account তৈরি করুন।
2. **সঙ্গে সঙ্গে signup বন্ধ করুন:**

   ```bash
   sed -i 's/^ALLOW_SIGNUP=true/ALLOW_SIGNUP=false/' .env.docker
   sudo scripts/ops/check-env.sh .env.docker
   sudo docker compose --env-file .env.docker up -d --no-deps --force-recreate app
   ```

3. যাচাই করুন: `/signup` পেজে "বন্ধ" বার্তা দেখায় আর login পেজে signup লিংক নেই।

## ১০. Deploy-এর পরে যাচাই

```bash
curl -s https://ledger.example.org/api/health
# {"status":"ok","checks":{"app":"ok","database":"ok","migrations":"ok"},"version":"<commit>",...}
curl -sI https://ledger.example.org/login | grep -iE 'strict-transport|content-security|x-frame'
curl -sI http://ledger.example.org/login | head -1          # 308 → https
sudo ss -tlnp | grep -E ':3000|:5432'                        # 3000 শুধু 127.0.0.1-এ; 5432 নেই
sudo docker compose --env-file .env.docker ps                # app ও db: healthy
sudo docker compose --env-file .env.docker exec app node scripts/check-integrity.mjs   # RESULT: OK
```

বাইরের অন্য কোনো কম্পিউটার থেকে `nc -zv VPS_IP 3000` আর `nc -zv VPS_IP 5432` চালালে দুটোই ব্যর্থ হওয়া উচিত।

**সবকিছু একসঙ্গে যাচাই (read-only, কিছু বদলায় না):**

```bash
sudo scripts/ops/verify-production.sh
```

যা দেখে:
- **Server:** OS, Docker/Compose, swap, ডিস্ক, NTP, স্বয়ংক্রিয় আপডেট, SSH-এর নিয়ম, ufw।
- **App:** খোলা port, container-এর health, app `ledger_app` হিসেবে চলছে কি না, integrity।
- **বাইরে থেকে:** আসল domain-এ HTTPS ও certificate, HSTS ও CSP, redirect, signup বন্ধ।
- **Backup:** cron, local backup আর **encrypted off-site backup**।

`RESULT: OK` না আসা পর্যন্ত production-এ যাবেন না। মাসে একবার আবার চালান।

## ১১. Backup — স্বয়ংক্রিয়, যাচাই করা, retention-সহ

**কোথায়:** `BACKUP_DIR` (`/var/backups/office-ledger`, mode 700)। ফাইলের নাম `<db>-<class>-<UTC time>.dump`, সঙ্গে `.sha256`, দুটোই mode 600।

**কীভাবে:**
- `pg_dump` custom format, PostgreSQL 16-এর container থেকে (server-এর সঙ্গে একই version)।
- Dump চূড়ান্ত নাম পায় শুধু যাচাইয়ের পরে: ফাইল পড়া যায় কি না, আর মূল ১৫টি table-এর ডেটা আছে কি না। আংশিক ফাইল নিজে থেকে মুছে যায়।

| Class | কখন | কতগুলো রাখা হয় (env দিয়ে বদলানো যায়) |
|---|---|---|
| `premigrate` | প্রতিটি deploy-এর migration-এর আগে, **বাধ্যতামূলক** | 10 (`BACKUP_KEEP_PREMIGRATE`) |
| `daily` | প্রতিদিন (cron) | 14 (`BACKUP_KEEP_DAILY`) |
| `weekly` | রবিবারের cron | 8 (`BACKUP_KEEP_WEEKLY`) |
| `monthly` | মাসের ১ তারিখের cron | 12 (`BACKUP_KEEP_MONTHLY`) |
| `manual` | rollback ও restore-এর আগে নিরাপত্তার জন্য, বা হাতে নেওয়া | কখনো নিজে থেকে মোছে না |

**Cron ও log rotation বসান:**

```bash
sudo cp deploy/office-ledger.cron /etc/cron.d/office-ledger && sudo chmod 644 /etc/cron.d/office-ledger
sudo cp deploy/office-ledger.logrotate /etc/logrotate.d/office-ledger
# একবার হাতে চালিয়ে দেখুন
cd /opt/office-ledger && sudo docker compose --env-file .env.docker run --rm --no-deps backup
ls -l /var/backups/office-ledger
```

Cron ফাইল দুটো কাজ করে:
- **প্রতিদিন ০২:১৫:** backup।
- **প্রতি রবিবার ০৩:৪৫:** সর্বশেষ backup একটা ফেলে-দেওয়ার মতো আলাদা database-এ restore করে চালু database-এর সঙ্গে মেলানো।

ফলাফল `/var/log/office-ledger/*.log`-এ থাকে। সপ্তাহে একবার এই log দেখুন।

> `--no-deps` জরুরি। এতে backup শুধু চালু database-এ সংযোগ করে, compose-এর অন্য কিছু বদলায় না। Staging-এ দেখা গেছে, এটা ছাড়া compose config বদলে থাকলে cron চুপচাপ database container নতুন করে বানিয়ে ফেলত।

> **একই VPS-এ রাখা backup VPS হারালে হারিয়ে যায়।** তাই §১১ক-এর encrypted off-site কপি **বাধ্যতামূলক** ধরুন। `verify-production.sh` এটা না থাকলে FAIL দেখায়।

## ১১ক. Encrypted off-site backup

**কাঠামো:**
- রোজ রাতে local backup-এর পরে প্রতিটি নতুন dump **`age` দিয়ে public-key encryption** হয়। তারপর **`rclone`** দিয়ে অন্য জায়গায় (S3, Backblaze B2, Wasabi, বা অন্য server-এ SFTP) পাঠানো হয়।
- **Upload-এর পরে পুরো ফাইল আবার নামিয়ে hash মেলানো হয়।**

**যা নিশ্চিত হয়:**
- **VPS-এ থাকে শুধু public key।** Private key থাকে আপনার কাছে, offline। তাই VPS hack হলেও off-site backup কেউ পড়তে পারবে না। (Backup-এ সব সদস্যের নাম, মোবাইল নম্বর আর উপস্থিতির তথ্য আছে।)
- **age-এর encryption authenticated।** Storage-এর নিয়ন্ত্রণ যার হাতে, সে ফাইল বদলে checksum নতুন করে বানালেও decrypt ব্যর্থ হয় (staging-এ পরীক্ষিত)।
- **VPS-এর storage key-এ মোছার অধিকার না দিলে** কেউ VPS দখল করেও off-site কপি মুছতে পারবে না। পুরোনো কপি মোছার কাজ storage-এর নিজস্ব lifecycle নিয়মে হয়।
- **Backup বন্ধ হয়ে গেলে সতর্কতা:** `BACKUP_PING_URL` (যেমন healthchecks.io) সফল হলে ping পায়, ব্যর্থ হলে `/fail` পায়। একদিন ping না এলে সেবাটা আপনাকে email করবে।

### ধাপ ১: key তৈরি — আপনার নিজের কম্পিউটারে, VPS-এ নয়

```bash
# Ubuntu/Debian: sudo apt install age   ·   macOS: brew install age   ·   Windows: winget install FiloSottile.age
age-keygen -o office-ledger-backup.key
# "Public key: age1…" লাইনটি কপি করুন — শুধু এটিই VPS-এ যাবে
```

**`office-ledger-backup.key` (private key) কোথায় রাখবেন:**
- password manager-এ রাখুন, সঙ্গে একটা ছাপা কপি নিরাপদ জায়গায়।
- **এটা হারালে off-site backup আর কখনো খোলা যাবে না।**
- চাইলে আরেকজন দায়িত্বশীল ব্যক্তির জন্য দ্বিতীয় key বানিয়ে দুটো public key কমা দিয়ে একসঙ্গে দিন: `BACKUP_AGE_RECIPIENT=age1aaa…,age1bbb…`। তখন যেকোনো একটা key দিয়েই খোলা যাবে।

### ধাপ ২: storage

| বিকল্প | rclone `type` | পরামর্শ |
|---|---|---|
| Backblaze B2 | `b2` | সস্তা। Bucket-এ lifecycle নিয়ম বসান (যেমন ৪০০ দিনের পুরোনো version মোছা)। Application key-এ শুধু `listBuckets, listFiles, readFiles, writeFiles` দিন, **`deleteFiles` নয়** |
| AWS S3 / Wasabi / অন্যান্য S3 | `s3` | Versioning বা Object Lock চালু রাখুন, আর lifecycle নিয়ম দিন। IAM policy-তে `s3:DeleteObject` দেবেন না |
| অন্য একটা server | `sftp` | আলাদা user, অন্য জায়গায় থাকা server। ওই server-এর host key `known_hosts_file`-এ রাখুন |

### ধাপ ৩: VPS-এ rclone config (storage-এর credential এখানেই থাকে, কোডের বাইরে)

```bash
sudo mkdir -p /etc/office-ledger && sudo chmod 700 /etc/office-ledger
sudo nano /etc/office-ledger/rclone.conf && sudo chmod 600 /etc/office-ledger/rclone.conf
```

remote-এর নাম `offsite` রাখুন। উদাহরণ (একটাই বেছে নিন):

```ini
[offsite]
type = b2
account = <keyID>
key = <applicationKey>
hard_delete = false

# অথবা S3:
# [offsite]
# type = s3
# provider = AWS            # Wasabi, Other …
# access_key_id = …
# secret_access_key = …
# region = ap-southeast-1
# endpoint =                # AWS ছাড়া অন্য provider-এর endpoint

# অথবা SFTP:
# [offsite]
# type = sftp
# host = backup.example.org
# user = office-ledger
# key_file = /config/id_ed25519      # container-এর ভেতরের পথ = /etc/office-ledger/id_ed25519 (chmod 600)
# known_hosts_file = /config/known_hosts   # = /etc/office-ledger/known_hosts (ssh-keyscan backup.example.org)
```

> Credential দেখতে না চাইলে rclone নিজেই ধাপে ধাপে প্রশ্ন করে config বানাতে পারে:
> `sudo docker run --rm -it -v /etc/office-ledger:/config office-ledger-ops:current rclone config --config /config/rclone.conf`

### ধাপ ৪: `.env.docker`

```
OFFSITE_REMOTE=offsite:<bucket-name>/office-ledger     # remote:bucket/path
BACKUP_AGE_RECIPIENT=age1…                              # শুধু PUBLIC key (একাধিক হলে কমা দিয়ে)
OFFSITE_CONFIG_DIR=/etc/office-ledger                  # rclone.conf (+ SFTP key/known_hosts), mode 700/600
BACKUP_PING_URL=https://hc-ping.com/<uuid>              # ঐচ্ছিক, কিন্তু প্রস্তাবিত
# OFFSITE_PRUNE_DAYS=                                   # খালি রাখুন; মোছার কাজ storage-এর lifecycle-এ
```

`sudo scripts/ops/check-env.sh .env.docker` যাচাই করে:
- public key-এর রূপ ঠিক আছে কি না
- ভুল করে **private key বসানো হয়েছে কি না** (তাহলে error দেয়)
- `/etc/office-ledger` (700) ও তার ভেতরের `rclone.conf` (600) আছে কি না

### ধাপ ৫: চালু ও প্রথম পরীক্ষা

```bash
sudo scripts/ops/deploy.sh                    # off-site tools-এর image (office-ledger-ops) build করে
sudo docker compose --env-file .env.docker run --rm offsite        # এখনকার সব local backup পাঠায় ও যাচাই করে
sudo docker compose --env-file .env.docker run --rm --entrypoint sh offsite /ops/offsite-status.sh
```

`deploy/office-ledger.cron` (§১১) রোজ ০২:১৫-তে local backup সফল হলে সঙ্গে সঙ্গে off-site কপিও পাঠায়। ফলাফল `/var/log/office-ledger/offsite.log`-এ থাকে।

### ধাপ ৬: মাসিক restore drill (private key লাগে)

Key মাত্র কয়েক মিনিটের জন্য VPS-এ আনুন, drill চালান, তারপর মুছে দিন:

```bash
scp office-ledger-backup.key deploy@VPS:/tmp/drill.key                       # আপনার কম্পিউটার থেকে
sudo scripts/ops/offsite-restore-drill.sh --identity /tmp/drill.key          # VPS-এ
shred -u /tmp/drill.key
```

Drill-এর ধাপ:
1. সর্বশেষ off-site কপি নামানো।
2. Encrypted ফাইলের hash যাচাই।
3. Decrypt করা।
4. **মূল backup-এর hash-এর সঙ্গে মেলানো।**
5. Throw-away database-এ restore।
6. Integrity আর **লক করা মাসের fingerprint** চালু database-এর সঙ্গে তুলনা।

Decrypt করা ফাইল একটা private অস্থায়ী folder-এ থাকে, আর শেষে মুছে যায়।

### VPS হারিয়ে গেলে

1. নতুন VPS-এ §৩–§১০ অনুসরণ করুন। আগের `.env.docker`-এর মান (নতুন server-এ নতুন পাসওয়ার্ড দিলেও চলে) আর rclone config লাগবে।
2. Off-site থেকে সর্বশেষ backup নামিয়ে decrypt করুন, তারপর restore করুন:

```bash
# আপনার কম্পিউটার থেকে: scp office-ledger-backup.key deploy@NEW_VPS:/tmp/drill.key
sudo mkdir -m 700 /root/dr
sudo docker compose --env-file .env.docker run --rm --no-deps -T --entrypoint sh \
  -v /tmp/drill.key:/key:ro -v /root/dr:/out offsite /ops/offsite-fetch.sh latest
sudo scripts/ops/restore.sh /root/dr/<নাম>.dump          # নিশ্চিত করতে database-এর নাম টাইপ করতে হবে
shred -u /tmp/drill.key; sudo rm -rf /root/dr
```

## ১২. Restore

**ক) শুধু যাচাই (production-এ কিছুই বদলায় না):**

```bash
sudo scripts/ops/restore-verify.sh /var/backups/office-ledger/<file>.dump
```

ধাপগুলো:
1. Checksum যাচাই।
2. বাইরের network-বিচ্ছিন্ন একটা অস্থায়ী PostgreSQL 16 container চালু করা।
3. `pg_restore --exit-on-error`।
4. `check-integrity.mjs` (১৩টি নিয়ম)।
5. **প্রতিটি লক করা মাসের fingerprint** চালু database-এর সঙ্গে মেলানো, আর table-এর সংখ্যা পাশাপাশি দেখানো।
6. Container ও network মুছে ফেলা।

**খ) দুর্যোগ পুনরুদ্ধার (database বদলে দেয়, কিছু মোছে না):**

```bash
sudo scripts/ops/restore-verify.sh /var/backups/office-ledger/<file>.dump   # আগে যাচাই
sudo scripts/ops/restore.sh /var/backups/office-ledger/<file>.dump          # নিশ্চিত করতে database-এর নাম টাইপ করতে হবে
```

ধাপগুলো:
1. Checksum যাচাই।
2. বর্তমান অবস্থার safety backup (`manual`)।
3. App বন্ধ।
4. **বর্তমান database-এর নাম বদলে `<db>_before_restore_<time>` রাখা, মোছা হয় না।**
5. নতুন database-এ restore।
6. Migration।
7. App চালু ও health check।

Restore ব্যর্থ হলে আগের database নিজে থেকেই ফিরে আসে। সব ঠিক আছে নিশ্চিত হওয়ার পর পুরোনো database নিজে মুছবেন। Script শেষে সেই কমান্ড দেখায়।

## ১৩. নতুন version deploy (update)

> **Phase 6-এর ধাপ ৮-এর installation থেকে upgrade করলে:** প্রথমে `.env.docker`-এ `APP_DB_PASSWORD=$(openssl rand -hex 24)` যোগ করুন। `deploy.sh` নিজেই `ledger_app` role তৈরি করবে (`docs/DB-ROLES.md` §৪)।

```bash
cd /opt/office-ledger
git fetch && git checkout <new-tag-or-branch> && git pull
sudo scripts/ops/check-env.sh .env.docker
sudo scripts/ops/deploy.sh
```

- Backup বা migration ব্যর্থ হলে app বদলায় না, পুরোনো version চলতে থাকে। Staging-এ ইচ্ছাকৃত ব্যর্থতায় ৮/৮ বার health 200 ছিল।
- App বদলের মুহূর্তে প্রায় ১ সেকেন্ড অনুরোধ ব্যর্থ হতে পারে (একটা container, zero-downtime নয়)। কম ব্যস্ত সময়ে deploy করুন।
- পুরোনো image মুছবেন না, rollback-এ লাগবে: `sudo docker images office-ledger`।
- কোন version কখন চলেছে, তা `.deploy/history`-তে লেখা থাকে।

## ১৪. Rollback

```bash
sudo scripts/ops/rollback.sh              # ঠিক আগের version-এ
sudo scripts/ops/rollback.sh <commit>     # নির্দিষ্ট version-এ
```

**সাধারণ ক্ষেত্র (নতুন release-এ কোনো migration নেই):**
1. Script নিশ্চিত হয় যে database-এর সব migration লক্ষ্য version চেনে।
2. Safety backup নেয়।
3. App-কে পুরোনো image-এ বদলায়।
4. `/api/health` থেকে সেই version নিশ্চিত করে।

ডেটায় কোনো পরিবর্তন হয় না। Staging-এ ১৩ সেকেন্ড লেগেছে।

**জটিল ক্ষেত্র (নতুন release কোনো migration যোগ করেছে):** Prisma migration-এর "down" ধাপ নেই। পুরোনো কোড নতুন schema-র উপর চালানো ঝুঁকিপূর্ণ, তাই `rollback.sh` **থেমে যায়** (exit 2) আর অচেনা migration-এর তালিকা দেখায়। দুটো পথ:

1. **Fix forward (প্রস্তাবিত, কোনো ডেটা হারায় না):** সমস্যা ঠিক করে নতুন version deploy করুন।
2. **Migration-পূর্ব backup-এ ফেরা:** ওই release-এর deploy-এর সময় নেওয়া `premigrate` backup দিয়ে:

   ```bash
   ls -1t /var/backups/office-ledger/*-premigrate-*.dump
   sudo scripts/ops/restore-verify.sh <that dump>
   sudo scripts/ops/restore.sh --to-version <old-commit> <that dump>
   ```

   **সেই backup-এর পরে লেখা সব ডেটা (উপস্থিতি, সদস্য, নোট) হারাবে।** বর্তমান database নাম বদলে রাখা থাকে, তাই দরকার হলে সেখান থেকে হাতে উদ্ধার করা যায়।

Staging-এ পুরো জটিল ক্ষেত্রটা চালিয়ে দেখা হয়েছে:
1. Migration-সহ version ৩ deploy।
2. Version ২-এ rollback প্রত্যাখ্যাত।
3. Backup যাচাই।
4. `restore.sh --to-version`।
5. ফল:
   - নতুন table ও পরে লেখা ডেটা চলে গেছে, পুরোনো database অক্ষত।
   - ১১টি লক করা মাসের fingerprint হুবহু এক।
   - সব table-এর সংখ্যা এক, integrity OK।

**Migration ব্যর্থ হলে (deploy-এর সময়):**

- `deploy.sh` থেমে যায়, আর app বদলায় না। পুরোনো version ব্যবহারকারীদের সেবা দিতে থাকে।
- `/api/health` 503 (`"migrations":"failed"`) দেয়, তাই monitor সতর্ক করে।
- PostgreSQL-এ ব্যর্থ migration-এর বদলগুলো বাতিল হয়ে যায়। Staging-এ ব্যর্থ migration-এর প্রথম `ALTER TABLE`-ও প্রয়োগ হয়নি।

তবে Prisma migration-টাকে "ব্যর্থ" হিসেবে মনে রাখে। ঠিক করতে:

```bash
sudo docker compose --env-file .env.docker logs migrate | tail -30           # কোন migration, কী error
APP_VERSION=<failed-commit> sudo -E docker compose --env-file .env.docker run --rm --no-deps \
  migrate npx prisma migrate resolve --rolled-back <migration_name>          # "rolled back" চিহ্ন দেওয়া
curl -s http://127.0.0.1:3000/api/health                                     # আবার "status":"ok"
# migration ঠিক করে নতুন commit → sudo scripts/ops/deploy.sh
```

যদি migration-এর একটা অংশ প্রয়োগ হয়ে থাকে (যেমন transaction-এর বাইরে চলে এমন কমান্ড), তাহলে `resolve`-এর আগে সেটা হাতে ফেরাতে হবে। অথবা ওই deploy-এর `premigrate` backup restore করতে হবে (§১২খ, `--to-version <চলমান version>`)।

**Migration লেখার নিয়ম (rollback সহজ রাখতে):**
- শুধু যোগ করুন, অর্থাৎ নতুন table, নতুন nullable column।
- Column বা table মোছা বা নাম বদলানো দুই release-এ ভাগ করুন: আগে কোড সেটা ব্যবহার বন্ধ করবে, পরের release-এ মুছবে।
- তাহলে আগের version নতুন schema-তেও চলে, আর rollback প্রায় সবসময় "সাধারণ ক্ষেত্র" হয়।

## ১৫. Health ও monitoring

- `GET /api/health`: লগইন লাগে না।
  - **200:** app চালু, database-এ পৌঁছানো যায় (২ সেকেন্ডের timeout), কোনো ব্যর্থ migration নেই। Deploy-এর সময় migration চলতে থাকলে `"migrations":"running"` দেখায়, তবু 200 থাকে।
  - **503:** database-এ পৌঁছানো যায় না, অথবা একটা migration ব্যর্থ হয়েছে।
  - কোনো error-এর বিবরণ বা ডেটা প্রকাশ করে না।
- Docker নিজে প্রতি ৩০ সেকেন্ডে এটা পরীক্ষা করে (`docker compose ps` → healthy বা unhealthy)।
- **বাইরের uptime monitor** (যেমন UptimeRobot বা Healthchecks.io) দিয়ে `https://ledger.example.org/api/health` প্রতি ১–৫ মিনিটে দেখুন, ব্যর্থ হলে email পাবেন।
- Staging-এ পরীক্ষিত আচরণ:
  - Database বন্ধ করলে ১৫ ms-এ 503, Caddy-র মধ্য দিয়েও 503।
  - Docker ৮১ সেকেন্ডে app-কে `unhealthy` চিহ্নিত করেছে।
  - Database ফিরলে নিজে থেকে 200 আর `healthy`।

## ১৬. প্রতিদিনের কাজ

```bash
cd /opt/office-ledger
C="sudo docker compose --env-file .env.docker"
$C ps                                   # অবস্থা
$C logs --tail 100 app                  # app log (প্রতি container-এ 10 MB × 5 ফাইলে সীমিত)
$C restart app                          # শুধু app restart (database-এ হাত না দিয়ে)
$C exec app node scripts/check-integrity.mjs                     # read-only integrity check (runs as ledger_app)
$C exec db psql -U ledger -d office_ledger                         # হাতে SQL: সবসময় owner দিয়ে (ledger_app-এর DDL অধিকার নেই)
$C exec -it app node scripts/reset-password.mjs <username>       # কেউ পাসওয়ার্ড ভুলে গেলে
df -h / /var/backups/office-ledger      # disk — 80 %-এর বেশি হলে নিচের পরিষ্কার করুন
sudo docker builder prune -f            # পুরোনো build cache (প্রতিটি deploy-এ জমে; নিরাপদ)
sudo docker images office-ledger        # শেষ ৩টি version রেখে পুরোনো image মুছুন: sudo docker rmi office-ledger:<old> office-ledger-migrate:<old>
```

> **ডিস্ক ভরে গেলে:** PDF তৈরি ("Printing failed"), backup আর download ব্যর্থ হয়। PostgreSQL-ও লিখতে পারে না।
> - বাইরের monitor-এ ডিস্ক ৮০%-এ সতর্কতা রাখুন।
> - প্রতিটি deploy-এ Docker-এর build cache বাড়ে। Staging পরীক্ষায় কয়েকটি build-এই ২২ GB জমেছিল, আর ডিস্ক ভরে গিয়েছিল।

> **সরাসরি `docker compose up -d` চালাবেন না।** Deploy সবসময় `scripts/ops/deploy.sh` দিয়ে করবেন। এটাই নিশ্চিত করে যে migration-এর আগে backup হয় আর ব্যর্থ হলে চলমান app অক্ষত থাকে।

## ১৭. কী বাস্তবে পরীক্ষিত (sandbox staging, ধাপ ৮)

**পরিবেশ:** একটা আলাদা staging deployment।
- `git clone`, নিজস্ব compose project ও volume।
- ৫,০০০ জনশক্তি, ১২ মাস, ১১টি লক করা মাস।
- Caddy 2.10.2 (local CA দিয়ে HTTPS)।
- Dev, regression ও perf database স্পর্শ করা হয়নি।

| বিষয় | ফল |
|---|---|
| `check-env.sh`: template, dev মান, সঠিক production ফাইল, signup মোড | ✅ যথাক্রমে ৩, ৫, ০ ও ০টি error; শেষেরটায় শুধু সতর্কবার্তা |
| Compose: `APP_ORIGIN` ছাড়া চালু হয় না | ✅ |
| প্রথম deploy (backup → migrate → app → health-এ version) | ✅ ১৭ সেকেন্ড |
| Backup ব্যর্থ হলে migration হয় না, চলমান app অক্ষত | ✅ health ৮/৮ বার 200 (প্রথম চেষ্টায় পাওয়া দুটো ত্রুটি ঠিক করার পরে) |
| নতুন version deploy | ✅ ১৫ সেকেন্ড, বদলের সময় ~১ সেকেন্ডের বিরতি |
| Rollback (সাধারণ ক্ষেত্র) | ✅ ১৩ সেকেন্ড |
| Rollback (migration-সহ), প্রত্যাখ্যান, তারপর `restore.sh --to-version` | ✅ নতুন table ও পরের ডেটা চলে গেছে; পুরোনো database অক্ষত; fingerprint ও সংখ্যা এক |
| Scheduled backup (cron-এর মতো ন্যূনতম environment-এ) | ✅ ~৫ সেকেন্ড, ২৮.৮ MB, permission 600/700, sha256 |
| Retention (দৈনিক ৩টি রাখা, ৫ বার চালানো) | ✅ সর্বশেষ ৩টি রইল |
| `restore-verify.sh` | ✅ restore ৬ সেকেন্ড, ১৩/১৩ check, ১১/১১ fingerprint এক |
| Restore-এর পরে সদস্য, ইউনিট বদলের ও পদোন্নতির ইতিহাস, উপস্থিতি (চার স্ট্যাটাস), নোট, audit, লগইন, রিপোর্ট | ✅ |
| `/api/health`: database বন্ধ ও চালু অবস্থায় | ✅ 503 থেকে 200 |
| Caddy: HTTPS (HTTP/2), HSTS, http থেকে https redirect, `Server` header লুকানো | ✅ |
| Caddy: body-র সীমা | ✅ header-সহ 7 MB আটকায় app (400); chunked 7 MB আটকায় Caddy (413) |
| HTTPS ও Caddy-র মধ্য দিয়ে E2E (foundation, ledger, reports) | ✅ ৮৪টি check, secure cookie |
| Signup বন্ধ করে app-এর env প্রয়োগ | ✅ 201 থেকে 403, database অক্ষত |
| Deploy-এ migration ব্যর্থ হলে | ✅ app বদলায়নি; ব্যবহারকারী ২২/২২ বার 200 পেয়েছেন; health 503 (`failed`); আংশিক schema বদল নেই; `migrate resolve --rolled-back`-এর পরে health 200 |
| Migration চলার সময় health | ✅ "running", 200 (আগে ভুলবশত 503 দিত, সংশোধিত, unit test আছে) |
| `deploy.sh` root হিসেবে, কোড অন্য user-এর (git "dubious ownership") | ✅ সংশোধনের পরে কাজ করে |
| `restore-verify.sh` ও backup container ডিস্কে কিছু ফেলে যায় কি না | ✅ সংশোধনের পরে কিছুই থাকে না। আগে প্রতিবার যাচাইয়ে database-এর পুরো কপি (৩২৫ MB) নামহীন Docker volume হিসেবে থেকে যেত |
| **Off-site:** cron-এর কমান্ডে backup, তারপর encrypt, upload, পুরোটা নামিয়ে যাচাই (SFTP target) | ✅ ~৬ সেকেন্ড; সফল হলে ping |
| Off-site-এ কোনো পাঠযোগ্য ডেটা নেই | ✅ age header আছে; `PGDMP` ০; `pg_restore` পড়তে পারে না; entropy ৭.৯৯৯৯/৮; server বা off-site-এ private key নেই |
| আবার চালালে কিছু নতুন পাঠায় না; status: সব পাঠানো = PASS, বাকি থাকলে FAIL | ✅ |
| Restore drill (off-site থেকে নামানো, decrypt, মূলের সঙ্গে hash মেলানো, restore) | ✅ ১১/১১ fingerprint এক; অস্থায়ী ফাইল মুছে যায় |
| ভুল key / একটা বাইট বদলানো / বাইট বদলে checksum-ও নতুন বানানো | ✅ তিনটিই ধরা পড়েছে (শেষটা age-এর authentication ধরেছে) |
| Storage বন্ধ থাকলে | ✅ exit 1, ping `/fail`, "পাঠানো হয়েছে" তালিকা অপরিবর্তিত; storage ফিরলে বাকি ফাইল পাঠায় |
| ভুল করে private key বা placeholder বসালে | ✅ `check-env` আটকায় |
| **VPS হারানো:** খালি নতুন server-এ শুধু off-site আর key থেকে restore | ✅ ২৭ সেকেন্ড; fingerprint আর সংখ্যা মূলের সঙ্গে এক; app চলে `ledger_app` হিসেবে |
| `verify-production.sh` | ✅ app, database, HTTPS ও off-site অংশ PASS; sandbox-এ যা নেই (ufw, SSH, cron) সেগুলো ঠিকভাবে FAIL বা WARN দেখায় |

**পরীক্ষিত নয়:**
- আসল Ubuntu VPS-এ apt দিয়ে Docker ও Caddy install, systemd, ufw।
- Let's Encrypt (সত্যিকারের domain লাগে)।
- Off-site-এ আসল cloud provider (B2, S3, Wasabi)। পরীক্ষা হয়েছে একটা SFTP target দিয়ে। Upload, যাচাই আর download rclone-এর একই কোডপথে চলে, কিন্তু provider-এর config, অধিকার (মোছার অধিকারহীন key) আর lifecycle নিয়ম প্রথমবার আসল storage-এ `offsite` চালিয়ে আর drill করে যাচাই করুন।
- Sandbox-এ image build-এর জন্য proxy-shim লেগেছিল, তাই `deploy.sh --skip-build` ব্যবহার হয়েছে। VPS-এ সাধারণ `deploy.sh` নিজেই build করবে। Dockerfile একই, ধাপ ৫-এ পরীক্ষিত।
