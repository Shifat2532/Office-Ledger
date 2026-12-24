import type { Metadata } from "next";
import Link from "next/link";
import { BookUser, ChevronRight, Users } from "lucide-react";
import { requirePageAuth } from "@/server/auth/page-auth";
import { getDashboard } from "@/server/services/dashboard";
import { toBnDigits } from "@/lib/bn";
import { LEDGER_LABEL, LEDGER_SLUG, LEDGER_TITLE } from "@/lib/org-levels";

export const metadata: Metadata = { title: "ড্যাশবোর্ড" };

/** Dashboard: the total workforce with each ledger's count, and one button per ledger. */
export default async function DashboardPage() {
  const auth = await requirePageAuth();
  const { ledgers, workforce, total } = await getDashboard(auth);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <h1 className="text-2xl font-semibold text-slate-900">{auth.accountName}</h1>

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm" data-testid="workforce">
        <div className="flex items-center gap-2 text-slate-500">
          <span className="rounded-lg bg-brand-50 p-1.5 text-brand-700">
            <Users className="size-5" />
          </span>
          <span className="text-sm">মোট জনশক্তি</span>
        </div>
        <p className="mt-2 text-3xl font-semibold text-slate-900" data-testid="workforce-total">
          {toBnDigits(total)} জন
        </p>
        <p className="text-xs text-slate-500">সদস্য, সাথী ও কর্মী মিলিয়ে</p>
        <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
          {ledgers.map((l) => (
            <div key={l} className="rounded-lg bg-slate-50 px-3 py-2" data-testid={`workforce-${l}`}>
              <dt className="text-xs text-slate-500">{LEDGER_LABEL[l]} সংখ্যা</dt>
              <dd className="text-lg font-semibold text-slate-900">{toBnDigits(workforce[l] ?? 0)}</dd>
            </div>
          ))}
        </dl>
      </section>

      <nav aria-label="লেজার" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {ledgers.map((l) => (
          <Link
            key={l}
            href={`/ledger/${LEDGER_SLUG[l]}`}
            data-testid="ledger-button"
            className="flex min-h-14 items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 font-semibold text-slate-900 shadow-sm transition hover:border-brand-600 hover:bg-brand-50"
          >
            <BookUser className="size-5 text-brand-700" />
            <span className="flex-1">{LEDGER_TITLE[l]} লেজার</span>
            <ChevronRight className="size-4 text-slate-400" />
          </Link>
        ))}
      </nav>
    </div>
  );
}
