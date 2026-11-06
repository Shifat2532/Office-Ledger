"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { BookOpenCheck, BookUser, KeyRound, LayoutDashboard, LogOut, Menu, Network, X } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { LEDGER_LABEL, LEDGER_SLUG, ledgersForLevel, LEVEL_LABEL, type OrgLevelKey } from "@/lib/org-levels";

function navFor(level: OrgLevelKey) {
  return [
    { href: "/dashboard", label: "ড্যাশবোর্ড", icon: LayoutDashboard },
    ...ledgersForLevel(level).map((l) => ({ href: `/ledger/${LEDGER_SLUG[l]}`, label: `${LEDGER_LABEL[l]} লেজার`, icon: BookUser })),
    { href: "/settings/structure", label: "সাংগঠনিক কাঠামো", icon: Network },
    { href: "/settings/account", label: "অ্যাকাউন্ট সেটিংস", icon: KeyRound },
  ];
}

export function AppShell({ accountName, username, level, children }: { accountName: string; username: string; level: OrgLevelKey; children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);

  async function logout() {
    await api("/api/auth/logout", { body: {} }).catch(() => {});
    router.replace("/login");
    router.refresh();
  }

  const nav = (
    <nav className="space-y-1">
      {navFor(level).map(({ href, label, icon: Icon }) => {
        const active = pathname === href || pathname.startsWith(href + "/");
        return (
          <Link
            key={href}
            href={href}
            onClick={() => setOpen(false)}
            className={cn(
              "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium",
              active ? "bg-brand-50 text-brand-800" : "text-slate-600 hover:bg-slate-100",
            )}
          >
            <Icon className="size-4" aria-hidden /> {label}
          </Link>
        );
      })}
    </nav>
  );

  return (
    <div className="min-h-dvh lg:flex">
      <aside className="hidden w-64 shrink-0 border-r border-slate-200 bg-white lg:flex lg:flex-col">
        <Brand accountName={accountName} level={level} />
        <div className="flex-1 px-3 py-4">{nav}</div>
        <UserBox username={username} onLogout={logout} />
      </aside>

      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3 lg:hidden">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{accountName}</p>
          <p className="text-xs text-slate-500">{LEVEL_LABEL[level]}</p>
        </div>
        <button className="rounded-md p-2 hover:bg-slate-100" onClick={() => setOpen(true)} aria-label="মেনু খুলুন">
          <Menu className="size-5" />
        </button>
      </header>

      {open && (
        <div className="fixed inset-0 z-40 bg-slate-900/40 lg:hidden" onClick={() => setOpen(false)}>
          <aside className="flex h-full w-72 flex-col bg-white" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between">
              <Brand accountName={accountName} level={level} />
              <button className="m-3 rounded-md p-2 hover:bg-slate-100" onClick={() => setOpen(false)} aria-label="মেনু বন্ধ করুন">
                <X className="size-5" />
              </button>
            </div>
            <div className="flex-1 px-3 py-4">{nav}</div>
            <UserBox username={username} onLogout={logout} />
          </aside>
        </div>
      )}

      <main className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8">{children}</main>
    </div>
  );
}

function Brand({ accountName, level }: { accountName: string; level: OrgLevelKey }) {
  return (
    <div className="flex items-center gap-3 border-b border-slate-100 px-4 py-4">
      <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-700 text-white">
        <BookOpenCheck className="size-5" aria-hidden />
      </div>
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold text-slate-900">{accountName}</p>
        <p className="text-xs text-slate-500">অফিস লেজার · {LEVEL_LABEL[level]}</p>
      </div>
    </div>
  );
}

function UserBox({ username, onLogout }: { username: string; onLogout: () => void }) {
  return (
    <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3">
      <span className="truncate text-sm text-slate-600">{username}</span>
      <button onClick={onLogout} className="flex items-center gap-1 rounded-md px-2 py-1 text-sm text-slate-600 hover:bg-slate-100">
        <LogOut className="size-4" aria-hidden /> লগআউট
      </button>
    </div>
  );
}
