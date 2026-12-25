# Office Ledger — হস্তান্তর গাইড (পরবর্তী কাজের জন্য)

এই ফাইলটা যেকোনো মানুষ বা AI (ChatGPT, Gemini, Claude Free, Copilot ইত্যাদি)-কে দিলে সে
বুঝতে পারবে অ্যাপটা কী, কোন ফাইলে কী আছে, আর কীভাবে নিরাপদে কোড বদলাতে হয়।

> **AI-কে প্রথমেই বলুন:** "এই repo-তে কাজ করার আগে `HANDOVER.md` পুরোটা পড়ো এবং এর
> নিয়মগুলো মেনে চলো।"

---

## ১. অ্যাপটা কী

বাংলা ভাষার একটি উপস্থিতি-খাতা (attendance ledger) ওয়েবসাইট।

- **৫টি লেজার:** সেক্রেটারিয়েট, দায়িত্বশীল বৈঠক, সদস্য, সাথী, কর্মী।
- প্রতিটি লেজারের নিজস্ব ইউনিট, তালিকা, প্রোগ্রাম, উপস্থিতি আর রিপোর্ট আছে।
- **রিপোর্ট:** পাতায় দেখা যায়, PDF, প্রিন্ট আর Excel হিসেবেও পাওয়া যায়। এক মাস বা একাধিক মাসের রিপোর্ট করা যায়।

| বিষয় | কোথায় |
|---|---|
| চালু ওয়েবসাইট | https://office-ledger-9ol9.onrender.com (Render Free) |
| Database | Neon Free, PostgreSQL 16, branch **`production`** |
| কোড | GitHub `Shifat2532/Office-Ledger` |

## ২. ব্যবহৃত প্রযুক্তি

- **ভাষা:** TypeScript, SQL, HTML/CSS, Bash
- **ফ্রেমওয়ার্ক:** Next.js 15 (React), Tailwind CSS 4
- **Database:** PostgreSQL। কোড থেকে database-এ কাজ হয় Prisma 6 দিয়ে।
- **অন্যান্য লাইব্রেরি:** Zod (তথ্য যাচাই), ExcelJS, Chromium/Playwright (PDF), lucide-react (আইকন), sonner (বার্তা)
- **পরীক্ষা:** Vitest (unit test), Playwright (`e2e/*.e2e.cjs`), ESLint
- **চালানো:** Dockerfile থেকে Render-এ

## ৩. কোন ফাইলে কী আছে

```
src/app/(app)/ledger/[ledger]/      লেজারের পাতাগুলো
  take-attendance.tsx               উপস্থিতি নেওয়ার পাতা (+ কর্মসূচি/পরামর্শ/সিদ্ধান্ত, দোয়া)
  members/                          সাথী/সদস্য তালিকা ও প্রত্যেকের পাতা
  report/ , report-preview/         রিপোর্ট পাতা ও PDF প্রিভিউ
  bulk-add/ , import/               একসাথে অনেকজন যোগ, Excel import (Export করা ফাইলে শপথের তারিখ বদলে Import করলে সংশোধন হয়)
  sessions/ , programmes/           সেশন ও প্রোগ্রাম
src/app/(app)/settings/structure/   ইউনিট পাতা
src/app/(auth)/                     লগইন / সাইনআপ
src/app/api/                        সার্ভারের API (route.ts ফাইলগুলো)
src/components/ui.tsx               বোতাম, ইনপুট, তারিখ-ঘর, Modal ইত্যাদি
src/components/numbered-lines.tsx   নম্বরসহ বক্সের তালিকা (ইউনিট/কর্মসূচি)
src/components/ledger/              লেজারের সাধারণ অংশ (রিপোর্ট টেবিল, ডাউনলোড বোতাম, ফর্ম)
src/lib/                            দুই দিকেই ব্যবহৃত ছোট function (তারিখ, বাংলা সংখ্যা, আনুগত্যের হার)
src/server/services/                মূল business logic (সাথী, উপস্থিতি, রিপোর্ট, ইতিহাস-সুরক্ষা)
src/server/reports/                 PDF/প্রিন্ট (html.ts, pdf.ts), Excel (xlsx.ts), ব্যক্তিগত রিপোর্ট (person.ts)
prisma/schema.prisma                database-এর গঠন
prisma/migrations/                  database পরিবর্তনের SQL (ক্রম অনুযায়ী)
tests/                              Vitest test
e2e/                                ব্রাউজার test
docs/                               বিস্তারিত নথি (ARCHITECTURE, DEPLOYMENT, DB-ROLES, REGRESSION)
```

## ৪. যে নিয়মগুলো বদলানো যাবে না (আপনার অনুমতি ছাড়া)

| নিয়ম | যেখানে আছে |
|---|---|
| কারও মোট প্রোগ্রাম গোনা শুরু হয় তাঁর **শপথের তারিখ** থেকে; আগের প্রোগ্রাম "—" | `src/server/services/attendance.ts` |
| **আনুগত্যের হার** = (উপস্থিত + ছুটি) ÷ (উপস্থিত + ছুটি + ছুটি ছাড়া অনুপস্থিত)। যে প্রোগ্রামে উপস্থিতি নেওয়া হয়নি, সেটা হিসাবে ধরা হয় না | `src/lib/obedience.ts` |
| কেউ বাকি থাকলে উপস্থিতি **সংরক্ষণ হয় না** | `take-attendance.tsx` |
| উপস্থিতির ইতিহাস (`attendance_events`) আর `audit_logs`-এ শুধু **যোগ** করা যায়, মোছা বা বদলানো যায় না | migration-এর trigger আর `scripts/ops/db-roles.sql` |
| রেকর্ড হওয়া উপস্থিতির সাথে সাংঘর্ষিক পরিবর্তন আটকে যায় (যেমন শপথের তারিখ পিছানো) | `history-guard.ts`, `members.ts` |
| অ্যাপ database-এ ঢোকে কম-ক্ষমতার `ledger_app` ব্যবহারকারী দিয়ে | `docs/DB-ROLES.md` |
| একাধিক মাসের PDF-এ শুধু মোট হিসাব আর আনুগত্যের হার থাকে | `src/server/reports/html.ts` |

## ৫. কোড বদলানোর নিরাপদ পদ্ধতি (GitHub Codespaces, ফ্রি)

1. GitHub-এ repo খুলুন → **Code → Codespaces → Create codespace**।
2. প্রথমবার Terminal-এ চালান:
   ```bash
   npm ci
   ```
3. ফাইল বদলান। নিজে বদলাতে পারেন, অথবা ফাইলটা AI-কে দিয়ে বদলে নিতে পারেন।
4. **পরীক্ষা করুন।** তিনটা command-ই ভুল ছাড়া শেষ হতে হবে:
   ```bash
   npm run lint
   npx tsc --noEmit
   npm run build
   ```
5. GitHub-এ পাঠান:
   ```bash
   git add -A
   git commit -m "কী বদলালেন সংক্ষেপে"
   git push
   ```
6. Render → office-ledger → **Manual Deploy → Deploy latest commit**।
7. অ্যাপ খুলে বদলটা দেখে নিন।
8. কাজ শেষে Codespace **Stop** করুন, নইলে ফ্রি ঘণ্টা খরচ হতে থাকবে।

**সমস্যা হলে আগের অবস্থায় ফেরা:** Render → **Deploys** তালিকা থেকে আগের সফল deploy বেছে
**Rollback** (বা সেই commit deploy) করুন। Database-এর তথ্যে এতে কোনো প্রভাব পড়ে না।

## ৬. Database — খুব সাবধান

**এই command-গুলো Neon-এ কখনো চালাবেন না।** কোনো AI বললেও না, কারণ এগুলো সব তথ্য মুছে দিতে পারে:
- `prisma migrate reset`
- `prisma migrate dev`
- `prisma db push`
- `DROP` / `TRUNCATE` / `DELETE` ধরনের SQL

**Database-এর গঠন বদলানো লাগলে** (নতুন column বা table):
1. AI-কে বলুন `prisma/schema.prisma` বদলাতে। সাথে `prisma/migrations/<তারিখ>_<নাম>/migration.sql`-এ একটা **নতুন** migration লিখতে। পুরোনো migration ফাইল কখনো বদলানো যাবে না।
2. Neon-এ `production` থেকে একটা **backup branch** বানান। তাতে মেয়াদ দেবেন না।
3. Codespace-এ, owner-এর **direct** (pooling বন্ধ) connection string দিয়ে নতুন migration চালান:
   ```bash
   read -rs NEON_URL && export NEON_URL
   DATABASE_URL="$NEON_URL" npx prisma migrate deploy
   unset NEON_URL
   ```
4. তারপর কোড deploy করুন। ক্রম হলো **আগে migration, পরে deploy**।
5. নতুন table যোগ হলে `ledger_app`-এর অনুমতি আবার বসাতে হবে: `scripts/ops/db-roles.sql`। বিস্তারিত `docs/DB-ROLES.md`-এ।

**Backup:** মাঝে মাঝে Neon-এ `production` থেকে একটা branch (মেয়াদ ছাড়া) বানিয়ে রাখুন। অথবা `pg_dump` দিয়ে ফাইল নামিয়ে রাখুন।

## ৭. গোপন তথ্য (Secret)

- Password, connection string বা `DATABASE_URL` **কখনো** কোডে, GitHub-এ বা AI-এর chat-এ দেবেন না।
- এগুলো শুধু Render → **Environment**-এ থাকে।
- Render-এর env: `DATABASE_URL`, `APP_ORIGIN`, `COOKIE_SECURE=true`, `ALLOW_SIGNUP=false`, `PDF_MAX_PAGES=5`,
  `PDF_CONCURRENCY=1`, `SESSION_TTL_DAYS=7`, `PORT=10000`, `CLIENT_IP_HEADER=true-client-ip`।
- নতুন অ্যাকাউন্ট খোলার দরকার হলে কিছুক্ষণের জন্য `ALLOW_SIGNUP=true` করে আবার `false` করুন।

## ৮. কোড লেখার রীতি

- পুরো UI বাংলায়। সংখ্যা দেখাতে `toBnDigits`, তারিখ দেখাতে `formatBnDate` ব্যবহার হয়। তারিখের ক্রম দিন/মাস/বছর।
- তারিখ ভেতরে সবসময় `"YYYY-MM-DD"` লেখা হিসেবে রাখা হয় (`src/lib/dates.ts`)।
- রং/নকশা: Tailwind class। সাধারণ বোতাম আর ইনপুট `src/components/ui.tsx` থেকে নিন।
- সার্ভারের সব তথ্য-যাচাই Zod দিয়ে, `src/lib/validation.ts`-এ।
- বড় ফাইল পুরো নতুন করে না লিখে **শুধু দরকারি অংশ** বদলান।

## ৯. AI-কে কাজ দেওয়ার নমুনা

```
আমি Office Ledger নামের একটি Next.js + Prisma অ্যাপে কাজ করছি। নিয়মগুলো HANDOVER.md-এ আছে
(নিচে দিলাম)। এই ফাইলে [ফাইলের নাম] এই পরিবর্তন চাই: [কী চান]।
শর্ত: শুধু দরকারি অংশ বদলাবে, business নিয়ম বদলাবে না, database-এ কোনো destructive
command দেবে না, কোনো password চাইবে না। পরিবর্তিত পুরো ফাইল দাও এবং কী বদলালে তা বলো।

[HANDOVER.md-এর লেখা]
[যে ফাইল বদলাতে হবে তার পুরো লেখা]
```

AI-এর দেওয়া কোড বসানোর পর অবশ্যই ধাপ ৫-এর পরীক্ষা চালাবেন।
