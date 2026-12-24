"use client";

import { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { BN_MONTHS, toBnDigits } from "@/lib/bn";
import { LEDGER_LABEL, type LedgerKey } from "@/lib/org-levels";
import { Alert, Card, Select, Spinner } from "@/components/ui";
import { ledgerApi } from "@/components/ledger/shared";
import type { ProgrammeOption } from "@/components/ledger/period-selector";
import { Legend, SummaryCards } from "@/components/ledger/attendance-ui";
import { GroupSelect, ReportMatrix, UnitFilterSelect, type GroupLevel, type MatrixData } from "@/components/ledger/report-matrix";
import { NotesView, ReportActions, type NoteMonth } from "@/components/ledger/report-extras";

type Periods = { current: { year: number; month: number }; years: number[] };
const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;
const MAX = 12;

/**
 * "রিপোর্ট": one page for every report. Pick one month for the monthly report, or
 * several (up to 12) for one combined table; view, preview, print or download either.
 */
export function ReportView({ ledger }: { ledger: LedgerKey }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [periods, setPeriods] = useState<Periods | null>(null);
  const [programmes, setProgrammes] = useState<ProgrammeOption[]>([]);
  const [data, setData] = useState<(MatrixData & { notes: NoteMonth[]; summary: { notApplicable?: number } }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const label = LEDGER_LABEL[ledger];

  useEffect(() => {
    void Promise.all([
      api<Periods>(`${ledgerApi(ledger)}/periods`).then(setPeriods),
      api<{ programmes: ProgrammeOption[] }>(`${ledgerApi(ledger)}/programmes?status=ALL`).then((r) => setProgrammes(r.programmes)),
    ]).catch((e) => toast.error(e instanceof ApiError ? e.message : "লোড করা যায়নি"));
  }, [ledger]);

  // Default: the current month.
  const defaultMonths = useMemo(() => (periods ? [ym(periods.current.year, periods.current.month)] : []), [periods]);
  const months = (sp.get("months") ?? defaultMonths.join(",")).split(",").filter(Boolean);
  const [viewYear, setViewYear] = useState<number | null>(null);
  const shownYear = viewYear ?? (months.length ? Number([...months].sort().at(-1)!.slice(0, 4)) : (periods?.current.year ?? 0));
  const programmeId = sp.get("programme") ?? "";
  const unitId = sp.get("unit") ?? "";
  const group = (sp.get("group") ?? "") as GroupLevel;

  // One month: the monthly report; several: the combined multi-month report.
  const single = months.length === 1;
  const kind = single ? "monthly" : "multi";
  const q = single ? new URLSearchParams({ year: String(Number(months[0]!.slice(0, 4))), month: String(Number(months[0]!.slice(5, 7))) }) : new URLSearchParams({ months: [...months].sort().join(",") });
  if (programmeId) q.set("programmeId", programmeId);
  if (unitId) q.set("unitId", unitId);
  if (group) q.set("group", group);
  const query = q.toString();

  useEffect(() => {
    if (!months.length) return;
    setData(null);
    setError(null);
    api<MatrixData & { notes: NoteMonth[]; summary: { notApplicable?: number } }>(`${ledgerApi(ledger)}/reports/${kind}?${query}`)
      .then(setData)
      .catch((e) => setError(e instanceof ApiError ? e.message : "লোড করা যায়নি"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ledger, kind, query]);

  if (!periods) return <Spinner />;
  const setParam = (patch: Record<string, string>) => {
    const next = new URLSearchParams(window.location.search);
    if (!next.get("months")) next.set("months", months.join(","));
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };
  const toggle = (key: string) => {
    const set = new Set(months);
    if (set.has(key)) set.delete(key);
    else if (set.size >= MAX) return toast.error(`একসাথে সর্বোচ্চ ${toBnDigits(MAX)} মাস নির্বাচন করা যায়`);
    else set.add(key);
    setParam({ months: [...set].sort().join(",") });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">রিপোর্ট</h1>
          <p className="text-sm text-slate-500">{label} · এক মাস বাছলে মাসিক রিপোর্ট, একাধিক মাস বাছলে সবগুলো এক ছকে</p>
        </div>
        <ReportActions ledger={ledger} kind={kind} query={query} disabled={!data || !months.length} pdf={data?.pdf} />
      </div>

      <Card className="space-y-3 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select aria-label="মাস দেখানোর বছর" className="w-28" value={shownYear} onChange={(e) => setViewYear(Number(e.target.value))}>
            {periods.years.map((y) => (
              <option key={y} value={y}>
                {toBnDigits(y)}
              </option>
            ))}
          </Select>
          <span className="text-sm text-slate-600">
            নির্বাচিত: {months.length ? [...months].sort().map((k) => `${BN_MONTHS[Number(k.slice(5)) - 1]} ${toBnDigits(k.slice(0, 4))}`).join(", ") : "—"}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6 lg:grid-cols-12" role="group" aria-label="মাস নির্বাচন">
          {BN_MONTHS.map((name, i) => {
            const key = ym(shownYear, i + 1);
            const on = months.includes(key);
            return (
              <button
                key={key}
                aria-pressed={on}
                onClick={() => toggle(key)}
                className={cn("rounded-lg border px-2 py-1.5 text-xs", on ? "border-brand-700 bg-brand-700 text-white" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50")}
              >
                {name}
              </button>
            );
          })}
        </div>
        <div className="grid gap-2 sm:grid-cols-3">
          <Select aria-label="প্রোগ্রাম" value={programmeId} onChange={(e) => setParam({ programme: e.target.value })}>
            <option value="">সকল প্রোগ্রাম</option>
            {programmes.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          {data && <GroupSelect units={data.units} value={group} onChange={(v) => setParam({ group: v })} />}
          {data && <UnitFilterSelect units={data.units} value={unitId} onChange={(v) => setParam({ unit: v })} />}
        </div>
      </Card>

      {!months.length ? (
        <Alert tone="amber">অন্তত একটি মাস নির্বাচন করুন</Alert>
      ) : error ? (
        <Alert>{error}</Alert>
      ) : !data ? (
        <Spinner />
      ) : (
        <>
          <SummaryCards c={data.summary} totalLabel="মোট প্রযোজ্য উপস্থিতি-ঘর" />
          <p className="text-sm text-slate-600" data-testid="report-meta">
            {data.accountName} · মোট {label} {toBnDigits(data.summary.workforce)} জন · প্রোগ্রাম {toBnDigits(data.summary.sessions)}টি
            {data.summary.notApplicable !== undefined && <> · প্রযোজ্য নয় {toBnDigits(data.summary.notApplicable)}টি ঘর</>}
          </p>
          <Legend />
          <ReportMatrix ledger={ledger} data={data} groupLevel={group} />
          <NotesView ledger={ledger} notes={data.notes} multi={!single} />
        </>
      )}
    </div>
  );
}
