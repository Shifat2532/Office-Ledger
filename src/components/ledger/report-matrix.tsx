"use client";

import Link from "next/link";
import { obedienceRate } from "@/lib/obedience";
import { Fragment, useMemo } from "react";
import { cn } from "@/lib/cn";
import { BN_MONTHS, toBnDigits } from "@/lib/bn";
import { commentText } from "@/lib/report-comments";
import { LEDGER_LABEL, LEVEL_LABEL, type LedgerKey, type OrgLevelKey } from "@/lib/org-levels";
import { Card, Select } from "@/components/ui";
import { ledgerPath } from "./shared";
import { DownloadLink } from "./download-link";
import { FileDown } from "lucide-react";
import { groupLabelHeader, groupUnit, StatusMark, type Counts, type Status, type UnitInfo } from "./attendance-ui";

export type MatrixCell = Status | "U" | "F" | null;
export type MatrixData = {
  accountName: string;
  periods: { year: number; month: number }[];
  locked: boolean;
  units: UnitInfo[];
  sessions: { id: string; programmeName: string; heldOn: string; year: number; month: number; title: string | null; unitName: string; future: boolean }[];
  rows: { personId: string; memberIds: string[]; code: string; name: string; unitId: string; cells: MatrixCell[]; totals: Counts; comments: { i: number; note: string }[] }[];
  sessionTotals: Counts[];
  summary: Counts & { workforce: number; sessions: number; notApplicable: number };
  pdf?: { allowed: boolean; estimatedPages: number; maxPages: number };
};

export type GroupLevel = OrgLevelKey | "" | "ALL";

export function GroupSelect({ units, value, onChange }: { units: UnitInfo[]; value: GroupLevel; onChange: (v: GroupLevel) => void }) {
  const levels = (["THANA", "WARD", "UPOSHAKHA"] as OrgLevelKey[]).filter((l) => units.some((u) => u.level === l));
  return (
    <Select aria-label="তালিকার ধরন" value={value} onChange={(e) => onChange(e.target.value as GroupLevel)}>
      <option value="">ইউনিটভিত্তিক তালিকা</option>
      {levels.map((l) => (
        <option key={l} value={l}>
          {LEVEL_LABEL[l]}ভিত্তিক তালিকা
        </option>
      ))}
      <option value="ALL">সকলের তালিকা</option>
    </Select>
  );
}

export function UnitFilterSelect({ units, value, onChange }: { units: UnitInfo[]; value: string; onChange: (v: string) => void }) {
  return (
    <Select aria-label="ইউনিট ফিল্টার" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">সকল ইউনিট</option>
      {units
        .filter((u) => !u.archived)
        .map((u) => (
          <option key={u.id} value={u.id}>
            {`${" ".repeat(u.depth)}${u.name} (${LEVEL_LABEL[u.level]})`}
          </option>
        ))}
    </Select>
  );
}

/*
 * Phones (< sm): the person's name stays visible while the session columns scroll
 * (sticky, wrapped at word boundaries); the group column scrolls away and is kept
 * narrow. From sm up the group column is the sticky one, as before.
 */
/** Per-person columns after the programmes ("মোট প্রোগ্রাম" = programmes that applied to the person). */
const rateText = (t: { present: number; leave: number; absent: number }) => {
  const r = obedienceRate(t);
  return r === null ? "—" : `${toBnDigits(r)}%`;
};

const TAIL = ["মোট প্রোগ্রাম", "উপস্থিত", "লেট", "ছুটি", "অনুপ.", "আনুগত্যের হার", "মন্তব্য"];
const GROUP_CELL = "max-w-28 border border-slate-200 px-2 sm:sticky sm:left-0 sm:z-10 sm:max-w-none";
const NAME_CELL = "sticky left-0 z-10 max-w-40 border border-slate-200 px-2 sm:static sm:max-w-none sm:whitespace-nowrap";

function CellView({ c }: { c: MatrixCell }) {
  if (c === null) return <span className="text-slate-300">—</span>;
  if (c === "F") return <span className="text-slate-300"> </span>;
  if (c === "U") return <span className="inline-block w-7 rounded bg-slate-100 text-slate-400">·</span>;
  return <StatusMark status={c} className="align-middle" />;
}

/** Person × session matrix laid out like the paper form. */
export function ReportMatrix({
  ledger,
  data,
  groupLevel,
  personHref,
}: {
  ledger: LedgerKey;
  data: MatrixData;
  groupLevel: GroupLevel;
  /** When given, each row ends with a download of that person's own report. */
  personHref?: (personId: string) => string;
}) {
  const label = LEDGER_LABEL[ledger];
  const tail = personHref ? [...TAIL, "রিপোর্ট"] : TAIL;
  const multi = data.periods.length > 1;
  const unitsById = useMemo(() => new Map(data.units.map((u) => [u.id, u])), [data]);
  const unitOrder = useMemo(() => new Map(data.units.map((u, i) => [u.id, i])), [data]);
  const groups = useMemo(() => {
    const map = new Map<string, MatrixData["rows"]>();
    for (const r of data.rows) {
      const g = groupUnit(r.unitId, groupLevel, unitsById);
      map.set(g, [...(map.get(g) ?? []), r]);
    }
    return [...map.entries()]
      .sort(([a], [b]) => (unitOrder.get(a) ?? -1) - (unitOrder.get(b) ?? -1))
      .map(([key, rows]) => ({ key, label: key === "ALL" ? "সকল" : (unitsById.get(key)?.name ?? "—"), rows }));
  }, [data, groupLevel, unitsById, unitOrder]);
  const monthSpans = useMemo(() => {
    const out: { key: string; label: string; n: number }[] = [];
    for (const s of data.sessions) {
      const key = `${s.year}-${s.month}`;
      const last = out[out.length - 1];
      if (last?.key === key) last.n++;
      else out.push({ key, label: `${BN_MONTHS[s.month - 1]} ${toBnDigits(s.year)}`, n: 1 });
    }
    return out;
  }, [data]);

  // A thick black line where a new month starts (multi-month reports).
  const newMonth = (i: number) => i > 0 && (data.sessions[i]!.month !== data.sessions[i - 1]!.month || data.sessions[i]!.year !== data.sessions[i - 1]!.year);
  const sep = (i: number) => (newMonth(i) ? "border-l-2 border-l-slate-900" : "");
  if (data.sessions.length === 0) return <Card className="py-10 text-center text-sm text-slate-500">নির্বাচিত সময়ে কোনো সেশন নেই</Card>;
  const hasGroup = groupLevel !== "ALL";
  const lead = hasGroup ? 2 : 1;
  const rs = multi ? 2 : 1;
  let serial = 0;
  return (
    <div data-testid="matrix" className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
      <table className="w-max min-w-full border-collapse text-sm">
        <thead>
          {multi && (
            <tr className="bg-slate-100 text-xs text-slate-700">
              {hasGroup && <th rowSpan={rs} className={cn(GROUP_CELL, "bg-slate-50 py-2")}>{groupLabelHeader(groupLevel)}</th>}
              <th rowSpan={rs} className={cn(NAME_CELL, "bg-slate-50 py-2 text-left")}>{label}দের নাম</th>
              {monthSpans.map((m, k) => (
                <th key={m.key} colSpan={m.n} className={cn("border border-slate-200 px-2 py-1", k > 0 && "border-l-2 border-l-slate-900")} data-testid="month-header">
                  {m.label}
                </th>
              ))}
              {tail.map((h) => (
                <th key={h} rowSpan={rs} className="min-w-14 border border-slate-200 bg-slate-50 px-2 py-2 whitespace-nowrap">
                  {h}
                </th>
              ))}
            </tr>
          )}
          <tr className="bg-slate-50 text-xs text-slate-600">
            {!multi && hasGroup && <th className={cn(GROUP_CELL, "bg-slate-50 py-2")}>{groupLabelHeader(groupLevel)}</th>}
            {!multi && <th className={cn(NAME_CELL, "bg-slate-50 py-2 text-left")}>{label}দের নাম</th>}
            {data.sessions.map((s, i) => (
              <th key={s.id} className={cn("max-w-28 border border-slate-200 px-2 py-2 font-medium", sep(i))} data-testid="programme-header">
                <Link href={`${ledgerPath(ledger)}/sessions/${s.id}`} className="hover:text-brand-700 hover:underline">
                  {s.programmeName}
                </Link>
                {s.title && <div className="text-[10px] font-normal text-slate-500">{s.title}</div>}
              </th>
            ))}
            {!multi &&
              tail.map((h) => (
                <th key={h} className="min-w-14 border border-slate-200 px-2 py-2 whitespace-nowrap">
                  {h}
                </th>
              ))}
          </tr>
          <tr className="text-xs">
            <td colSpan={lead} className="border border-slate-200 px-2 py-1 text-right text-slate-600">
              প্রোগ্রামের তারিখঃ
            </td>
            {data.sessions.map((s, i) => (
              <td key={s.id} className={cn("border border-slate-200 px-2 py-1 text-center", sep(i))} data-testid="session-date">
                {toBnDigits(`${s.heldOn.slice(8)}/${s.heldOn.slice(5, 7)}`)}
              </td>
            ))}
            <td colSpan={tail.length} className="border border-slate-200" />
          </tr>
          <tr className="text-xs font-semibold">
            <td colSpan={lead} className="border border-slate-200 px-2 py-1 text-right text-slate-600">
              মোট উপস্থিতিঃ
            </td>
            {data.sessionTotals.map((t, i) => (
              <td key={data.sessions[i]!.id} className={cn("border border-slate-200 px-2 py-1 text-center", sep(i))} data-testid="session-total">
                {data.sessions[i]!.future ? "—" : `${toBnDigits(t.present)}/${toBnDigits(t.total)}`}
              </td>
            ))}
            <td colSpan={tail.length} className="border border-slate-200" />
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <Fragment key={g.key}>
              {g.rows.map((r, i) => {
                serial++;
                return (
                  <tr key={r.personId} className="hover:bg-slate-50/60">
                    {hasGroup && i === 0 && (
                      <td rowSpan={g.rows.length} className={cn(GROUP_CELL, "bg-white py-1 text-center text-xs font-semibold")}>
                        {g.label}
                        <div className="font-normal text-slate-500">({toBnDigits(g.rows.length)})</div>
                      </td>
                    )}
                    <td className={cn(NAME_CELL, "bg-white py-1")}>
                      <span className="mr-1 text-slate-400">{toBnDigits(serial)}.</span>
                      {r.name}
                    </td>
                    {r.cells.map((c, j) => (
                      <td key={data.sessions[j]!.id} className={cn("border border-slate-200 p-0.5 text-center", sep(j))}>
                        <CellView c={c} />
                      </td>
                    ))}
                    <td className="border border-slate-200 px-2 text-center" data-testid="row-programmes">
                      {toBnDigits(r.totals.total)}
                    </td>
                    <td className="border border-slate-200 px-2 text-center font-semibold" data-testid="row-present">
                      {toBnDigits(r.totals.present)}
                    </td>
                    <td className="border border-slate-200 px-2 text-center">{toBnDigits(r.totals.late)}</td>
                    <td className="border border-slate-200 px-2 text-center">{toBnDigits(r.totals.leave)}</td>
                    <td className="border border-slate-200 px-2 text-center">{toBnDigits(r.totals.absent)}</td>
                    <td className="border border-slate-200 px-2 text-center font-semibold whitespace-nowrap" data-testid="row-rate">
                      {rateText(r.totals)}
                    </td>
                    <td className="max-w-64 min-w-32 border border-slate-200 px-2 py-1 text-xs whitespace-normal text-slate-700" data-testid="row-comment">
                      {commentText(data.sessions, r.comments)}
                    </td>
                    {personHref && (
                      <td className="border border-slate-200 px-1 text-center">
                        <DownloadLink
                          href={personHref(r.personId)}
                          label={`${r.name}-এর রিপোর্ট`}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium whitespace-nowrap text-brand-700 hover:bg-brand-50"
                          aria-label={`${r.name}-এর রিপোর্ট ডাউনলোড`}
                          data-testid="person-report"
                        >
                          <FileDown className="size-4" /> PDF
                        </DownloadLink>
                      </td>
                    )}
                  </tr>
                );
              })}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
