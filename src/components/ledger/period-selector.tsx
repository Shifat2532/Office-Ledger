"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { BN_MONTHS, toBnDigits } from "@/lib/bn";
import { Button, Select } from "@/components/ui";

export type ProgrammeOption = { id: string; name: string; status: "ACTIVE" | "INACTIVE" | "ARCHIVED" };

/**
 * Year / Month / Programme selector. Reused by attendance (Phase 4) and reports.
 * The parent owns the values (usually synced to the URL); defaults are the
 * current year and month.
 */
export function PeriodSelector({
  years,
  year,
  month,
  programmeId,
  programmes,
  onChange,
  allProgrammesLabel = "সকল প্রোগ্রাম",
}: {
  years: number[];
  year: number;
  month: number;
  programmeId: string;
  programmes: ProgrammeOption[];
  onChange: (v: { year: number; month: number; programmeId: string }) => void;
  allProgrammesLabel?: string;
}) {
  const shift = (d: number) => {
    let y = year;
    let m = month + d;
    if (m < 1) {
      m = 12;
      y--;
    }
    if (m > 12) {
      m = 1;
      y++;
    }
    if (!years.includes(y)) return;
    onChange({ year: y, month: m, programmeId });
  };
  const statusSuffix = (p: ProgrammeOption) => (p.status === "INACTIVE" ? " (নিষ্ক্রিয়)" : p.status === "ARCHIVED" ? " (আর্কাইভ)" : "");
  return (
    <div className="grid gap-2 sm:grid-cols-[auto_1fr_1fr_2fr]">
      <div className="flex gap-1">
        <Button variant="outline" size="md" className="px-2.5" onClick={() => shift(-1)} aria-label="আগের মাস">
          <ChevronLeft className="size-4" />
        </Button>
        <Button variant="outline" size="md" className="px-2.5" onClick={() => shift(1)} aria-label="পরের মাস">
          <ChevronRight className="size-4" />
        </Button>
      </div>
      <Select aria-label="বছর" value={year} onChange={(e) => onChange({ year: Number(e.target.value), month, programmeId })}>
        {years.map((y) => (
          <option key={y} value={y}>
            {toBnDigits(y)}
          </option>
        ))}
      </Select>
      <Select aria-label="মাস" value={month} onChange={(e) => onChange({ year, month: Number(e.target.value), programmeId })}>
        {BN_MONTHS.map((m, i) => (
          <option key={m} value={i + 1}>
            {m}
          </option>
        ))}
      </Select>
      <Select aria-label="প্রোগ্রাম" value={programmeId} onChange={(e) => onChange({ year, month, programmeId: e.target.value })}>
        <option value="">{allProgrammesLabel}</option>
        {programmes.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
            {statusSuffix(p)}
          </option>
        ))}
      </Select>
    </div>
  );
}
