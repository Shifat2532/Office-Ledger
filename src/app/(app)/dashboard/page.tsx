import type { Metadata } from "next";
import Link from "next/link";
import { CalendarDays, Clock, Network, Users } from "lucide-react";
import { requirePageAuth } from "@/server/auth/page-auth";
import { getDashboard, type MonthAttendance } from "@/server/services/dashboard";
import { bnMonthYear, toBnDigits } from "@/lib/bn";
import { LEDGER_LABEL, LEDGER_SLUG, LEVEL_LABEL, ledgersForLevel, levelsFrom } from "@/lib/org-levels";

export const metadata: Metadata = { title: "ড্যাশবোর্ড" };

const fmt = new Intl.DateTimeFormat("bn-BD", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Dhaka" });

export default async function DashboardPage() {
  const auth = await requirePageAuth();
  const data = await getDashboard(auth);
  const ledgers = ledgersForLevel(auth.scopeLevel);
  const totalWorkforce = ledgers.reduce((s, l) => s + (data.workforce[l] ?? 0), 0);
  const subLevels = levelsFrom(auth.scopeLevel).slice(1);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div>
        <p className="text-sm text-slate-500">{LEVEL_LABEL[auth.scopeLevel]}</p>
        <h1 className="text-2xl font-semibold text-slate-900">{auth.accountName}</h1>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Stat icon={<CalendarDays className="size-5" />} label="চলতি মাস" value={bnMonthYear(new Date())} />
        <Stat icon={<Users className="size-5" />} label="মোট জনশক্তি" value={`${toBnDigits(totalWorkforce)} জন`} />
        <Stat
          icon={<Network className="size-5" />}
          label="অধীনস্থ ইউনিট"
          value={subLevels.length ? subLevels.map((l) => `${LEVEL_LABEL[l]} ${toBnDigits(data.units[l] ?? 0)}`).join(" · ") : "নেই"}
        />
      </div>

      <section>
        <h2 className="mb-3 text-base font-semibold text-slate-800">লেজার মডিউল ও উপস্থিতির সারসংক্ষেপ ({bnMonthYear(new Date())})</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {ledgers.map((l) => (
            <Link
              key={l}
              href={`/ledger/${LEDGER_SLUG[l]}/members`}
              className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-brand-600 hover:shadow"
            >
              <p className="text-lg font-semibold text-slate-900">{LEDGER_LABEL[l]} লেজার</p>
              <p className="mt-1 text-sm text-slate-500">{toBnDigits(data.workforce[l] ?? 0)} জন সক্রিয়</p>
              <AttendanceSummary a={data.attendance[l]} />
            </Link>
          ))}
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-3">
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-2">
          <h2 className="mb-3 flex items-center gap-2 text-base font-semibold text-slate-800">
            <Clock className="size-4" /> সাম্প্রতিক কার্যক্রম
          </h2>
          {data.activity.length === 0 ? (
            <p className="text-sm text-slate-500">কোনো কার্যক্রম নেই</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.activity.map((a) => (
                <li key={a.id} className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                  <span className="text-sm">
                    <span className="font-medium text-slate-800">{a.label}</span>
                    {a.detail && <span className="text-slate-500"> — {a.detail}</span>}
                  </span>
                  <time className="text-xs text-slate-400" dateTime={a.at}>
                    {fmt.format(new Date(a.at))}
                  </time>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="mb-3 text-base font-semibold text-slate-800">দ্রুত কাজ</h2>
          <div className="space-y-2">
            <Link href="/settings/structure" className="block rounded-lg border border-slate-200 px-3 py-2 text-sm hover:border-brand-600 hover:bg-brand-50">
              সাংগঠনিক কাঠামো পরিচালনা
            </Link>
            {ledgers.map((l) => (
              <Link key={l} href={`/ledger/${LEDGER_SLUG[l]}/bulk-add`} className="block rounded-lg border border-slate-200 px-3 py-2 text-sm hover:border-brand-600 hover:bg-brand-50">
                নতুন {LEDGER_LABEL[l]} যুক্ত করুন
              </Link>
            ))}
            <Link href={`/ledger/${LEDGER_SLUG[ledgers[0]!]}/import`} className="block rounded-lg border border-slate-200 px-3 py-2 text-sm hover:border-brand-600 hover:bg-brand-50">
              Excel থেকে Import
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}

function AttendanceSummary({ a }: { a?: MonthAttendance }) {
  if (!a || a.sessions === 0) return <p className="mt-4 text-xs text-slate-500" data-testid="month-attendance">এ মাসে এখনো কোনো প্রোগ্রাম হয়নি</p>;
  const items: [string, number, string][] = [
    ["উপস্থিত (লেটসহ)", a.present, "text-emerald-700"],
    ["লেট", a.late, "text-amber-700"],
    ["ছুটি", a.leave, "text-sky-700"],
    ["অনুপস্থিত", a.absent, "text-rose-700"],
  ];
  return (
    <div className="mt-4 border-t border-slate-100 pt-3" data-testid="month-attendance">
      <p className="text-xs text-slate-500">এ মাসে প্রোগ্রাম {toBnDigits(a.sessions)}টি</p>
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
        {items.map(([label, n, tone]) => (
          <div key={label} className="flex justify-between gap-2" data-label={label}>
            <dt className="text-slate-500">{label}</dt>
            <dd className={`font-semibold ${tone}`}>{toBnDigits(n)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Stat({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-center gap-2 text-slate-500">
        <span className="rounded-lg bg-brand-50 p-1.5 text-brand-700">{icon}</span>
        <span className="text-sm">{label}</span>
      </div>
      <p className="mt-3 text-xl font-semibold text-slate-900">{value}</p>
    </div>
  );
}
