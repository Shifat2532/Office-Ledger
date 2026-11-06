"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CalendarCheck, FileSpreadsheet, FileStack, FileText, ListChecks, Network, Users } from "lucide-react";
import { cn } from "@/lib/cn";
import { LEDGER_LABEL, LEDGER_SLUG, type LedgerKey } from "@/lib/org-levels";

export function LedgerNav({ ledger }: { ledger: LedgerKey }) {
  const pathname = usePathname();
  const base = `/ledger/${LEDGER_SLUG[ledger]}`;
  const label = LEDGER_LABEL[ledger];
  const items = [
    { href: `${base}/members`, label: `${label} তালিকা`, icon: Users },
    { href: `${base}/by-unit`, label: "সাংগঠনিক স্তরভিত্তিক তালিকা", icon: Network },
    { href: `${base}/import`, label: "Excel Import", icon: FileSpreadsheet },
    { href: `${base}/programmes`, label: "প্রোগ্রাম তালিকা", icon: ListChecks },
    { href: `${base}/sessions`, label: "উপস্থিতি গ্রহণ", icon: CalendarCheck },
    { href: `${base}/monthly`, label: "মাসিক উপস্থিতি", icon: FileText },
    { label: "একাধিক মাসের রিপোর্ট", icon: FileStack, soon: "Phase 5" },
  ];
  return (
    <aside className="lg:w-60 lg:shrink-0">
      <p className="mb-2 hidden px-3 text-xs font-semibold tracking-wide text-slate-500 lg:block">{label} লেজার</p>
      <nav className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-1 lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0" aria-label={`${label} লেজার মেনু`}>
        {items.map((it) =>
          "href" in it && it.href ? (
            <Link
              key={it.label}
              href={it.href}
              className={cn(
                "flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm whitespace-nowrap",
                pathname.startsWith(it.href) ? "bg-brand-700 text-white" : "bg-white text-slate-700 hover:bg-slate-100 lg:bg-transparent",
              )}
            >
              <it.icon className="size-4" aria-hidden /> {it.label}
            </Link>
          ) : (
            <span
              key={it.label}
              className="flex shrink-0 cursor-not-allowed items-center gap-2 rounded-lg px-3 py-2 text-sm whitespace-nowrap text-slate-400"
              title={`${it.soon}-এ চালু হবে`}
            >
              <it.icon className="size-4" aria-hidden /> {it.label}
              <span className="rounded bg-slate-100 px-1.5 text-[10px] text-slate-500">{it.soon}</span>
            </span>
          ),
        )}
      </nav>
    </aside>
  );
}
