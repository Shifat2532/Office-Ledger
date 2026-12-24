"use client";

import Link from "next/link";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, History, Loader2, Lock, RefreshCw, Search, X } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { BN_MONTHS, toBnDigits } from "@/lib/bn";
import { formatBnDate } from "@/lib/dates";
import { normalizeName } from "@/lib/normalize";
import { LEDGER_LABEL, LEVEL_LABEL, type LedgerKey, type OrgLevelKey } from "@/lib/org-levels";
import { Alert, Button, Card, Input, Modal, Select, Spinner } from "@/components/ui";
import { ledgerPath } from "@/components/ledger/shared";
import {
  groupLabelHeader,
  groupUnit,
  STATUS_FULL,
  STATUS_ORDER,
  STATUS_STYLE,
  STATUS_TEXT,
  SummaryCards,
  type Counts,
  type Status,
  type UnitInfo,
} from "@/components/ledger/attendance-ui";

type Row = { memberId: string; code: string; name: string; unitId: string; status: Status | null; version: string | null };
type Sheet = {
  session: {
    id: string;
    ledgerType: LedgerKey;
    programmeName: string;
    programmeNameAtCreation: string;
    title: string | null;
    heldOn: string;
    unitName: string;
    ownSession: boolean;
    accountName: string;
  };
  canMark: boolean;
  readOnlyReason: "LOCKED" | "FUTURE" | null;
  units: UnitInfo[];
  rows: Row[];
  summary: Counts;
};
type CellState = { memberId: string; status: Status | null; version: string | null };

/** Local per-cell state: what the server last confirmed + what the user chose. */
type Cell = { server: Status | null; version: string | null; shown: Status | null; pending: boolean; conflict: boolean };

const FLUSH_MS = 350;
const POLL_MS = 20000;

export function AttendanceSheet({ ledger, sessionId }: { ledger: LedgerKey; sessionId: string }) {
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [cells, setCells] = useState<Map<string, Cell>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [groupLevel, setGroupLevel] = useState<OrgLevelKey | "" | "ALL">("");
  const [groupFilter, setGroupFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<"" | "UNMARKED" | Status>("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [historyFor, setHistoryFor] = useState<Row | null>(null);

  const cellsRef = useRef(cells);
  cellsRef.current = cells;
  const queue = useRef<Map<string, Status | null>>(new Map());
  const inFlight = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const applyServerRows = useCallback((rows: Row[], mergeOnlyIdle: boolean) => {
    setCells((prev) => {
      const next = new Map(prev);
      for (const r of rows) {
        const c = prev.get(r.memberId);
        if (mergeOnlyIdle && c && (c.pending || queue.current.has(r.memberId))) continue;
        next.set(r.memberId, { server: r.status, version: r.version, shown: r.status, pending: false, conflict: c?.conflict ?? false });
      }
      return next;
    });
  }, []);

  const load = useCallback(
    async (merge = false) => {
      try {
        const s = await api<Sheet>(`/api/sessions/${sessionId}/sheet`);
        setSheet(s);
        applyServerRows(s.rows, merge);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "শীট লোড করা যায়নি");
      }
    },
    [sessionId, applyServerRows],
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  // Background refresh to pick up other admins' changes (never overwrites pending edits).
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible" && !inFlight.current && queue.current.size === 0) void load(true);
    }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (queue.current.size || inFlight.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const flush = useCallback(async () => {
    if (inFlight.current || queue.current.size === 0) return;
    inFlight.current = true;
    setSaving(true);
    const batch = [...queue.current.entries()];
    queue.current.clear();
    const changes = batch.map(([memberId, status]) => ({ memberId, status, expectedVersion: cellsRef.current.get(memberId)?.version ?? null }));
    try {
      const r = await api<{ applied: CellState[]; conflicts: CellState[] }>(`/api/sessions/${sessionId}/attendance`, { body: { changes } });
      setCells((prev) => {
        const next = new Map(prev);
        for (const a of r.applied) {
          const c = next.get(a.memberId)!;
          const stillQueued = queue.current.has(a.memberId);
          next.set(a.memberId, { server: a.status, version: a.version, shown: stillQueued ? c.shown : a.status, pending: stillQueued, conflict: false });
        }
        for (const x of r.conflicts) {
          queue.current.delete(x.memberId);
          next.set(x.memberId, { server: x.status, version: x.version, shown: x.status, pending: false, conflict: true });
        }
        return next;
      });
      if (r.conflicts.length) {
        toast.warning(`${toBnDigits(r.conflicts.length)}টি ঘর অন্য কেউ এইমাত্র পরিবর্তন করেছেন — সর্বশেষ তথ্য দেখানো হচ্ছে (হলুদ চিহ্নিত)`);
      }
    } catch (e) {
      // Put the batch back so nothing is lost; revert display for rejected cells.
      toast.error(e instanceof ApiError ? e.message : "সংরক্ষণ ব্যর্থ — আবার চেষ্টা করুন");
      setCells((prev) => {
        const next = new Map(prev);
        for (const [id] of batch) {
          const c = next.get(id);
          if (c && !queue.current.has(id)) next.set(id, { ...c, shown: c.server, pending: false });
        }
        return next;
      });
    } finally {
      inFlight.current = false;
      setSaving(false);
      if (queue.current.size) timer.current = setTimeout(flush, FLUSH_MS);
    }
  }, [sessionId]);

  const setStatus = useCallback(
    (memberIds: string[], status: Status | null) => {
      setCells((prev) => {
        const next = new Map(prev);
        for (const id of memberIds) {
          const c = next.get(id);
          if (!c) continue;
          next.set(id, { ...c, shown: status, pending: true, conflict: false });
          queue.current.set(id, status);
        }
        return next;
      });
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(flush, FLUSH_MS);
    },
    [flush],
  );

  const onPick = useCallback((id: string, s: Status | null) => setStatus([id], s), [setStatus]);
  const onToggle = useCallback(
    (id: string) =>
      setSelected((sel) => {
        const n = new Set(sel);
        if (n.has(id)) n.delete(id);
        else n.add(id);
        return n;
      }),
    [],
  );

  const unitsById = useMemo(() => new Map((sheet?.units ?? []).map((u) => [u.id, u])), [sheet]);
  const unitOrder = useMemo(() => new Map((sheet?.units ?? []).map((u, i) => [u.id, i])), [sheet]);
  const levelsPresent = useMemo(() => {
    const lv = new Set((sheet?.units ?? []).map((u) => u.level));
    return (["THANA", "WARD", "UPOSHAKHA"] as OrgLevelKey[]).filter((l) => lv.has(l));
  }, [sheet]);

  // Live summary from local state (what the user sees).
  const summary: Counts = useMemo(() => {
    const c: Counts = { total: 0, present: 0, late: 0, leave: 0, absent: 0, unmarked: 0 };
    for (const r of sheet?.rows ?? []) {
      const s = cells.get(r.memberId)?.shown ?? null;
      c.total++;
      if (s === "PRESENT") c.present++;
      else if (s === "LATE") {
        c.present++;
        c.late++;
      }
      else if (s === "LEAVE") c.leave++;
      else if (s === "ABSENT") c.absent++;
      else c.unmarked++;
    }
    return c;
  }, [sheet, cells]);

  const groups = useMemo(() => {
    if (!sheet) return [];
    const needle = normalizeName(q);
    const map = new Map<string, Row[]>();
    for (const r of sheet.rows) {
      const g = groupUnit(r.unitId, groupLevel, unitsById);
      if (groupFilter && g !== groupFilter) continue;
      if (needle && !normalizeName(r.name).includes(needle) && !r.code.toLowerCase().includes(needle)) continue;
      const st = cells.get(r.memberId)?.shown ?? null;
      if (statusFilter === "UNMARKED" ? st !== null : statusFilter && st !== statusFilter) continue;
      map.set(g, [...(map.get(g) ?? []), r]);
    }
    return [...map.entries()]
      .sort(([a], [b]) => (unitOrder.get(a) ?? -1) - (unitOrder.get(b) ?? -1))
      .map(([g, rows]) => ({ key: g, label: g === "ALL" ? "" : (unitsById.get(g)?.name ?? "—"), rows }));
  }, [sheet, q, groupLevel, groupFilter, statusFilter, cells, unitsById, unitOrder]);

  const visibleIds = useMemo(() => groups.flatMap((g) => g.rows.map((r) => r.memberId)), [groups]);
  const groupOptions = useMemo(() => {
    if (!sheet || groupLevel === "ALL") return [];
    const ids = new Set(sheet.rows.map((r) => groupUnit(r.unitId, groupLevel, unitsById)));
    return [...ids].sort((a, b) => (unitOrder.get(a) ?? 0) - (unitOrder.get(b) ?? 0)).map((id) => ({ id, label: unitsById.get(id)?.path ?? id }));
  }, [sheet, groupLevel, unitsById, unitOrder]);

  if (error) return <Alert>{error}</Alert>;
  if (!sheet) return <Spinner />;
  const s = sheet.session;
  const label = LEDGER_LABEL[ledger];
  const canMark = sheet.canMark;
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
  const pendingCount = [...cells.values()].filter((c) => c.pending).length;
  let serial = 0;

  return (
    <div className="space-y-4">
      <Link href={`${ledgerPath(ledger)}/sessions?year=${s.heldOn.slice(0, 4)}&month=${Number(s.heldOn.slice(5, 7))}`} className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-brand-700">
        <ArrowLeft className="size-4" /> সেশন তালিকা
      </Link>

      {/* Header modelled on the paper form (কার্য বিবরণী) */}
      <Card className="p-5 text-center">
        <h1 className="text-xl font-bold sm:text-2xl">
          {label} কার্য বিবরণী — {toBnDigits(s.heldOn.slice(0, 4))}
        </h1>
        <div className="mx-auto mt-2 grid max-w-2xl gap-x-6 gap-y-0.5 text-left text-sm sm:grid-cols-2">
          <p>
            <span className="text-slate-500">শাখার নামঃ</span> <span className="font-medium">{s.accountName}</span>
          </p>
          <p>
            <span className="text-slate-500">মাসের নামঃ</span> <span className="font-medium">{BN_MONTHS[Number(s.heldOn.slice(5, 7)) - 1]}</span>
          </p>
          <p>
            <span className="text-slate-500">প্রোগ্রামঃ</span>{" "}
            <span className="font-medium">
              {s.programmeName}
              {s.title ? ` — ${s.title}` : ""}
            </span>
          </p>
          <p>
            <span className="text-slate-500">প্রোগ্রামের তারিখঃ</span> <span className="font-medium">{formatBnDate(s.heldOn)}</span>
          </p>
          <p>
            <span className="text-slate-500">সাংগঠনিক ইউনিটঃ</span> <span className="font-medium">{s.unitName}</span>
            {!s.ownSession && <span className="text-xs text-sky-700"> (উপরের স্তরের সেশন — শুধু আপনার অংশ)</span>}
          </p>
          <p>
            <span className="text-slate-500">মোট {label} সংখ্যাঃ</span> <span className="font-medium">{toBnDigits(summary.total)} জন</span>
          </p>
        </div>
        {s.programmeNameAtCreation !== s.programmeName && <p className="mt-1 text-xs text-slate-500">তৈরির সময়ের নাম: {s.programmeNameAtCreation}</p>}
      </Card>

      {sheet.readOnlyReason === "LOCKED" && (
        <Alert tone="amber">
          <Lock className="mr-1 inline size-4" /> এই সেশন পুরোনো মাসের — উপস্থিতি লক করা, শুধু দেখা যাবে।
        </Alert>
      )}
      {sheet.readOnlyReason === "FUTURE" && <Alert tone="amber">এই সেশনের তারিখ অনেক পরে। পরের মাসের শেষ দিন পর্যন্ত আগাম উপস্থিতি নেওয়া যায়।</Alert>}

      <SummaryCards c={summary} totalLabel={`মোট ${label}`} />

      <Card className="grid gap-2 p-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" />
          <Input className="pl-9" placeholder="নাম বা আইডি খুঁজুন" value={q} onChange={(e) => setQ(e.target.value)} aria-label="খুঁজুন" />
        </div>
        <Select aria-label="তালিকার ধরন" value={groupLevel} onChange={(e) => (setGroupLevel(e.target.value as OrgLevelKey | "" | "ALL"), setGroupFilter(""))}>
          <option value="">ইউনিটভিত্তিক তালিকা</option>
          {levelsPresent.map((l) => (
            <option key={l} value={l}>
              {LEVEL_LABEL[l]}ভিত্তিক তালিকা
            </option>
          ))}
          <option value="ALL">সকলের তালিকা</option>
        </Select>
        <Select aria-label="গ্রুপ" value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)} disabled={groupLevel === "ALL"}>
          <option value="">সব {groupLabelHeader(groupLevel) || "ইউনিট"}</option>
          {groupOptions.map((g) => (
            <option key={g.id} value={g.id}>
              {g.label}
            </option>
          ))}
        </Select>
        <Select aria-label="অবস্থা" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}>
          <option value="">সকল অবস্থা</option>
          <option value="UNMARKED">এখনো নেওয়া হয়নি</option>
          {STATUS_ORDER.map((st) => (
            <option key={st} value={st}>
              {STATUS_FULL[st]}
            </option>
          ))}
        </Select>
      </Card>

      {canMark && (
        <div className="sticky top-14 z-10 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white/95 px-3 py-2 text-sm shadow-sm backdrop-blur lg:top-2">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="size-4 accent-brand-700"
              checked={allVisibleSelected}
              onChange={() => setSelected(allVisibleSelected ? new Set() : new Set(visibleIds))}
              aria-label="দৃশ্যমান সবাইকে নির্বাচন"
            />
            {selected.size ? `${toBnDigits(selected.size)} জন নির্বাচিত` : "সবাই"}
          </label>
          {selected.size > 0 && (
            <>
              <span className="text-slate-400">→</span>
              {STATUS_ORDER.map((st) => (
                <button
                  key={st}
                  className={cn("rounded-md border px-2.5 py-1 text-xs font-semibold", STATUS_STYLE[st].off)}
                  onClick={() => (setStatus([...selected], st), setSelected(new Set()))}
                >
                  {STATUS_TEXT[st]}
                </button>
              ))}
              <button className="rounded-md border border-slate-200 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50" onClick={() => (setStatus([...selected], null), setSelected(new Set()))}>
                মুছুন
              </button>
            </>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            onClick={() => {
              const rest = sheet.rows.filter((r) => (cells.get(r.memberId)?.shown ?? null) === null).map((r) => r.memberId);
              if (!rest.length) return toast.info("সবার উপস্থিতি নেওয়া হয়েছে");
              if (window.confirm(`বাকি ${toBnDigits(rest.length)} জনকে "ছুটি ছাড়া অনুপস্থিত" হিসেবে চিহ্নিত করবেন?`)) setStatus(rest, "ABSENT");
            }}
          >
            বাকিদের অনুপস্থিত
          </Button>
          <span className="flex items-center gap-1 text-xs text-slate-500" aria-live="polite">
            {saving || pendingCount ? (
              <>
                <Loader2 className="size-3.5 animate-spin" /> সংরক্ষণ হচ্ছে…
              </>
            ) : (
              <>
                <Check className="size-3.5 text-emerald-600" /> সংরক্ষিত
              </>
            )}
          </span>
          <button className="rounded p-1 text-slate-500 hover:bg-slate-100" onClick={() => load(true)} aria-label="রিফ্রেশ">
            <RefreshCw className="size-4" />
          </button>
        </div>
      )}

      <Card className="overflow-hidden">
        {groups.length === 0 ? (
          <p className="py-10 text-center text-sm text-slate-500">কাউকে পাওয়া যায়নি</p>
        ) : (
          <div role="table" aria-label="উপস্থিতি শীট" className="divide-y divide-slate-200">
            <div role="row" className="hidden bg-slate-50 text-xs font-medium text-slate-500 md:grid md:grid-cols-[9rem_1fr_auto]">
              <div role="columnheader" className="border-r border-slate-200 px-3 py-2 text-center">
                {groupLabelHeader(groupLevel) || "—"}
              </div>
              <div role="columnheader" className="px-3 py-2">
                {label}দের নাম
              </div>
              <div role="columnheader" className="px-3 py-2 text-right">
                উপস্থিতি
              </div>
            </div>
            {groups.map((g) => (
              <section key={g.key} role="rowgroup" className="md:grid md:grid-cols-[9rem_1fr]" style={{ contentVisibility: "auto", containIntrinsicSize: `auto ${g.rows.length * 52}px` }}>
                {g.label && (
                  <div className="bg-slate-50 px-3 py-1.5 text-sm font-semibold text-slate-700 md:border-r md:border-slate-200 md:bg-white md:py-3 md:text-center">
                    <div className="flex items-center justify-between md:sticky md:top-16 md:flex-col">
                      <span>{g.label}</span>
                      <span className="text-xs font-normal text-slate-500">({toBnDigits(g.rows.length)})</span>
                    </div>
                  </div>
                )}
                <div className={cn("divide-y divide-slate-100", !g.label && "md:col-span-2")}>
                  {g.rows.map((r) => {
                    serial++;
                    return (
                      <SheetRow
                        key={r.memberId}
                        row={r}
                        serial={serial}
                        cell={cells.get(r.memberId)!}
                        selected={selected.has(r.memberId)}
                        canMark={canMark}
                        onPick={onPick}
                        onToggle={onToggle}
                        onHistory={setHistoryFor}
                      />
                    );
                  })}
                </div>
              </section>
            ))}
            <div className="grid grid-cols-2 gap-2 bg-slate-50 px-3 py-2 text-sm sm:grid-cols-4">
              <span>
                মোট উপস্থিতিঃ <b>{toBnDigits(summary.present)}</b>
              </span>
              <span>
                লেটঃ <b>{toBnDigits(summary.late)}</b>
              </span>
              <span>
                ছুটিঃ <b>{toBnDigits(summary.leave)}</b>
              </span>
              <span>
                অনুপস্থিতঃ <b>{toBnDigits(summary.absent)}</b>
              </span>
            </div>
          </div>
        )}
      </Card>

      {historyFor && <HistoryDialog sessionId={sessionId} row={historyFor} onClose={() => setHistoryFor(null)} />}
    </div>
  );
}

const SheetRow = memo(function SheetRow({
  row,
  serial,
  cell,
  selected,
  canMark,
  onPick,
  onToggle,
  onHistory,
}: {
  row: Row;
  serial: number;
  cell: Cell;
  selected: boolean;
  canMark: boolean;
  onPick: (id: string, s: Status | null) => void;
  onToggle: (id: string) => void;
  onHistory: (r: Row) => void;
}) {
  const shown = cell?.shown ?? null;
  return (
    <div
      role="row"
      data-member={row.memberId}
      data-status={shown ?? "UNMARKED"}
      className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2", selected && "bg-brand-50/60", cell?.conflict && "bg-amber-50 ring-1 ring-amber-300 ring-inset")}
    >
      {canMark && <input type="checkbox" className="size-4 shrink-0 accent-brand-700" checked={selected} onChange={() => onToggle(row.memberId)} aria-label={`${row.name} নির্বাচন`} />}
      <div className="min-w-0 flex-1 basis-40">
        <p className="text-sm font-medium">
          <span className="mr-1 text-slate-400">{toBnDigits(serial)}.</span>
          {row.name}
        </p>
        <p className="text-[11px] text-slate-400">{row.code}</p>
      </div>
      <div className="flex items-center gap-1" role="group" aria-label={`${row.name} উপস্থিতি`}>
        {STATUS_ORDER.map((st) => (
          <button
            key={st}
            disabled={!canMark}
            aria-pressed={shown === st}
            onClick={() => onPick(row.memberId, st)}
            className={cn(
              "h-9 min-w-9 rounded-lg border px-2 text-xs font-semibold transition-colors disabled:cursor-default sm:px-2.5",
              shown === st ? STATUS_STYLE[st].on : cn("bg-white", canMark ? STATUS_STYLE[st].off : "border-slate-100 text-slate-300"),
            )}
            title={STATUS_FULL[st]}
          >
            {STATUS_TEXT[st]}
          </button>
        ))}
        {canMark && shown && (
          <button className="rounded p-1.5 text-slate-400 hover:bg-slate-100" onClick={() => onPick(row.memberId, null)} aria-label={`${row.name} উপস্থিতি মুছুন`} title="মুছুন (এখনো নেওয়া হয়নি)">
            <X className="size-4" />
          </button>
        )}
        <span className="inline-flex w-5 justify-center">
          {cell?.pending ? (
            <Loader2 className="size-3.5 animate-spin text-slate-400" aria-label="সংরক্ষণ হচ্ছে" />
          ) : (
            <button className="rounded p-0.5 text-slate-400 hover:bg-slate-100" onClick={() => onHistory(row)} aria-label={`${row.name} পরিবর্তনের ইতিহাস`} title="পরিবর্তনের ইতিহাস">
              <History className="size-3.5" />
            </button>
          )}
        </span>
      </div>
    </div>
  );
});

function HistoryDialog({ sessionId, row, onClose }: { sessionId: string; row: Row; onClose: () => void }) {
  const [events, setEvents] = useState<{ id: string; from: Status | null; to: Status | null; by: string; at: string }[] | null>(null);
  useEffect(() => {
    api<{ events: NonNullable<typeof events> }>(`/api/sessions/${sessionId}/attendance/${row.memberId}/history`)
      .then((r) => setEvents(r.events))
      .catch(() => setEvents([]));
  }, [sessionId, row.memberId]);
  const fmt = new Intl.DateTimeFormat("bn-BD", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Dhaka" });
  const st = (s: Status | null) => (s ? STATUS_FULL[s] : "নেওয়া হয়নি");
  return (
    <Modal open onClose={onClose} title={`${row.name} — পরিবর্তনের ইতিহাস`}>
      {!events ? (
        <Spinner />
      ) : events.length === 0 ? (
        <p className="text-sm text-slate-500">কোনো পরিবর্তন হয়নি</p>
      ) : (
        <ol className="space-y-2 text-sm">
          {events.map((e) => (
            <li key={e.id} className="rounded-lg bg-slate-50 px-3 py-2">
              <span className="text-slate-500 line-through">{st(e.from)}</span> → <span className="font-medium">{st(e.to)}</span>
              <div className="text-xs text-slate-500">
                {e.by} · {fmt.format(new Date(e.at))}
              </div>
            </li>
          ))}
        </ol>
      )}
    </Modal>
  );
}
