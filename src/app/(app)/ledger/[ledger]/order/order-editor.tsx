"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { ArrowLeft, ChevronDown, ChevronUp, GripVertical, Users } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { toBnDigits } from "@/lib/bn";
import { LEDGER_LABEL, type LedgerKey } from "@/lib/org-levels";
import { Button, Card, Spinner } from "@/components/ui";
import { ledgerApi, ledgerPath } from "@/components/ledger/shared";

type Item = { id: string; code: string; name: string; unitId: string };
type Data = { units: { id: string; path: string }[]; items: Item[] };
type Groups = Record<string, Item[]>;

const group = (d: Data): Groups => {
  const g: Groups = Object.fromEntries(d.units.map((u) => [u.id, [] as Item[]]));
  for (const it of d.items) g[it.unitId]!.push(it);
  return g;
};
const flatIds = (units: Data["units"], g: Groups) => units.flatMap((u) => g[u.id]!.map((i) => i.id));

/**
 * Arrange the people of a ledger by dragging (mouse or finger) or with the arrow
 * buttons / arrow keys. The new order is used by the list, the attendance sheet and
 * every report. Nothing is saved until "ক্রম সংরক্ষণ করুন".
 */
export function OrderEditor({ ledger }: { ledger: LedgerKey }) {
  const label = LEDGER_LABEL[ledger];
  const [data, setData] = useState<Data | null>(null);
  const [groups, setGroups] = useState<Groups>({});
  const [saved, setSaved] = useState("");
  const [dragId, setDragId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [announce, setAnnounce] = useState("");
  const listRefs = useRef<Record<string, HTMLOListElement | null>>({});

  const load = useCallback(async () => {
    try {
      const d = await api<Data>(`${ledgerApi(ledger)}/members/order`);
      const g = group(d);
      setData(d);
      setGroups(g);
      setSaved(flatIds(d.units, g).join(","));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "তালিকা লোড করা যায়নি");
    }
  }, [ledger]);
  useEffect(() => {
    void load();
  }, [load]);

  const ids = useMemo(() => (data ? flatIds(data.units, groups) : []), [data, groups]);
  const dirty = !!data && ids.join(",") !== saved;

  // Warn before leaving the page with unsaved changes.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const move = (unitId: string, from: number, to: number) => {
    setGroups((g) => {
      const list = [...g[unitId]!];
      if (to < 0 || to >= list.length || from === to) return g;
      const [it] = list.splice(from, 1);
      list.splice(to, 0, it!);
      setAnnounce(`${it!.name}: ${toBnDigits(to + 1)} নম্বরে`);
      return { ...g, [unitId]: list };
    });
  };

  // --- pointer drag (mouse, pen and touch) on the grip handle ---
  const drag = useRef<{ id: string; unitId: string } | null>(null);
  const onPointerDown = (e: PointerEvent<HTMLButtonElement>, it: Item) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: it.id, unitId: it.unitId };
    setDragId(it.id);
  };
  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    const y = e.clientY;
    if (y < 72) window.scrollBy(0, -14);
    else if (y > window.innerHeight - 72) window.scrollBy(0, 14);
    const ol = listRefs.current[d.unitId];
    if (!ol) return;
    const rows = [...ol.querySelectorAll<HTMLLIElement>(":scope > li")];
    const from = rows.findIndex((r) => r.dataset.id === d.id);
    let to = 0;
    for (const r of rows) {
      if (r.dataset.id === d.id) continue;
      const box = r.getBoundingClientRect();
      if (y > box.top + box.height / 2) to++;
    }
    if (from !== -1 && to !== from) move(d.unitId, from, to);
  };
  const endDrag = () => {
    drag.current = null;
    setDragId(null);
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, unitId: string, index: number) => {
    if (e.key === "ArrowUp") {
      e.preventDefault();
      move(unitId, index, index - 1);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      move(unitId, index, index + 1);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      await api(`${ledgerApi(ledger)}/members/order`, { method: "PUT", body: { ids } });
      setSaved(ids.join(","));
      toast.success("ক্রম সংরক্ষিত হয়েছে");
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "ক্রম সংরক্ষণ করা যায়নি");
    } finally {
      setSaving(false);
    }
  };
  const reset = () => {
    if (!data) return;
    // Restore the last saved order without a reload.
    const byId = new Map(data.items.map((i) => [i.id, i]));
    const g: Groups = Object.fromEntries(data.units.map((u) => [u.id, [] as Item[]]));
    for (const id of saved.split(",").filter(Boolean)) {
      const it = byId.get(id);
      if (it) g[it.unitId]!.push(it);
    }
    setGroups(g);
  };

  const multiUnit = (data?.units.length ?? 0) > 1;
  let serial = 0;

  return (
    <div className="space-y-4">
      <div>
        <Link href={`${ledgerPath(ledger)}/members`} className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-brand-700">
          <ArrowLeft className="size-4" /> {label} তালিকায় ফিরে যান
        </Link>
        <h1 className="mt-1 text-2xl font-semibold">{label} তালিকার ক্রম সাজান</h1>
        <p className="text-sm text-slate-600">
          নামের বাঁ পাশের <GripVertical className="inline size-4 align-text-bottom" aria-hidden /> ধরে উপরে-নিচে টেনে আনুন, অথবা ▲ ▼ চাপুন। এই ক্রমই তালিকা,
          উপস্থিতির শিট ও সব রিপোর্টে দেখাবে।{multiUnit && " প্রতিটি ইউনিটের ভেতরে আলাদাভাবে সাজানো যায়।"}
        </p>
      </div>

      {!data ? (
        <Spinner />
      ) : data.items.length === 0 ? (
        <Card className="flex flex-col items-center gap-2 py-14 text-center text-sm text-slate-500">
          <Users className="size-8 text-slate-300" />
          কোনো সক্রিয় {label} নেই
        </Card>
      ) : (
        data.units.map((u) => (
          <Card key={u.id} className="overflow-hidden">
            {multiUnit && <h2 className="border-b border-slate-100 bg-slate-50 px-4 py-2 text-sm font-semibold text-slate-700">{u.path}</h2>}
            <ol
              ref={(el) => {
                listRefs.current[u.id] = el;
              }}
              className="divide-y divide-slate-100"
              aria-label={multiUnit ? `${u.path}: ক্রম` : `${label} তালিকার ক্রম`}
              data-testid="order-list"
            >
              {groups[u.id]!.map((it, i) => {
                serial++;
                const last = i === groups[u.id]!.length - 1;
                return (
                  <li
                    key={it.id}
                    data-id={it.id}
                    data-testid="order-row"
                    className={cn("flex items-center gap-2 bg-white px-2 py-1.5 select-none sm:px-3", dragId === it.id && "relative z-10 bg-brand-50 shadow-md ring-2 ring-brand-500")}
                  >
                    <button
                      type="button"
                      className="flex size-11 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 active:cursor-grabbing"
                      aria-label={`${it.name}: টেনে সরান (উপরে-নিচে তীর চিহ্নও চলে)`}
                      onPointerDown={(e) => onPointerDown(e, it)}
                      onPointerMove={onPointerMove}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                      onKeyDown={(e) => onKey(e, u.id, i)}
                      data-testid="drag-handle"
                    >
                      <GripVertical className="size-5" aria-hidden />
                    </button>
                    <span className="w-8 shrink-0 text-right text-sm text-slate-400 tabular-nums">{toBnDigits(serial)}.</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-slate-900" data-testid="order-name">
                        {it.name}
                      </span>
                      <span className="block text-xs text-slate-500">{it.code}</span>
                    </span>
                    <span className="flex shrink-0 gap-1">
                      <button
                        type="button"
                        className="flex size-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-30"
                        onClick={() => move(u.id, i, i - 1)}
                        disabled={i === 0}
                        aria-label={`${it.name} এক ধাপ উপরে`}
                      >
                        <ChevronUp className="size-4" />
                      </button>
                      <button
                        type="button"
                        className="flex size-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-30"
                        onClick={() => move(u.id, i, i + 1)}
                        disabled={last}
                        aria-label={`${it.name} এক ধাপ নিচে`}
                      >
                        <ChevronDown className="size-4" />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ol>
          </Card>
        ))
      )}

      <p className="sr-only" aria-live="polite">
        {announce}
      </p>

      {data && data.items.length > 0 && (
        <div className="sticky bottom-0 z-30 -mx-4 border-t border-slate-200 bg-white/95 px-4 py-3 shadow-[0_-4px_12px_rgba(0,0,0,0.05)] backdrop-blur sm:mx-0 sm:rounded-xl sm:border">
          <div className="flex items-center justify-between gap-3">
            <span className={cn("text-sm", dirty ? "font-medium text-amber-700" : "text-slate-500")} data-testid="order-status">
              {dirty ? "পরিবর্তন সংরক্ষণ করা হয়নি" : "সব পরিবর্তন সংরক্ষিত"}
            </span>
            <div className="flex gap-2">
              <Button variant="outline" onClick={reset} disabled={!dirty || saving}>
                বাতিল
              </Button>
              <Button onClick={save} disabled={!dirty} loading={saving} data-testid="order-save">
                ক্রম সংরক্ষণ করুন
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
