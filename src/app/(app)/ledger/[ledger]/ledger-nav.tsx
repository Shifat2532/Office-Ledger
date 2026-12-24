"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { CalendarCheck, ChevronRight, FileSpreadsheet, FileStack, FileText, History, ListChecks, MoreVertical, Users } from "lucide-react";
import { cn } from "@/lib/cn";
import { LEDGER_LABEL, LEDGER_SLUG, LEDGER_TITLE, type LedgerKey } from "@/lib/org-levels";

/**
 * The ledger's top bar: its name (back to taking attendance) on the left and a ⋮ menu
 * on the right with everything else (lists, programmes, earlier attendance, reports).
 */
export function LedgerNav({ ledger }: { ledger: LedgerKey }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const base = `/ledger/${LEDGER_SLUG[ledger]}`;
  const label = LEDGER_LABEL[ledger];
  const title = LEDGER_TITLE[ledger];
  const items = [
    { href: base, label: "উপস্থিতি নিন", icon: CalendarCheck },
    { href: `${base}/sessions`, label: "আগের উপস্থিতি", icon: History },
    { href: `${base}/members`, label: `${label} তালিকা (যোগ / সম্পাদনা)`, icon: Users },
    { href: `${base}/programmes`, label: "প্রোগ্রাম তালিকা", icon: ListChecks },
    { href: `${base}/monthly`, label: "মাসিক রিপোর্ট", icon: FileText },
    { href: `${base}/multi-month`, label: "একাধিক মাসের রিপোর্ট", icon: FileStack },
    { href: `${base}/import`, label: "Excel Import", icon: FileSpreadsheet },
  ];
  const isOn = (href: string) => (href === base ? pathname === base : pathname.startsWith(href));
  const current = items.find((it) => it.href !== base && isOn(it.href));

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  return (
    <div className="flex items-center justify-between gap-2">
      <p className="flex min-w-0 items-center gap-1 text-sm text-slate-500">
        <Link href={base} className="shrink-0 font-medium text-brand-800 hover:underline">
          {title} লেজার
        </Link>
        {current && (
          <>
            <ChevronRight className="size-4 shrink-0" aria-hidden />
            <span className="truncate">{current.label}</span>
          </>
        )}
      </p>
      <div className="relative" ref={box}>
        <button
          type="button"
          className="flex size-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 shadow-sm hover:bg-slate-50"
          aria-label={`${title} লেজার: আরও অপশন`}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          data-testid="ledger-menu"
        >
          <MoreVertical className="size-5" />
        </button>
        {open && (
          <nav
            role="menu"
            aria-label={`${title} লেজার মেনু`}
            className="absolute right-0 z-40 mt-1 w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg"
          >
            {items.map((it) => (
              <Link
                key={it.href}
                href={it.href}
                role="menuitem"
                onClick={() => setOpen(false)}
                className={cn("flex items-center gap-3 px-4 py-2.5 text-sm", isOn(it.href) ? "bg-brand-50 font-medium text-brand-800" : "text-slate-700 hover:bg-slate-50")}
              >
                <it.icon className="size-4 shrink-0" aria-hidden /> {it.label}
              </Link>
            ))}
          </nav>
        )}
      </div>
    </div>
  );
}
