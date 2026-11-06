"use client";

import Link from "next/link";
import { useMemo } from "react";
import { Users } from "lucide-react";
import { toBnDigits } from "@/lib/bn";
import { LEDGER_LABEL, LEVEL_LABEL, type LedgerKey } from "@/lib/org-levels";
import { Badge, Card, Spinner } from "@/components/ui";
import { ledgerPath, useUnits } from "@/components/ledger/shared";

export function ByUnit({ ledger }: { ledger: LedgerKey }) {
  const { units } = useUnits(ledger);
  const totals = useMemo(() => {
    const t = new Map<string, number>();
    if (!units) return t;
    for (const u of [...units].reverse()) {
      const own = (t.get(u.id) ?? 0) + u.count;
      t.set(u.id, own);
      if (u.parentId) t.set(u.parentId, (t.get(u.parentId) ?? 0) + own);
    }
    return t;
  }, [units]);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">সাংগঠনিক স্তরভিত্তিক তালিকা</h1>
        <p className="text-sm text-slate-500">প্রতিটি ইউনিটে সক্রিয় {LEDGER_LABEL[ledger]} (সরাসরি / অধীনস্থসহ মোট)। ইউনিটে ক্লিক করে তালিকা দেখুন।</p>
      </div>
      <Card className="p-2">
        {!units ? (
          <Spinner />
        ) : (
          <ul>
            {units.map((u) => (
              <li key={u.id}>
                <Link
                  href={`${ledgerPath(ledger)}/members?unitId=${u.id}`}
                  className="flex items-center gap-2 rounded-lg px-2 py-2 hover:bg-slate-50"
                  style={{ paddingLeft: `${u.depth * 1.25 + 0.5}rem` }}
                >
                  <Badge tone={u.level === "SHAKHA" ? "brand" : u.level === "THANA" ? "sky" : u.level === "WARD" ? "amber" : "slate"}>{LEVEL_LABEL[u.level]}</Badge>
                  <span className="min-w-0 flex-1 text-sm font-medium break-words">{u.name}</span>
                  <span className="flex items-center gap-1 text-xs text-slate-500" title="সরাসরি">
                    <Users className="size-3.5" /> {toBnDigits(u.count)}
                  </span>
                  <span className="w-16 text-right text-xs font-semibold text-slate-700" title="অধীনস্থসহ মোট">
                    মোট {toBnDigits(totals.get(u.id) ?? 0)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
