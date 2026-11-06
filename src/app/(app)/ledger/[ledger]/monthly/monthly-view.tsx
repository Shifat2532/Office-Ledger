"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Lock } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { BN_MONTHS, toBnDigits } from "@/lib/bn";
import { LEDGER_LABEL, type LedgerKey } from "@/lib/org-levels";
import { Alert, Card, Spinner } from "@/components/ui";
import { ledgerApi } from "@/components/ledger/shared";
import { PeriodSelector, type ProgrammeOption } from "@/components/ledger/period-selector";
import { Legend, SummaryCards } from "@/components/ledger/attendance-ui";
import { GroupSelect, ReportMatrix, UnitFilterSelect, type GroupLevel, type MatrixData } from "@/components/ledger/report-matrix";
import { NotesEditor, ReportActions } from "@/components/ledger/report-extras";

type Periods = { current: { year: number; month: number }; years: number[] };

export function MonthlyView({ ledger }: { ledger: LedgerKey }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [periods, setPeriods] = useState<Periods | null>(null);
  const [programmes, setProgrammes] = useState<ProgrammeOption[]>([]);
  const [data, setData] = useState<MatrixData | null>(null);
  const label = LEDGER_LABEL[ledger];

  useEffect(() => {
    void Promise.all([
      api<Periods>(`${ledgerApi(ledger)}/periods`).then(setPeriods),
      api<{ programmes: ProgrammeOption[] }>(`${ledgerApi(ledger)}/programmes?status=ALL`).then((r) => setProgrammes(r.programmes)),
    ]).catch((e) => toast.error(e instanceof ApiError ? e.message : "লোড করা যায়নি"));
  }, [ledger]);

  const year = Number(sp.get("year") ?? periods?.current.year ?? 0);
  const month = Number(sp.get("month") ?? periods?.current.month ?? 0);
  const programmeId = sp.get("programme") ?? "";
  const unitId = sp.get("unit") ?? "";
  const group = (sp.get("group") ?? "") as GroupLevel;

  const q = new URLSearchParams({ year: String(year), month: String(month) });
  if (programmeId) q.set("programmeId", programmeId);
  if (unitId) q.set("unitId", unitId);
  if (group) q.set("group", group);
  const query = q.toString();

  useEffect(() => {
    if (!year || !month) return;
    setData(null);
    api<MatrixData>(`${ledgerApi(ledger)}/reports/monthly?${query}`)
      .then(setData)
      .catch((e) => toast.error(e instanceof ApiError ? e.message : "লোড করা যায়নি"));
  }, [ledger, query, year, month]);

  if (!periods) return <Spinner />;
  const setParam = (patch: Record<string, string>) => {
    const next = new URLSearchParams(window.location.search);
    if (!next.get("year")) next.set("year", String(year));
    if (!next.get("month")) next.set("month", String(month));
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">মাসিক রিপোর্ট</h1>
          <p className="text-sm text-slate-500">
            {label} · {BN_MONTHS[month - 1]} {toBnDigits(year)} — সব হিসাব ডাটাবেসের বর্তমান তথ্য থেকে
          </p>
        </div>
        <ReportActions ledger={ledger} kind="monthly" query={query} disabled={!data} pdf={data?.pdf} />
      </div>
      <Card className="space-y-2 p-3">
        <PeriodSelector
          years={periods.years}
          year={year}
          month={month}
          programmeId={programmeId}
          programmes={programmes}
          onChange={(v) => setParam({ year: String(v.year), month: String(v.month), programme: v.programmeId })}
        />
        {data && (
          <div className="grid gap-2 sm:grid-cols-2">
            <GroupSelect units={data.units} value={group} onChange={(v) => setParam({ group: v })} />
            <UnitFilterSelect units={data.units} value={unitId} onChange={(v) => setParam({ unit: v })} />
          </div>
        )}
      </Card>

      {!data ? (
        <Spinner />
      ) : (
        <>
          {data.locked && (
            <Alert tone="amber">
              <Lock className="mr-1 inline size-4" /> {BN_MONTHS[month - 1]} {toBnDigits(year)} লক করা মাস — উপস্থিতি পরিবর্তন করা যায় না; রিপোর্ট ও কর্মসূচি/পরামর্শ/সিদ্ধান্ত লেখা যাবে।
            </Alert>
          )}
          <SummaryCards c={data.summary} totalLabel="মোট প্রযোজ্য উপস্থিতি-ঘর" />
          <p className="text-sm text-slate-600" data-testid="report-meta">
            {data.accountName} · মোট {label} {toBnDigits(data.summary.workforce)} জন · প্রোগ্রাম {toBnDigits(data.summary.sessions)}টি · প্রযোজ্য নয় {toBnDigits(data.summary.notApplicable)}টি ঘর
          </p>
          <Legend />
          <ReportMatrix ledger={ledger} data={data} groupLevel={group} />
        </>
      )}
      {/* Notes depend only on the month, not on the list type or unit filter: keep the editor
          mounted while the report reloads so text being typed is never lost. */}
      {year > 0 && month > 0 && <NotesEditor ledger={ledger} year={year} month={month} />}
    </div>
  );
}
