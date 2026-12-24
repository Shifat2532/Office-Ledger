"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Archive, ChevronDown, ChevronUp, Pencil, Plus, RotateCcw, Users } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { toBnDigits } from "@/lib/bn";
import { LEDGER_TITLE as LEDGER_LABEL, LEDGER_TYPES, type LedgerKey } from "@/lib/org-levels";
import { Button, Card, Spinner } from "@/components/ui";
import { RemoveDialog, RenameDialog, RestoreDialog, StructureManager, type Impact, type Unit } from "./structure-manager";

type Ledger = LedgerKey;
const LEDGERS: Ledger[] = [...LEDGER_TYPES];

type Dialog = { kind: "rename"; unit: Unit } | { kind: "remove"; unit: Unit; impact: Impact | null } | { kind: "restore"; unit: Unit } | null;

/**
 * Flat units per ledger: each ledger (সদস্য / সাথী / কর্মী) has its own list of unit
 * names and its own count. Units are added, renamed, ordered and archived here.
 */
export function LedgerUnitsManager() {
  const [units, setUnits] = useState<Unit[] | null>(null);
  const [ledger, setLedger] = useState<Ledger>("SODOSSO");
  const [names, setNames] = useState("");
  const [adding, setAdding] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);

  const load = useCallback(async () => {
    try {
      setUnits((await api<{ units: Unit[] }>(`/api/org/units?archived=1`)).units);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "ইউনিট লোড করা যায়নি");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const root = units?.find((u) => u.parentId === null) ?? null;
  const of = useCallback((l: Ledger, archived: boolean) => (units ?? []).filter((u) => u.ledgerType === l && !!u.archivedAt === archived), [units]);
  const active = useMemo(() => of(ledger, false), [of, ledger]);
  const archived = useMemo(() => of(ledger, true), [of, ledger]);
  const hasLegacy = (units ?? []).some((u) => u.parentId !== null && !u.ledgerType);

  const add = async () => {
    const list = names
      .split(/\n|,/)
      .map((n) => n.trim())
      .filter(Boolean);
    if (!list.length || !root) return;
    setAdding(true);
    try {
      await api(`/api/org/units`, { body: { parentId: root.id, names: list, ledgerType: ledger } });
      toast.success(`${toBnDigits(list.length)}টি ইউনিট যুক্ত হয়েছে`);
      setNames("");
      await load();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "ইউনিট যুক্ত করা যায়নি");
    } finally {
      setAdding(false);
    }
  };

  const move = async (i: number, to: number) => {
    if (to < 0 || to >= active.length) return;
    const ids = active.map((u) => u.id);
    const [id] = ids.splice(i, 1);
    ids.splice(to, 0, id!);
    try {
      await api(`/api/org/units/order`, { method: "PUT", body: { ledgerType: ledger, ids } });
      await load();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "ক্রম পরিবর্তন করা যায়নি");
    }
  };

  const remove = async (unit: Unit) => {
    setDialog({ kind: "remove", unit, impact: null });
    try {
      setDialog({ kind: "remove", unit, impact: await api<Impact>(`/api/org/units/${unit.id}/impact`) });
    } catch {
      /* the dialog shows without the impact summary */
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">ইউনিট</h1>
        <p className="text-sm text-slate-600">প্রতিটি খাতার (সদস্য, সাথী, কর্মী) ইউনিট আলাদা। এখানে ইউনিটের নাম যোগ, পরিবর্তন, ক্রম ঠিক বা আর্কাইভ করুন।</p>
      </div>

      <div className="flex gap-1 rounded-xl bg-slate-100 p-1" role="tablist" aria-label="খাতা">
        {LEDGERS.map((l) => (
          <button
            key={l}
            role="tab"
            aria-selected={ledger === l}
            onClick={() => setLedger(l)}
            className={cn("flex-1 rounded-lg px-3 py-2 text-sm font-medium", ledger === l ? "bg-white text-brand-800 shadow-sm" : "text-slate-600 hover:text-slate-900")}
            data-testid={`units-tab-${l}`}
          >
            {LEDGER_LABEL[l]} <span className="text-xs text-slate-500">({toBnDigits(units ? of(l, false).length : 0)})</span>
          </button>
        ))}
      </div>

      <Card className="overflow-hidden">
        {!units ? (
          <Spinner />
        ) : active.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-sm text-slate-500">
            <Users className="size-8 text-slate-300" />
            {LEDGER_LABEL[ledger]} খাতায় এখনো কোনো ইউনিট নেই। নিচে নাম লিখে যোগ করুন।
          </div>
        ) : (
          <ol className="divide-y divide-slate-100" data-testid="unit-list">
            {active.map((u, i) => (
              <li key={u.id} className="flex items-center gap-2 px-3 py-2" data-testid="unit-row">
                <span className="w-7 text-right text-sm text-slate-400">{toBnDigits(i + 1)}.</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-slate-900" data-testid="unit-name">
                    {u.name}
                  </span>
                  <span className="text-xs text-slate-500">{toBnDigits(u.memberCount)} জন</span>
                </span>
                <button className="rounded-md p-2 text-slate-500 hover:bg-slate-100 disabled:opacity-30" onClick={() => void move(i, i - 1)} disabled={i === 0} aria-label={`${u.name} উপরে`}>
                  <ChevronUp className="size-4" />
                </button>
                <button className="rounded-md p-2 text-slate-500 hover:bg-slate-100 disabled:opacity-30" onClick={() => void move(i, i + 1)} disabled={i === active.length - 1} aria-label={`${u.name} নিচে`}>
                  <ChevronDown className="size-4" />
                </button>
                <button className="rounded-md p-2 text-slate-500 hover:bg-slate-100" onClick={() => setDialog({ kind: "rename", unit: u })} aria-label={`${u.name} নাম পরিবর্তন`}>
                  <Pencil className="size-4" />
                </button>
                <button className="rounded-md p-2 text-rose-600 hover:bg-rose-50" onClick={() => void remove(u)} aria-label={`${u.name} আর্কাইভ`}>
                  <Archive className="size-4" />
                </button>
              </li>
            ))}
          </ol>
        )}
      </Card>

      <Card className="space-y-2 p-4">
        <label htmlFor="unit-names" className="text-sm font-medium text-slate-700">
          {LEDGER_LABEL[ledger]} খাতায় নতুন ইউনিট
        </label>
        <textarea
          id="unit-names"
          rows={3}
          value={names}
          onChange={(e) => setNames(e.target.value)}
          placeholder={"প্রতি লাইনে একটি নাম, যেমন:\nইউনিট ১\nইউনিট ২"}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:ring-2 focus:ring-brand-200 focus:outline-none"
        />
        <div className="flex justify-end">
          <Button onClick={() => void add()} loading={adding} disabled={!names.trim() || !root} data-testid="add-units">
            <Plus className="size-4" /> যোগ করুন
          </Button>
        </div>
      </Card>

      {archived.length > 0 && (
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <input type="checkbox" className="size-4 accent-brand-700" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
            আর্কাইভ করা ইউনিট দেখান ({toBnDigits(archived.length)})
          </label>
          {showArchived && (
            <Card className="divide-y divide-slate-100">
              {archived.map((u) => (
                <div key={u.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm text-slate-500">
                  {u.name}
                  <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "restore", unit: u })}>
                    <RotateCcw className="size-4" /> পুনরুদ্ধার
                  </Button>
                </div>
              ))}
            </Card>
          )}
        </div>
      )}

      {hasLegacy && (
        <div className="border-t border-slate-200 pt-4">
          <StructureManager legacyOnly />
        </div>
      )}

      {dialog?.kind === "rename" && <RenameDialog unit={dialog.unit} onClose={() => setDialog(null)} onDone={load} />}
      {dialog?.kind === "remove" && <RemoveDialog unit={dialog.unit} impact={dialog.impact} onClose={() => setDialog(null)} onDone={load} />}
      {dialog?.kind === "restore" && <RestoreDialog unit={dialog.unit} onClose={() => setDialog(null)} onDone={load} />}
    </div>
  );
}
