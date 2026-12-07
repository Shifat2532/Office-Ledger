"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRightLeft, Pencil, RotateCcw, TrendingUp, UserX } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { formatBnDate } from "@/lib/dates";
import { toBnDigits } from "@/lib/bn";
import { LEDGER_LABEL, type LedgerKey, type OrgLevelKey } from "@/lib/org-levels";
import { Alert, Badge, Button, Card, Spinner } from "@/components/ui";
import { ledgerPath, StatusBadge, useUnits, type Member } from "@/components/ledger/shared";
import { ChangeLedgerDialog, DeactivateDialog, MemberFormDialog, ReactivateDialog, TransferDialog } from "@/components/ledger/member-dialogs";

type History = {
  person: { id: string; code: string; name: string; mobile: string | null; department: string | null; series: string | null };
  current: Member;
  memberships: {
    id: string;
    ledgerType: LedgerKey;
    joiningDate: string;
    leftDate: string | null;
    status: Member["status"];
    statusReason: string | null;
    attendanceCount: number;
    assignments: { id: string; unitId: string; unitPath: string; from: string; to: string | null }[];
  }[];
};

type D = "edit" | "transfer" | "deactivate" | "reactivate" | "ledger" | null;

export function MemberDetail({ ledger, id, scopeLevel }: { ledger: LedgerKey; id: string; scopeLevel: OrgLevelKey }) {
  const router = useRouter();
  const { units } = useUnits(ledger);
  const [h, setH] = useState<History | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<D>(null);

  const load = useCallback(async () => {
    try {
      setH(await api<History>(`/api/members/${id}/history`));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "তথ্য লোড করা যায়নি");
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <Alert>{error}</Alert>;
  if (!h) return <Spinner />;
  const m = h.current;
  const goTo = (next: Member) => {
    setDialog(null);
    router.push(`${ledgerPath(next.ledgerType)}/members/${next.id}`);
  };
  const refresh = () => {
    setDialog(null);
    void load();
  };

  return (
    <div className="space-y-4">
      <Link href={`${ledgerPath(ledger)}/members`} className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-brand-700">
        <ArrowLeft className="size-4" /> {LEDGER_LABEL[ledger]} তালিকা
      </Link>

      <Card className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-semibold">{h.person.name}</h1>
              <StatusBadge status={m.status} />
              <Badge tone="slate">{LEDGER_LABEL[m.ledgerType]}</Badge>
            </div>
            <p className="mt-1 text-sm text-slate-500">
              স্থায়ী আইডি: <span className="font-mono font-medium text-slate-800">{h.person.code}</span>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {m.status === "ACTIVE" ? (
              <>
                <Button size="sm" variant="outline" onClick={() => setDialog("edit")}>
                  <Pencil className="size-4" /> সম্পাদনা
                </Button>
                <Button size="sm" variant="outline" onClick={() => setDialog("transfer")} disabled={!units}>
                  <ArrowRightLeft className="size-4" /> ইউনিট পরিবর্তন
                </Button>
                {scopeLevel !== "WARD" && scopeLevel !== "UPOSHAKHA" && (
                  <Button size="sm" variant="outline" onClick={() => setDialog("ledger")} disabled={!units}>
                    <TrendingUp className="size-4" /> স্তর পরিবর্তন
                  </Button>
                )}
                <Button size="sm" variant="outline" className="text-rose-700" onClick={() => setDialog("deactivate")}>
                  <UserX className="size-4" /> নিষ্ক্রিয়
                </Button>
              </>
            ) : m.status === "INACTIVE" && !h.memberships.some((x) => x.status === "ACTIVE") ? (
              <Button size="sm" onClick={() => setDialog("reactivate")} disabled={!units}>
                <RotateCcw className="size-4" /> পুনরায় সক্রিয়
              </Button>
            ) : null}
          </div>
        </div>
        <dl className="mt-5 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <Info label="ইউনিট" value={m.unitPath} />
          <Info label="যোগদানের তারিখ" value={formatBnDate(m.joiningDate)} />
          {/* Older records may still carry these; new entries only have name + unit. */}
          {h.person.mobile && <Info label="মোবাইল" value={h.person.mobile} />}
          {h.person.department && <Info label="Department" value={h.person.department} />}
          {h.person.series && <Info label="Series" value={h.person.series} />}
          {m.leftDate && <Info label="শেষ দিন" value={`${formatBnDate(m.leftDate)}${m.statusReason ? ` (${m.statusReason})` : ""}`} />}
        </dl>
      </Card>

      <Card className="p-5">
        <h2 className="mb-4 text-base font-semibold">সম্পূর্ণ ইতিহাস</h2>
        <ol className="relative space-y-5 border-l-2 border-slate-200 pl-5">
          {[...h.memberships].reverse().map((ms) => (
            <li key={ms.id} className="relative">
              <span className="absolute top-1.5 -left-[27px] size-3 rounded-full border-2 border-white bg-brand-600 ring-2 ring-brand-100" />
              <div className="flex flex-wrap items-center gap-2">
                <Link href={`${ledgerPath(ms.ledgerType)}/members/${ms.id}`} className="font-medium hover:text-brand-700">
                  {LEDGER_LABEL[ms.ledgerType]}
                </Link>
                <StatusBadge status={ms.status} />
                <span className="text-sm text-slate-500">
                  {formatBnDate(ms.joiningDate)} — {ms.leftDate ? formatBnDate(ms.leftDate) : "বর্তমান"}
                </span>
                <span className="text-xs text-slate-400">উপস্থিতির রেকর্ড: {toBnDigits(ms.attendanceCount)}</span>
              </div>
              {ms.statusReason && <p className="text-xs text-slate-500">কারণ: {ms.statusReason}</p>}
              <ul className="mt-2 space-y-1">
                {[...ms.assignments].reverse().map((a) => (
                  <li key={a.id} className="rounded-md bg-slate-50 px-3 py-1.5 text-sm">
                    <span className="text-slate-800">{a.unitPath}</span>
                    <span className="ml-2 text-xs text-slate-500">
                      {formatBnDate(a.from)} — {a.to ? formatBnDate(a.to) : "বর্তমান"}
                    </span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      </Card>

      {units && dialog === "edit" && <MemberFormDialog ledger={ledger} units={units} member={m} onClose={() => setDialog(null)} onSaved={refresh} />}
      {units && dialog === "transfer" && <TransferDialog units={units} memberIds={[m.id]} title="ইউনিট পরিবর্তন" onClose={() => setDialog(null)} onDone={refresh} />}
      {dialog === "deactivate" && <DeactivateDialog memberIds={[m.id]} title={`${m.name} নিষ্ক্রিয় করুন`} onClose={() => setDialog(null)} onDone={refresh} />}
      {units && dialog === "reactivate" && <ReactivateDialog member={m} units={units} onClose={() => setDialog(null)} onDone={goTo} />}
      {units && dialog === "ledger" && <ChangeLedgerDialog member={m} units={units} scopeLevel={scopeLevel} onClose={() => setDialog(null)} onDone={goTo} />}
    </div>
  );
}

function Info({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="font-medium break-words text-slate-900">{value || "—"}</dd>
    </div>
  );
}
