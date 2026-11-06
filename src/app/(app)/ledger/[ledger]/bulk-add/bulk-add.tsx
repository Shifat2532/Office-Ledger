"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { toBnDigits } from "@/lib/bn";
import { todayISO } from "@/lib/dates";
import { LEDGER_LABEL, type LedgerKey } from "@/lib/org-levels";
import { Alert, Button, Card, Input, Spinner } from "@/components/ui";
import { DuplicateList, ledgerApi, ledgerPath, UnitSelect, useUnits, type DuplicateCandidate } from "@/components/ledger/shared";

type Row = { key: number; orgUnitId: string; name: string; mobile: string; department: string; series: string; joiningDate: string };
type RowDup = { row: number; existing: DuplicateCandidate[]; inBatch: number[] };

let seq = 0;
const blank = (unit = "", date = todayISO()): Row => ({ key: ++seq, orgUnitId: unit, name: "", mobile: "", department: "", series: "", joiningDate: date });

export function BulkAdd({ ledger }: { ledger: LedgerKey }) {
  const router = useRouter();
  const { units } = useUnits(ledger);
  const [rows, setRows] = useState<Row[]>(() => Array.from({ length: 5 }, () => blank()));
  const [errors, setErrors] = useState<Map<string, string>>(new Map());
  const [dups, setDups] = useState<Map<number, RowDup>>(new Map());
  const [allow, setAllow] = useState<Set<number>>(new Set());
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const filled = rows.filter((r) => r.name.trim() || r.mobile.trim());
  const update = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const addRows = (n: number) => {
    const last = rows[rows.length - 1];
    setRows((rs) => [...rs, ...Array.from({ length: n }, () => blank(last?.orgUnitId, last?.joiningDate))]);
  };

  async function submit() {
    if (!filled.length) return setMessage("অন্তত একটি সারিতে নাম দিন");
    setLoading(true);
    setMessage(null);
    setErrors(new Map());
    setDups(new Map());
    try {
      const payload = filled.map((r) => ({ ...r, key: undefined, mobile: r.mobile || null, department: r.department || null, series: r.series || null }));
      const res = await api<{ created: number }>(`${ledgerApi(ledger)}/members/bulk`, { body: { rows: payload, allowDuplicateRows: [...allow] } });
      toast.success(`${toBnDigits(res.created)} জন ${LEDGER_LABEL[ledger]} যুক্ত হয়েছে`);
      router.push(`${ledgerPath(ledger)}/members`);
    } catch (e) {
      if (e instanceof ApiError) {
        setMessage(e.message);
        const d = e.details as { rowErrors?: { row: number; field: string; message: string }[]; rowDuplicates?: RowDup[] } | undefined;
        if (d?.rowErrors) setErrors(new Map(d.rowErrors.map((x) => [`${filled[x.row - 1]!.key}:${x.field}`, x.message])));
        if (d?.rowDuplicates) setDups(new Map(d.rowDuplicates.map((x) => [filled[x.row - 1]!.key, x])));
      } else setMessage("সংরক্ষণ করা যায়নি");
    } finally {
      setLoading(false);
    }
  }

  if (!units) return <Spinner />;
  const rowIndexOf = (key: number) => filled.findIndex((r) => r.key === key) + 1;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">একসাথে অনেকজন {LEDGER_LABEL[ledger]} যুক্ত করুন</h1>
        <p className="text-sm text-slate-500">খালি সারি উপেক্ষা করা হবে। নতুন সারি আগের সারির ইউনিট ও তারিখ নিয়ে তৈরি হয়।</p>
      </div>
      {message && <Alert tone={dups.size ? "amber" : "rose"}>{message}</Alert>}
      <div className="space-y-3">
        {rows.map((r, i) => {
          const err = (f: string) => errors.get(`${r.key}:${f}`);
          const d = dups.get(r.key);
          return (
            <Card key={r.key} className={cn("p-3", d && "border-amber-300 bg-amber-50/50")}>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm font-medium text-slate-500">সারি {toBnDigits(i + 1)}</span>
                <button className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} aria-label={`সারি ${i + 1} মুছুন`}>
                  <Trash2 className="size-4" />
                </button>
              </div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-6">
                <div className="lg:col-span-2">
                  <UnitSelect units={units} value={r.orgUnitId} onChange={(v) => update(r.key, { orgUnitId: v })} invalid={!!err("orgUnitId")} />
                </div>
                <Input aria-label={`সারি ${i + 1} নাম`} placeholder="নাম *" value={r.name} onChange={(e) => update(r.key, { name: e.target.value })} invalid={!!err("name")} />
                <Input aria-label={`সারি ${i + 1} মোবাইল`} placeholder="মোবাইল" inputMode="tel" value={r.mobile} onChange={(e) => update(r.key, { mobile: e.target.value })} invalid={!!err("mobile")} />
                <Input aria-label={`সারি ${i + 1} Department`} placeholder="Department" value={r.department} onChange={(e) => update(r.key, { department: e.target.value })} />
                <div className="flex gap-2">
                  <Input aria-label={`সারি ${i + 1} Series`} placeholder="Series" value={r.series} onChange={(e) => update(r.key, { series: e.target.value })} />
                  <Input aria-label={`সারি ${i + 1} যোগদানের তারিখ`} type="date" max={todayISO()} value={r.joiningDate} onChange={(e) => update(r.key, { joiningDate: e.target.value })} invalid={!!err("joiningDate")} />
                </div>
              </div>
              {["orgUnitId", "name", "mobile", "joiningDate"].map((f) => err(f) && <p key={f} className="mt-1 text-xs text-rose-600">{err(f)}</p>)}
              {d && (
                <div className="mt-2 space-y-2">
                  {d.existing.length > 0 && <DuplicateList candidates={d.existing} />}
                  {d.inBatch.length > 0 && <p className="text-xs text-amber-800">এই তালিকার সারি {d.inBatch.map((n) => toBnDigits(n)).join(", ")}-এর সাথে মিল</p>}
                  <label className="flex items-center gap-2 text-xs font-medium">
                    <input
                      type="checkbox"
                      className="size-4 accent-brand-700"
                      checked={allow.has(rowIndexOf(r.key))}
                      onChange={(e) =>
                        setAllow((s) => {
                          const n = new Set(s);
                          const idx = rowIndexOf(r.key);
                          if (e.target.checked) n.add(idx);
                          else n.delete(idx);
                          return n;
                        })
                      }
                    />
                    জেনেশুনে তবুও যুক্ত করুন
                  </label>
                </div>
              )}
            </Card>
          );
        })}
      </div>
      <div className="flex flex-wrap justify-between gap-2">
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => addRows(1)}>
            <Plus className="size-4" /> আরও এক সারি
          </Button>
          <Button variant="secondary" onClick={() => addRows(10)}>
            <Plus className="size-4" /> ১০ সারি
          </Button>
        </div>
        <Button onClick={submit} loading={loading}>
          {toBnDigits(filled.length)} জন সংরক্ষণ করুন
        </Button>
      </div>
    </div>
  );
}
