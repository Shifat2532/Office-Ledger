"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowUpDown, ChevronDown, ChevronLeft, ChevronRight, Download, Eye, FileSpreadsheet, Pencil, Plus, Search, Settings2, UserPlus, Users } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { toBnDigits } from "@/lib/bn";
import { formatBnDate } from "@/lib/dates";
import { LEDGER_LABEL, LEVEL_LABEL, levelsFrom, type LedgerKey, type OrgLevelKey } from "@/lib/org-levels";
import { Button, Card, Input, Select, Spinner } from "@/components/ui";
import { ledgerApi, ledgerPath, StatusBadge, UnitSelect, useUnits, type Member } from "@/components/ledger/shared";
import { BulkEditDialog, DeactivateDialog, MemberFormDialog, TransferDialog } from "@/components/ledger/member-dialogs";

type ListResult = { items: Member[]; total: number; page: number; pageSize: number };
type Dialog = { kind: "add" } | { kind: "edit"; member: Member } | { kind: "bulkEdit" } | { kind: "bulkTransfer" } | { kind: "bulkDeactivate" } | null;

export function MembersList({ ledger, scopeLevel }: { ledger: LedgerKey; scopeLevel: OrgLevelKey }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const { units } = useUnits(ledger);

  const f = {
    level: (sp.get("level") ?? "") as OrgLevelKey | "",
    unitId: sp.get("unitId") ?? "",
    direct: sp.get("direct") === "1",
    status: sp.get("status") ?? "ACTIVE",
    q: sp.get("q") ?? "",
    sort: sp.get("sort") ?? "unit",
    page: Number(sp.get("page") ?? 1),
    pageSize: Number(sp.get("pageSize") ?? 25),
  };
  const [search, setSearch] = useState(f.q);
  const [data, setData] = useState<ListResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<Dialog>(null);
  const [menu, setMenu] = useState(false);
  const label = LEDGER_LABEL[ledger];

  const setParams = useCallback(
    (patch: Record<string, string | number | boolean | null>) => {
      // Read the live URL (not the render-time snapshot) so that debounced
      // updates never resurrect filters changed in the meantime.
      const next = new URLSearchParams(window.location.search);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === "" || v === false) next.delete(k);
        else next.set(k, v === true ? "1" : String(v));
      }
      if (!("page" in patch)) next.delete("page");
      router.replace(`${pathname}?${next.toString()}`, { scroll: false });
    },
    [router, pathname],
  );

  const queryString = useMemo(() => {
    const q = new URLSearchParams();
    if (f.unitId) q.set("unitId", f.unitId);
    else if (f.level) q.set("level", f.level);
    if (f.unitId && f.direct) q.set("direct", "1");
    q.set("status", f.status);
    if (f.q) q.set("q", f.q);
    q.set("sort", f.sort);
    return q.toString();
  }, [f.unitId, f.level, f.direct, f.status, f.q, f.sort]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api<ListResult>(`${ledgerApi(ledger)}/members?${queryString}&page=${f.page}&pageSize=${f.pageSize}`));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "তালিকা লোড করা যায়নি");
    } finally {
      setLoading(false);
    }
  }, [ledger, queryString, f.page, f.pageSize]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => setSelected(new Set()), [queryString]);

  // debounce search → URL
  const first = useRef(true);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(() => setParams({ q: search.trim() || null }), 350);
    searchTimer.current = t;
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);
  // A pending search update must not override a link the user has just followed
  // anywhere on the page (a member, the ledger menu, the sidebar): its router.replace
  // would win over a navigation that has not finished yet and send the user back here.
  useEffect(() => {
    const cancel = (e: MouseEvent) => {
      const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
      // Downloads (/api/…) keep the user on this page, so the search still has to apply.
      if (searchTimer.current && a && !a.hasAttribute("download") && !a.getAttribute("href")!.startsWith("/api/")) clearTimeout(searchTimer.current);
    };
    document.addEventListener("click", cancel, true);
    return () => document.removeEventListener("click", cancel, true);
  }, []);

  const levels = levelsFrom(scopeLevel);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const allOnPage = data?.items.length ? data.items.every((m) => selected.has(m.id)) : false;
  const selectedIds = [...selected];
  const done = () => {
    setDialog(null);
    setSelected(new Set());
    void load();
  };

  const toggleAll = () =>
    setSelected((s) => {
      const n = new Set(s);
      if (allOnPage) data!.items.forEach((m) => n.delete(m.id));
      else data!.items.forEach((m) => n.add(m.id));
      return n;
    });
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{label} তালিকা</h1>
          <p className="text-sm text-slate-500">{data ? `মোট ${toBnDigits(data.total)} জন` : "লোড হচ্ছে…"}</p>
        </div>
        <div className="relative flex gap-2">
          <Button onClick={() => setDialog({ kind: "add" })} disabled={!units}>
            <Plus className="size-4" /> নতুন {label}
          </Button>
          <Link
            href={`${ledgerPath(ledger)}/order`}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
            data-testid="arrange-order"
          >
            <ArrowUpDown className="size-4" /> ক্রম সাজান
          </Link>
          <Button variant="outline" onClick={() => setMenu((m) => !m)} aria-expanded={menu} aria-haspopup="menu">
            <Settings2 className="size-4" /> ব্যবস্থাপনা <ChevronDown className="size-4" />
          </Button>
          {menu && (
            <div role="menu" className="absolute top-11 right-0 z-20 w-64 rounded-xl border border-slate-200 bg-white p-1 shadow-lg" onMouseLeave={() => setMenu(false)}>
              <MenuLink href={`${ledgerPath(ledger)}/bulk-add`} icon={<UserPlus className="size-4" />}>একসাথে অনেকজন যুক্ত করুন</MenuLink>
              <MenuLink href={`${ledgerPath(ledger)}/import`} icon={<FileSpreadsheet className="size-4" />}>Excel থেকে Import</MenuLink>
              <MenuLink href={`${ledgerApi(ledger)}/export?${queryString}`} icon={<Download className="size-4" />} download>
                Excel-এ Export (বর্তমান ফিল্টার)
              </MenuLink>
              <MenuLink href={`${ledgerApi(ledger)}/template`} icon={<Download className="size-4" />} download>
                Import Template ডাউনলোড
              </MenuLink>
            </div>
          )}
        </div>
      </div>

      <Card className="grid gap-3 p-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="relative sm:col-span-2 lg:col-span-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" />
          <Input className="pl-9" placeholder="নাম, আইডি বা মোবাইল খুঁজুন" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="খুঁজুন" />
        </div>
        <Select aria-label="সাংগঠনিক স্তর" value={f.level} onChange={(e) => setParams({ level: e.target.value || null, unitId: null, direct: null })}>
          <option value="">সকল {label}</option>
          {levels.map((l) => (
            <option key={l} value={l}>
              {LEVEL_LABEL[l]}ভিত্তিক তালিকা
            </option>
          ))}
        </Select>
        {units ? (
          <UnitSelect
            units={units}
            level={f.level}
            value={f.unitId}
            onChange={(v) => setParams({ unitId: v || null })}
            placeholder={f.level ? `সকল ${LEVEL_LABEL[f.level]}` : "সকল ইউনিট"}
          />
        ) : (
          <Select disabled>
            <option>…</option>
          </Select>
        )}
        <div className="flex gap-2">
          <Select aria-label="অবস্থা" value={f.status} onChange={(e) => setParams({ status: e.target.value === "ACTIVE" ? null : e.target.value })}>
            <option value="ACTIVE">সক্রিয়</option>
            <option value="INACTIVE">নিষ্ক্রিয়</option>
            <option value="PROMOTED">স্তর পরিবর্তিত</option>
            <option value="ALL">সকল অবস্থা</option>
          </Select>
          <Select aria-label="সাজানো" value={f.sort} onChange={(e) => setParams({ sort: e.target.value === "unit" ? null : e.target.value })}>
            <option value="unit">নির্ধারিত ক্রম</option>
            <option value="name">নাম অনুযায়ী</option>
            <option value="code">আইডি অনুযায়ী</option>
            <option value="joiningDate">যোগদান অনুযায়ী</option>
          </Select>
        </div>
        {f.unitId && (
          <label className="flex items-center gap-2 text-sm text-slate-600 sm:col-span-2 lg:col-span-4">
            <input type="checkbox" className="size-4 accent-brand-700" checked={f.direct} onChange={(e) => setParams({ direct: e.target.checked })} />
            শুধু এই ইউনিটে সরাসরি যুক্ত (অধীনস্থ ইউনিট বাদে)
          </label>
        )}
      </Card>

      {selected.size > 0 && (
        <div className="sticky top-14 z-10 flex flex-wrap items-center gap-2 rounded-xl border border-brand-200 bg-brand-50 px-3 py-2 text-sm lg:top-2">
          <span className="font-medium text-brand-900">{toBnDigits(selected.size)} জন নির্বাচিত</span>
          <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "bulkEdit" })}>
            একসাথে সম্পাদনা
          </Button>
          <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "bulkTransfer" })} disabled={!units}>
            ইউনিট পরিবর্তন
          </Button>
          <Button size="sm" variant="outline" className="text-rose-700" onClick={() => setDialog({ kind: "bulkDeactivate" })}>
            নিষ্ক্রিয় করুন
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            নির্বাচন বাতিল
          </Button>
        </div>
      )}

      <Card className="overflow-hidden">
        {!data ? (
          <Spinner />
        ) : data.items.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-14 text-center text-sm text-slate-500">
            <Users className="size-8 text-slate-300" />
            কোনো {label} পাওয়া যায়নি
          </div>
        ) : (
          <>
            {/* desktop table */}
            <div className={cn("hidden overflow-x-auto md:block", loading && "opacity-60")}>
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs text-slate-500">
                  <tr>
                    <th className="w-10 px-3 py-2.5">
                      <input type="checkbox" className="size-4 accent-brand-700" checked={allOnPage} onChange={toggleAll} aria-label="এই পাতার সবাই" />
                    </th>
                    <th className="px-2 py-2.5">ক্রম</th>
                    <th className="px-2 py-2.5">নাম</th>
                    <th className="px-2 py-2.5">সাংগঠনিক ইউনিট</th>
                    <th className="px-2 py-2.5">Department</th>
                    <th className="px-2 py-2.5">Series</th>
                    <th className="px-2 py-2.5">যোগদান</th>
                    <th className="px-2 py-2.5 text-right">কার্যক্রম</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.items.map((m, i) => (
                    <tr key={m.id} className={cn("hover:bg-slate-50/70", selected.has(m.id) && "bg-brand-50/50")}>
                      <td className="px-3 py-2">
                        <input type="checkbox" className="size-4 accent-brand-700" checked={selected.has(m.id)} onChange={() => toggle(m.id)} aria-label={`${m.name} নির্বাচন`} />
                      </td>
                      <td className="px-2 py-2 text-slate-500">{toBnDigits((data.page - 1) * data.pageSize + i + 1)}</td>
                      <td className="px-2 py-2">
                        <Link href={`${ledgerPath(ledger)}/members/${m.id}`} className="font-medium text-slate-900 hover:text-brand-700">
                          {m.name}
                        </Link>
                        <div className="flex items-center gap-2 text-xs text-slate-500">
                          {m.code}
                          {m.status !== "ACTIVE" && <StatusBadge status={m.status} />}
                        </div>
                      </td>
                      <td className="px-2 py-2 text-slate-700">{m.unitPath}</td>
                      <td className="px-2 py-2 text-slate-700">{m.department ?? "—"}</td>
                      <td className="px-2 py-2 text-slate-700">{m.series ?? "—"}</td>
                      <td className="px-2 py-2 whitespace-nowrap text-slate-700">{formatBnDate(m.joiningDate)}</td>
                      <td className="px-2 py-2">
                        <div className="flex justify-end gap-1">
                          <Link href={`${ledgerPath(ledger)}/members/${m.id}`} className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100" aria-label={`${m.name} বিস্তারিত`}>
                            <Eye className="size-4" />
                          </Link>
                          {m.status === "ACTIVE" && (
                            <button className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100" onClick={() => setDialog({ kind: "edit", member: m })} aria-label={`${m.name} সম্পাদনা`}>
                              <Pencil className="size-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {/* mobile cards */}
            <ul className={cn("divide-y divide-slate-100 md:hidden", loading && "opacity-60")}>
              {data.items.map((m, i) => (
                <li key={m.id} className="flex gap-3 px-3 py-3">
                  <input type="checkbox" className="mt-1 size-4 shrink-0 accent-brand-700" checked={selected.has(m.id)} onChange={() => toggle(m.id)} aria-label={`${m.name} নির্বাচন`} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <Link href={`${ledgerPath(ledger)}/members/${m.id}`} className="font-medium">
                        <span className="mr-1 text-slate-400">{toBnDigits((data.page - 1) * data.pageSize + i + 1)}.</span>
                        {m.name}
                      </Link>
                      {m.status === "ACTIVE" ? (
                        <button className="shrink-0 rounded-md p-1 text-slate-500" onClick={() => setDialog({ kind: "edit", member: m })} aria-label={`${m.name} সম্পাদনা`}>
                          <Pencil className="size-4" />
                        </button>
                      ) : (
                        <StatusBadge status={m.status} />
                      )}
                    </div>
                    <p className="text-xs text-slate-500">
                      {m.code} · {m.unitPath}
                    </p>
                    <p className="text-xs text-slate-500">
                      {[m.department, m.series].filter(Boolean).join(" · ") || "—"} · যোগদান {formatBnDate(m.joiningDate)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>

      {data && data.total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <div className="flex items-center gap-2 text-slate-600">
            প্রতি পাতায়
            <Select className="h-9 w-20" value={f.pageSize} onChange={(e) => setParams({ pageSize: e.target.value === "25" ? null : e.target.value })} aria-label="প্রতি পাতায়">
              {[25, 50, 100, 200].map((n) => (
                <option key={n} value={n}>
                  {toBnDigits(n)}
                </option>
              ))}
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled={f.page <= 1} onClick={() => setParams({ page: f.page - 1 })} aria-label="আগের পাতা">
              <ChevronLeft className="size-4" />
            </Button>
            <span className="text-slate-600">
              পাতা {toBnDigits(f.page)} / {toBnDigits(pages)}
            </span>
            <Button size="sm" variant="outline" disabled={f.page >= pages} onClick={() => setParams({ page: f.page + 1 })} aria-label="পরের পাতা">
              <ChevronRight className="size-4" />
            </Button>
          </div>
        </div>
      )}

      {units && dialog?.kind === "add" && (
        <MemberFormDialog ledger={ledger} units={units} defaultUnitId={f.unitId} onClose={() => setDialog(null)} onSaved={done} />
      )}
      {units && dialog?.kind === "edit" && (
        <MemberFormDialog ledger={ledger} units={units} member={dialog.member} onClose={() => setDialog(null)} onSaved={done} />
      )}
      {dialog?.kind === "bulkEdit" && <BulkEditDialog memberIds={selectedIds} onClose={() => setDialog(null)} onDone={done} />}
      {units && dialog?.kind === "bulkTransfer" && (
        <TransferDialog units={units} memberIds={selectedIds} title={`${toBnDigits(selectedIds.length)} জনের ইউনিট পরিবর্তন`} onClose={() => setDialog(null)} onDone={done} />
      )}
      {dialog?.kind === "bulkDeactivate" && (
        <DeactivateDialog memberIds={selectedIds} title={`${toBnDigits(selectedIds.length)} জনকে নিষ্ক্রিয় করুন`} onClose={() => setDialog(null)} onDone={done} />
      )}
    </div>
  );
}

function MenuLink({ href, icon, children, download }: { href: string; icon: React.ReactNode; children: React.ReactNode; download?: boolean }) {
  const cls = "flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-700 hover:bg-slate-100";
  return download ? (
    <a href={href} className={cls} role="menuitem">
      {icon} {children}
    </a>
  ) : (
    <Link href={href} className={cls} role="menuitem">
      {icon} {children}
    </Link>
  );
}
