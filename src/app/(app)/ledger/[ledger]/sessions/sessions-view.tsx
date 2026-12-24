"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { CalendarPlus, ClipboardCheck, Lock, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { BN_MONTHS, toBnDigits } from "@/lib/bn";
import { addDaysISO, formatBnDate, todayISO } from "@/lib/dates";
import { LEDGER_LABEL, type LedgerKey } from "@/lib/org-levels";
import { Alert, Badge, Button, Card, Field, Input, Modal, Select, Spinner, DateInput } from "@/components/ui";
import { ledgerApi, ledgerPath, UnitSelect, useUnits } from "@/components/ledger/shared";
import { PeriodSelector, type ProgrammeOption } from "@/components/ledger/period-selector";

type Session = {
  id: string;
  programmeId: string;
  programmeName: string;
  programmeNameAtCreation: string;
  programmeStatus: string;
  heldOn: string;
  orgUnitId: string;
  unitPath: string;
  title: string | null;
  counts: { present: number; late: number; leave: number; absent: number; recorded: number };
  locked: boolean;
  canManage: boolean;
  canDelete: boolean;
};
type Periods = { current: { year: number; month: number }; years: number[]; lockBoundary: string };
type SessionList = { year: number; month: number; locked: boolean; lockBoundary: string; sessions: Session[] };

const pad = (n: number) => String(n).padStart(2, "0");

export function SessionsView({ ledger }: { ledger: LedgerKey }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const { units } = useUnits(ledger);
  const [periods, setPeriods] = useState<Periods | null>(null);
  const [programmes, setProgrammes] = useState<(ProgrammeOption & { status: ProgrammeOption["status"] })[]>([]);
  const [data, setData] = useState<SessionList | null>(null);
  const [dialog, setDialog] = useState<{ kind: "new" } | { kind: "edit"; session: Session } | { kind: "delete"; session: Session } | null>(null);

  useEffect(() => {
    void Promise.all([
      api<Periods>(`${ledgerApi(ledger)}/periods`).then(setPeriods),
      api<{ programmes: ProgrammeOption[] }>(`${ledgerApi(ledger)}/programmes?status=ALL`).then((r) => setProgrammes(r.programmes)),
    ]).catch((e) => toast.error(e instanceof ApiError ? e.message : "লোড করা যায়নি"));
  }, [ledger]);

  const year = Number(sp.get("year") ?? periods?.current.year ?? 0);
  const month = Number(sp.get("month") ?? periods?.current.month ?? 0);
  const programmeId = sp.get("programme") ?? "";

  const load = useCallback(async () => {
    if (!year || !month) return;
    try {
      setData(await api<SessionList>(`${ledgerApi(ledger)}/sessions?year=${year}&month=${month}${programmeId ? `&programmeId=${programmeId}` : ""}`));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "সেশন লোড করা যায়নি");
    }
  }, [ledger, year, month, programmeId]);
  useEffect(() => {
    void load();
  }, [load]);

  const setPeriod = (v: { year: number; month: number; programmeId: string }) => {
    const q = new URLSearchParams();
    q.set("year", String(v.year));
    q.set("month", String(v.month));
    if (v.programmeId) q.set("programme", v.programmeId);
    router.replace(`${pathname}?${q.toString()}`, { scroll: false });
  };

  const perProgramme = useMemo(() => {
    const m = new Map<string, { name: string; n: number }>();
    for (const s of data?.sessions ?? []) m.set(s.programmeId, { name: s.programmeName, n: (m.get(s.programmeId)?.n ?? 0) + 1 });
    return [...m.values()];
  }, [data]);

  const rootId = units?.find((u) => u.depth === 0)?.id;
  if (!periods) return <Spinner />;
  const activeProgrammes = programmes.filter((p) => p.status === "ACTIVE");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">আগের উপস্থিতি</h1>
          <p className="text-sm text-slate-500">মাস বেছে নিন। চলতি মাসের উপস্থিতি খুলে সংশোধন করা যায়; পুরোনো মাস শুধু দেখা যায়।</p>
        </div>
        <div className="flex gap-2">
        <Link
          href={`${ledgerPath(ledger)}/report?months=${year}-${String(month).padStart(2, "0")}${programmeId ? `&programme=${programmeId}` : ""}`}
          className="inline-flex h-10 items-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          মাসিক ভিউ
        </Link>
        <Button onClick={() => setDialog({ kind: "new" })} disabled={!units || !activeProgrammes.length || data?.locked}>
          <CalendarPlus className="size-4" /> নতুন সেশন
        </Button>
        </div>
      </div>

      <Card className="p-3">
        <PeriodSelector years={periods.years} year={year} month={month} programmeId={programmeId} programmes={programmes} onChange={setPeriod} />
      </Card>

      {!activeProgrammes.length && (
        <Alert tone="amber">
          কোনো সক্রিয় প্রোগ্রাম নেই।{" "}
          <Link href={`${ledgerPath(ledger)}/programmes`} className="font-medium underline">
            প্রোগ্রাম তালিকা
          </Link>{" "}
          থেকে প্রোগ্রাম যুক্ত করুন।
        </Alert>
      )}
      {data?.locked && (
        <Alert tone="amber">
          <span className="inline-flex items-center gap-1 font-medium">
            <Lock className="size-4" /> {BN_MONTHS[month - 1]} {toBnDigits(year)} লক করা
          </span>{" "}
          — পুরোনো মাসের সেশন ও উপস্থিতি পরিবর্তন করা যায় না; শুধু দেখা যাবে।
        </Alert>
      )}

      {!data ? (
        <Spinner />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-slate-600">
              {BN_MONTHS[month - 1]} {toBnDigits(year)}: মোট {toBnDigits(data.sessions.length)}টি সেশন
            </span>
            {perProgramme.map((p) => (
              <Badge key={p.name}>
                {p.name} × {toBnDigits(p.n)}
              </Badge>
            ))}
          </div>
          {data.sessions.length === 0 ? (
            <Card className="py-12 text-center text-sm text-slate-500">এই মাসে কোনো সেশন নেই</Card>
          ) : (
            <ul className="space-y-2">
              {data.sessions.map((s) => (
                <li key={s.id}>
                  <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
                    <div className="flex size-14 shrink-0 flex-col items-center justify-center rounded-lg bg-brand-50 text-brand-800">
                      <span className="text-lg leading-none font-semibold">{toBnDigits(Number(s.heldOn.slice(8)))}</span>
                      <span className="text-[11px]">{BN_MONTHS[Number(s.heldOn.slice(5, 7)) - 1]}</span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{s.programmeName}</span>
                        {s.title && <span className="text-slate-600">— {s.title}</span>}
                        {s.locked && <Badge tone="amber">লক</Badge>}
                        {!s.canManage && !s.locked && <Badge tone="sky">উপরের স্তর</Badge>}
                      </div>
                      {s.programmeNameAtCreation !== s.programmeName && (
                        <p className="text-xs text-slate-500">তৈরির সময়ের নাম: {s.programmeNameAtCreation}</p>
                      )}
                      <p className="text-xs text-slate-500">
                        {formatBnDate(s.heldOn)} · {s.unitPath}
                      </p>
                      <p className="text-xs text-slate-600">
                        {s.counts.recorded === 0
                          ? "উপস্থিতি এখনো নেওয়া হয়নি"
                          : `উপস্থিত ${toBnDigits(s.counts.present + s.counts.late)} (লেট ${toBnDigits(s.counts.late)}) · ছুটি ${toBnDigits(s.counts.leave)} · অনুপস্থিত ${toBnDigits(s.counts.absent)}`}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      <Link
                        href={
                          // Whole-ledger sessions open on the attendance page (with মন্তব্য);
                          // older per-unit sessions keep their own sheet.
                          s.orgUnitId === rootId
                            ? `${ledgerPath(ledger)}?programme=${s.programmeId}&date=${s.heldOn}`
                            : `${ledgerPath(ledger)}/sessions/${s.id}`
                        }
                        className="inline-flex h-8 items-center gap-2 rounded-lg bg-brand-700 px-3 text-sm font-medium text-white hover:bg-brand-800"
                        data-testid="open-session"
                      >
                        <ClipboardCheck className="size-4" /> {s.locked ? "দেখুন" : "খুলুন / সংশোধন"}
                      </Link>
                      {s.canManage && (
                        <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "edit", session: s })} aria-label="সেশন সম্পাদনা">
                          <Pencil className="size-4" />
                        </Button>
                      )}
                      {s.canDelete && (
                        <Button size="sm" variant="ghost" className="text-rose-600 hover:bg-rose-50" onClick={() => setDialog({ kind: "delete", session: s })} aria-label="সেশন মুছুন">
                          <Trash2 className="size-4" />
                        </Button>
                      )}
                    </div>
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {units && dialog?.kind === "new" && (
        <SessionForm
          ledger={ledger}
          units={units}
          programmes={activeProgrammes}
          defaultProgrammeId={activeProgrammes.some((p) => p.id === programmeId) ? programmeId : (activeProgrammes[0]?.id ?? "")}
          year={year}
          month={month}
          lockBoundary={periods.lockBoundary}
          onClose={() => setDialog(null)}
          onSaved={() => (setDialog(null), load())}
        />
      )}
      {units && dialog?.kind === "edit" && (
        <SessionForm
          ledger={ledger}
          units={units}
          programmes={activeProgrammes}
          session={dialog.session}
          year={year}
          month={month}
          lockBoundary={periods.lockBoundary}
          onClose={() => setDialog(null)}
          onSaved={() => (setDialog(null), load())}
        />
      )}
      {dialog?.kind === "delete" && (
        <Modal
          open
          onClose={() => setDialog(null)}
          title="সেশন মুছে ফেলুন"
          footer={
            <>
              <Button variant="outline" onClick={() => setDialog(null)}>
                বাতিল
              </Button>
              <Button
                variant="danger"
                onClick={async () => {
                  try {
                    await api(`/api/sessions/${dialog.session.id}`, { method: "DELETE" });
                    toast.success("সেশন মুছে ফেলা হয়েছে");
                  } catch (e) {
                    toast.error(e instanceof ApiError ? e.message : "মুছে ফেলা যায়নি");
                  }
                  setDialog(null);
                  void load();
                }}
              >
                মুছে ফেলুন
              </Button>
            </>
          }
        >
          <p className="text-sm text-slate-600">
            {formatBnDate(dialog.session.heldOn)} তারিখের &quot;{dialog.session.programmeName}&quot; সেশনটি মুছে ফেলা হবে। এতে কোনো উপস্থিতি নেওয়া হয়নি।
          </p>
        </Modal>
      )}
    </div>
  );
}

function SessionForm({
  ledger,
  units,
  programmes,
  session,
  defaultProgrammeId,
  year,
  month,
  lockBoundary,
  onClose,
  onSaved,
}: {
  ledger: LedgerKey;
  units: NonNullable<ReturnType<typeof useUnits>["units"]>;
  programmes: ProgrammeOption[];
  session?: Session;
  defaultProgrammeId?: string;
  year: number;
  month: number;
  lockBoundary: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const monthStart = `${year}-${pad(month)}-01`;
  const monthEnd = addDaysISO(month === 12 ? `${year + 1}-01-01` : `${year}-${pad(month + 1)}-01`, -1);
  const min = monthStart < lockBoundary ? lockBoundary : monthStart;
  const today = todayISO();
  const initialDate = session?.heldOn ?? (today >= min && today <= monthEnd ? today : min);
  const [programmeId, setProgrammeId] = useState(session?.programmeId ?? defaultProgrammeId ?? "");
  const [heldOn, setHeldOn] = useState(initialDate);
  const [orgUnitId, setUnit] = useState(session?.orgUnitId ?? units[0]?.id ?? "");
  const [title, setTitle] = useState(session?.title ?? "");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const hasAttendance = (session?.counts.recorded ?? 0) > 0;

  async function save() {
    setLoading(true);
    setError(null);
    try {
      if (session) {
        await api(`/api/sessions/${session.id}`, { method: "PATCH", body: { ...(hasAttendance ? {} : { heldOn, orgUnitId }), title: title || null } });
      } else {
        await api(`${ledgerApi(ledger)}/sessions`, { body: { programmeId, heldOn, orgUnitId, title: title || null } });
      }
      toast.success(session ? "সেশন সংশোধন হয়েছে" : "সেশন তৈরি হয়েছে");
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "সংরক্ষণ করা যায়নি");
      setLoading(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={session ? "সেশন সম্পাদনা" : `নতুন সেশন — ${LEDGER_LABEL[ledger]}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            বাতিল
          </Button>
          <Button onClick={save} loading={loading}>
            সংরক্ষণ
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {error && <Alert>{error}</Alert>}
        {!session && (
          <Field label="প্রোগ্রাম *" htmlFor="ss-prog">
            <Select id="ss-prog" value={programmeId} onChange={(e) => setProgrammeId(e.target.value)}>
              {programmes.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="তারিখ *" htmlFor="ss-date" hint={hasAttendance ? "উপস্থিতি নেওয়া হয়েছে, তাই তারিখ ও ইউনিট পরিবর্তন করা যায় না" : `${BN_MONTHS[month - 1]} মাসের মধ্যে`}>
          <DateInput id="ss-date" min={min} max={monthEnd} value={heldOn} disabled={hasAttendance} onChange={(e) => setHeldOn(e.target.value)} />
        </Field>
        <Field label="সাংগঠনিক ইউনিট (কাদের উপস্থিতি নেওয়া হবে)" htmlFor="ss-unit">
          <UnitSelect id="ss-unit" units={units} value={orgUnitId} onChange={setUnit} placeholder="— ইউনিট —" />
        </Field>
        <Field label="শিরোনাম / মন্তব্য (ঐচ্ছিক)" htmlFor="ss-title">
          <Input id="ss-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="যেমন: বিশেষ বৈঠক" />
        </Field>
      </div>
    </Modal>
  );
}
