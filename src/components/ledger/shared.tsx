"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { LEVEL_LABEL, type LedgerKey, LEDGER_SLUG, type OrgLevelKey } from "@/lib/org-levels";
import { Badge, Select } from "@/components/ui";
import { toBnDigits } from "@/lib/bn";

export type UnitOption = { id: string; parentId: string | null; level: OrgLevelKey; name: string; ledgerType?: LedgerKey | null; path: string; depth: number; count: number };

/**
 * Units a person of this ledger can be placed in: the ledger's own units when it has
 * any (the flat "ইউনিট" model), otherwise every unit as before (root / older tree).
 */
export function assignableUnits(units: UnitOption[]): UnitOption[] {
  const own = units.filter((u) => u.ledgerType);
  return own.length ? own : units;
}

export type Member = {
  id: string;
  personId: string;
  code: string;
  name: string;
  mobile: string | null;
  department: string | null;
  series: string | null;
  ledgerType: LedgerKey;
  joiningDate: string;
  leftDate: string | null;
  status: "ACTIVE" | "INACTIVE" | "PROMOTED";
  statusReason: string | null;
  unitId: string;
  unitName: string;
  unitPath: string;
  unitLevel: OrgLevelKey;
};

export type DuplicateCandidate = {
  personId: string;
  memberId: string | null;
  code: string;
  name: string;
  mobile: string | null;
  ledgerType: LedgerKey | null;
  status: Member["status"] | null;
  unitPath: string | null;
  reasons: ("MOBILE" | "NAME_UNIT")[];
};

export const STATUS_LABEL: Record<Member["status"], string> = { ACTIVE: "সক্রিয়", INACTIVE: "নিষ্ক্রিয়", PROMOTED: "স্তর পরিবর্তিত" };
export const STATUS_TONE: Record<Member["status"], "brand" | "rose" | "sky"> = { ACTIVE: "brand", INACTIVE: "rose", PROMOTED: "sky" };

export function StatusBadge({ status }: { status: Member["status"] }) {
  return <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>;
}

export const ledgerApi = (ledger: LedgerKey) => `/api/ledgers/${LEDGER_SLUG[ledger]}`;
export const ledgerPath = (ledger: LedgerKey) => `/ledger/${LEDGER_SLUG[ledger]}`;

export function useUnits(ledger: LedgerKey) {
  const [units, setUnits] = useState<UnitOption[] | null>(null);
  const reload = useCallback(async () => {
    const r = await api<{ units: UnitOption[] }>(`${ledgerApi(ledger)}/units`);
    setUnits(r.units);
  }, [ledger]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { units, reload };
}

export function UnitSelect({
  units,
  value,
  onChange,
  id,
  placeholder = "— ইউনিট নির্বাচন করুন —",
  level,
  invalid,
}: {
  units: UnitOption[];
  value: string;
  onChange: (v: string) => void;
  id?: string;
  placeholder?: string;
  level?: OrgLevelKey | "";
  invalid?: boolean;
}) {
  const shown = level ? units.filter((u) => u.level === level) : assignableUnits(units);
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={invalid || undefined} className={invalid ? "border-rose-400" : ""}>
      <option value="">{placeholder}</option>
      {shown.map((u) => (
        <option key={u.id} value={u.id}>
          {u.ledgerType ? u.name : level ? u.path : `${" ".repeat(u.depth)}${u.name} (${LEVEL_LABEL[u.level]})`}
        </option>
      ))}
    </Select>
  );
}

export function DuplicateList({ candidates }: { candidates: DuplicateCandidate[] }) {
  return (
    <ul className="space-y-1.5">
      {candidates.map((c) => (
        <li key={c.personId} className="rounded-md bg-white/70 px-2 py-1.5 text-xs">
          <span className="font-medium">{c.name}</span> <span className="text-slate-500">({c.code})</span>
          {c.unitPath && <span className="text-slate-600"> · {c.unitPath}</span>}
          {c.mobile && <span className="text-slate-600"> · {c.mobile}</span>}
          {c.status && <span className="text-slate-600"> · {STATUS_LABEL[c.status]}</span>}
          <span className="ml-1 text-amber-800">
            [{c.reasons.map((r) => (r === "MOBILE" ? "একই মোবাইল" : "একই নাম ও ইউনিট")).join(", ")}]
          </span>
        </li>
      ))}
    </ul>
  );
}

export function countLabel(n: number, unit = "জন") {
  return `${toBnDigits(n)} ${unit}`;
}
