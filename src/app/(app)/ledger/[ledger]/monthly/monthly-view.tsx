"use client";

import Link from "next/link";
import { Fragment, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Lock } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { BN_MONTHS, toBnDigits } from "@/lib/bn";
import { LEDGER_LABEL, LEVEL_LABEL, type LedgerKey, type OrgLevelKey } from "@/lib/org-levels";
import { Alert, Card, Select, Spinner } from "@/components/ui";
import { ledgerApi, ledgerPath } from "@/components/ledger/shared";
import { PeriodSelector, type ProgrammeOption } from "@/components/ledger/period-selector";
import { groupLabelHeader, groupUnit, Legend, STATUS_SHORT, STATUS_STYLE, SummaryCards, type Counts, type Status, type UnitInfo } from "@/components/ledger/attendance-ui";

type Cell = Status | "U" | "F" | null;
type Monthly = {
  year: number;
  month: number;
  accountName: string;
  locked: boolean;
  units: UnitInfo[];
  sessions: { id: string; programmeName: string; heldOn: string; title: string | null; unitName: string; future: boolean }[];
  rows: { personId: string; memberIds: string[]; code: string; name: string; unitId: string; cells: Cell[]; totals: Counts }[];
  sessionTotals: Counts[];
  summary: Counts & { workforce: number; sessions: number };
};
type Periods = { current: { year: number; month: number }; years: number[] };

export function MonthlyView({ ledger }: { ledger: LedgerKey }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [periods, setPeriods] = useState<Periods | null>(null);
  const [programmes, setProgrammes] = useState<ProgrammeOption[]>([]);
  const [data, setData] = useState<Monthly | null>(null);
  const [groupLevel, setGroupLevel] = useState<OrgLevelKey | "" | "ALL">("");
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

  useEffect(() => {
    if (!year || !month) return;
    setData(null);
    api<Monthly>(`${ledgerApi(ledger)}/monthly?year=${year}&month=${month}${programmeId ? `&programmeId=${programmeId}` : ""}`)
      .then(setData)
      .catch((e) => toast.error(e instanceof ApiError ? e.message : "লোড করা যায়নি"));
  }, [ledger, year, month, programmeId]);

  const unitsById = useMemo(() => new Map((data?.units ?? []).map((u) => [u.id, u])), [data]);
  const unitOrder = useMemo(() => new Map((data?.units ?? []).map((u, i) => [u.id, i])), [data]);
  const groups = useMemo(() => {
    if (!data) return [];
    const map = new Map<string, Monthly["rows"]>();
    for (const r of data.rows) {
      const g = groupUnit(r.unitId, groupLevel, unitsById);
      map.set(g, [...(map.get(g) ?? []), r]);
    }
    return [...map.entries()]
      .sort(([a], [b]) => (unitOrder.get(a) ?? -1) - (unitOrder.get(b) ?? -1))
      .map(([key, rows]) => ({ key, label: key === "ALL" ? "সকল" : (unitsById.get(key)?.name ?? "—"), rows }));
  }, [data, groupLevel, unitsById, unitOrder]);
  const levelsPresent = useMemo(() => {
    const lv = new Set((data?.units ?? []).map((u) => u.level));
    return (["THANA", "WARD", "UPOSHAKHA"] as OrgLevelKey[]).filter((l) => lv.has(l));
  }, [data]);

  if (!periods) return <Spinner />;
  const setPeriod = (v: { year: number; month: number; programmeId: string }) => {
    const q = new URLSearchParams({ year: String(v.year), month: String(v.month) });
    if (v.programmeId) q.set("programme", v.programmeId);
    router.replace(`${pathname}?${q.toString()}`, { scroll: false });
  };
  let serial = 0;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">মাসিক উপস্থিতি</h1>
        <p className="text-sm text-slate-500">মাসের সব সেশনের উপস্থিতি এক ছকে। PDF রিপোর্ট এবং কর্মসূচি/পরামর্শ/সিদ্ধান্ত Phase 5-এ যুক্ত হবে।</p>
      </div>
      <Card className="space-y-2 p-3">
        <PeriodSelector years={periods.years} year={year} month={month} programmeId={programmeId} programmes={programmes} onChange={setPeriod} />
        <Select aria-label="তালিকার ধরন" value={groupLevel} onChange={(e) => setGroupLevel(e.target.value as OrgLevelKey | "" | "ALL")} className="sm:w-64">
          <option value="">ইউনিটভিত্তিক তালিকা</option>
          {levelsPresent.map((l) => (
            <option key={l} value={l}>
              {LEVEL_LABEL[l]}ভিত্তিক তালিকা
            </option>
          ))}
          <option value="ALL">সকলের তালিকা</option>
        </Select>
      </Card>

      {!data ? (
        <Spinner />
      ) : (
        <>
          {data.locked && (
            <Alert tone="amber">
              <Lock className="mr-1 inline size-4" /> {BN_MONTHS[month - 1]} {toBnDigits(year)} লক করা মাস — শুধু দেখা যাবে।
            </Alert>
          )}
          <SummaryCards c={{ ...data.summary, total: data.summary.total }} totalLabel="মোট প্রযোজ্য উপস্থিতি-ঘর" />
          <p className="text-sm text-slate-600">
            {data.accountName} · {label} · {BN_MONTHS[month - 1]} {toBnDigits(year)} · মোট {label} {toBnDigits(data.summary.workforce)} জন · সেশন {toBnDigits(data.summary.sessions)}টি
          </p>
          <Legend />

          {data.sessions.length === 0 ? (
            <Card className="py-10 text-center text-sm text-slate-500">এই মাসে কোনো সেশন নেই</Card>
          ) : (
            <div data-testid="matrix" className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
              <table className="w-max min-w-full border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-50 text-xs text-slate-600">
                    {groupLevel !== "ALL" && <th className="sticky left-0 z-10 border border-slate-200 bg-slate-50 px-2 py-2">{groupLabelHeader(groupLevel)}</th>}
                    <th className="border border-slate-200 px-2 py-2 text-left">{label}দের নাম</th>
                    {data.sessions.map((s) => (
                      <th key={s.id} className="max-w-28 border border-slate-200 px-2 py-2 font-medium">
                        <Link href={`${ledgerPath(ledger)}/sessions/${s.id}`} className="hover:text-brand-700 hover:underline">
                          {s.programmeName}
                        </Link>
                        {s.title && <div className="text-[10px] font-normal text-slate-500">{s.title}</div>}
                      </th>
                    ))}
                    <th className="border border-slate-200 px-2 py-2">উপস্থিত</th>
                    <th className="border border-slate-200 px-2 py-2">লেট</th>
                    <th className="border border-slate-200 px-2 py-2">ছুটি</th>
                    <th className="border border-slate-200 px-2 py-2">অনুপ.</th>
                  </tr>
                  <tr className="text-xs">
                    <td colSpan={groupLevel !== "ALL" ? 2 : 1} className="border border-slate-200 px-2 py-1 text-right text-slate-600">
                      প্রোগ্রামের তারিখঃ
                    </td>
                    {data.sessions.map((s) => (
                      <td key={s.id} className="border border-slate-200 px-2 py-1 text-center">
                        {toBnDigits(`${s.heldOn.slice(8)}/${s.heldOn.slice(5, 7)}`)}
                      </td>
                    ))}
                    <td colSpan={4} className="border border-slate-200" />
                  </tr>
                  <tr className="text-xs font-semibold">
                    <td colSpan={groupLevel !== "ALL" ? 2 : 1} className="border border-slate-200 px-2 py-1 text-right text-slate-600">
                      মোট উপস্থিতিঃ
                    </td>
                    {data.sessionTotals.map((t, i) => (
                      <td key={data.sessions[i]!.id} className="border border-slate-200 px-2 py-1 text-center" data-testid="session-total">
                        {data.sessions[i]!.future ? "—" : `${toBnDigits(t.present)}/${toBnDigits(t.total)}`}
                      </td>
                    ))}
                    <td colSpan={4} className="border border-slate-200" />
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g) => (
                    <Fragment key={g.key}>
                      {g.rows.map((r, i) => {
                        serial++;
                        return (
                          <tr key={r.personId} className="hover:bg-slate-50/60">
                            {groupLevel !== "ALL" && i === 0 && (
                              <td rowSpan={g.rows.length} className="sticky left-0 z-10 border border-slate-200 bg-white px-2 py-1 text-center text-xs font-semibold">
                                {g.label}
                                <div className="font-normal text-slate-500">({toBnDigits(g.rows.length)})</div>
                              </td>
                            )}
                            <td className="border border-slate-200 px-2 py-1 whitespace-nowrap">
                              <span className="mr-1 text-slate-400">{toBnDigits(serial)}.</span>
                              {r.name}
                            </td>
                            {r.cells.map((c, j) => (
                              <td key={data.sessions[j]!.id} className="border border-slate-200 p-0.5 text-center">
                                <CellView c={c} />
                              </td>
                            ))}
                            <td className="border border-slate-200 px-2 text-center font-semibold">
                              {toBnDigits(r.totals.present)}/{toBnDigits(r.totals.total)}
                            </td>
                            <td className="border border-slate-200 px-2 text-center">{toBnDigits(r.totals.late)}</td>
                            <td className="border border-slate-200 px-2 text-center">{toBnDigits(r.totals.leave)}</td>
                            <td className="border border-slate-200 px-2 text-center">{toBnDigits(r.totals.absent)}</td>
                          </tr>
                        );
                      })}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function CellView({ c }: { c: Cell }) {
  if (c === null) return <span className="text-slate-300">—</span>;
  if (c === "F") return <span className="text-slate-300"> </span>;
  if (c === "U") return <span className="inline-block w-7 rounded bg-slate-100 text-slate-400">·</span>;
  return <span className={cn("inline-block w-7 rounded text-xs leading-6 font-semibold", STATUS_STYLE[c].cell)}>{STATUS_SHORT[c]}</span>;
}
