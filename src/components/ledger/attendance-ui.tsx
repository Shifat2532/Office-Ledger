"use client";

import { cn } from "@/lib/cn";
import { toBnDigits } from "@/lib/bn";
import { LEVEL_LABEL, type OrgLevelKey } from "@/lib/org-levels";

export type Status = "PRESENT" | "LATE" | "LEAVE" | "ABSENT";
export const STATUS_ORDER: Status[] = ["PRESENT", "LEAVE", "ABSENT", "LATE"]; // as specified: P, ছুটি, অনুপস্থিত, লেট
export const STATUS_TEXT: Record<Status, string> = { PRESENT: "P", LEAVE: "ছুটি", ABSENT: "অনুপস্থিত", LATE: "লেট" };
export const STATUS_SHORT: Record<Status, string> = { PRESENT: "P", LEAVE: "ছু", ABSENT: "অ", LATE: "লে" };
export const STATUS_FULL: Record<Status, string> = { PRESENT: "উপস্থিত", LEAVE: "ছুটিতে", ABSENT: "ছুটি ছাড়া অনুপস্থিত", LATE: "দেরিতে উপস্থিত" };

export const STATUS_STYLE: Record<Status, { on: string; off: string; cell: string }> = {
  PRESENT: { on: "bg-emerald-600 text-white border-emerald-600", off: "text-emerald-700 border-emerald-200 hover:bg-emerald-50", cell: "bg-emerald-50 text-emerald-800" },
  LEAVE: { on: "bg-sky-600 text-white border-sky-600", off: "text-sky-700 border-sky-200 hover:bg-sky-50", cell: "bg-sky-50 text-sky-800" },
  ABSENT: { on: "bg-rose-600 text-white border-rose-600", off: "text-rose-700 border-rose-200 hover:bg-rose-50", cell: "bg-rose-50 text-rose-800" },
  LATE: { on: "bg-amber-500 text-white border-amber-500", off: "text-amber-700 border-amber-200 hover:bg-amber-50", cell: "bg-amber-50 text-amber-800" },
};

export type Counts = { total: number; present: number; late: number; leave: number; absent: number; unmarked: number };

export function SummaryCards({ c, totalLabel }: { c: Counts; totalLabel: string }) {
  const items: [string, number, string][] = [
    [totalLabel, c.total, "text-slate-900"],
    ["উপস্থিত (লেটসহ)", c.present, "text-emerald-700"],
    ["লেট", c.late, "text-amber-700"],
    ["ছুটি", c.leave, "text-sky-700"],
    ["ছুটি ছাড়া অনুপস্থিত", c.absent, "text-rose-700"],
    ["এখনো নেওয়া হয়নি", c.unmarked, "text-slate-500"],
  ];
  return (
    <div className="grid grid-cols-3 gap-2 lg:grid-cols-6" data-testid="summary">
      {items.map(([l, n, tone]) => (
        <div key={l} className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 shadow-sm">
          <p className="text-[11px] leading-tight text-slate-500">{l}</p>
          <p className={cn("text-xl font-semibold", tone)} data-label={l}>
            {toBnDigits(n)}
          </p>
        </div>
      ))}
    </div>
  );
}

export type UnitInfo = { id: string; parentId: string | null; name: string; level: OrgLevelKey; path: string; depth: number; archived: boolean };

/** Group key for a row's unit at a chosen level ("" = the unit itself, "ALL" = one group). */
export function groupUnit(unitId: string, level: OrgLevelKey | "" | "ALL", byId: Map<string, UnitInfo>): string {
  if (level === "ALL") return "ALL";
  if (!level) return unitId;
  let cur = byId.get(unitId);
  const chain: UnitInfo[] = [];
  while (cur) {
    chain.push(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return chain.find((u) => u.level === level)?.id ?? unitId;
}

export function groupLabelHeader(level: OrgLevelKey | "" | "ALL") {
  return level === "" ? "ইউনিট" : level === "ALL" ? "" : LEVEL_LABEL[level];
}

export function Legend() {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
      {STATUS_ORDER.map((s) => (
        <span key={s} className="inline-flex items-center gap-1">
          <span className={cn("rounded px-1.5 font-semibold", STATUS_STYLE[s].cell)}>{STATUS_SHORT[s]}</span> {STATUS_FULL[s]}
        </span>
      ))}
      <span className="inline-flex items-center gap-1">
        <span className="rounded bg-slate-100 px-1.5 font-semibold text-slate-500">·</span> এখনো নেওয়া হয়নি
      </span>
      <span className="inline-flex items-center gap-1">
        <span className="px-1.5 text-slate-400">—</span> প্রযোজ্য নয় (যোগদানের আগে/অন্য ইউনিট)
      </span>
    </div>
  );
}
