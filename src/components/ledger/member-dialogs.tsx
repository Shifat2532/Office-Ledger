"use client";

import { useState } from "react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { todayISO } from "@/lib/dates";
import { toBnDigits } from "@/lib/bn";
import { LEDGER_LABEL, ledgersForLevel, type LedgerKey, type OrgLevelKey } from "@/lib/org-levels";
import { Alert, Button, Field, Input, Modal, Select } from "@/components/ui";
import { DuplicateList, ledgerApi, UnitSelect, type DuplicateCandidate, type Member, type UnitOption } from "./shared";

function useSubmit() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const run = async <T,>(fn: () => Promise<T>, onError?: (e: ApiError) => boolean): Promise<T | undefined> => {
    setLoading(true);
    setError(null);
    setFields({});
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ApiError) {
        if (onError?.(e)) return undefined;
        setError(e.message);
        setFields(e.fields);
      } else setError("সম্পন্ন করা যায়নি");
      return undefined;
    } finally {
      setLoading(false);
    }
  };
  return { loading, error, fields, run, setError };
}

const CancelBtn = ({ onClose }: { onClose: () => void }) => (
  <Button variant="outline" onClick={onClose}>
    বাতিল
  </Button>
);

/** Add or edit one member. Shows duplicate candidates and lets the user override. */
export function MemberFormDialog({
  ledger,
  units,
  member,
  defaultUnitId,
  onClose,
  onSaved,
}: {
  ledger: LedgerKey;
  units: UnitOption[];
  member?: Member;
  defaultUnitId?: string;
  onClose: () => void;
  onSaved: (m: Member) => void;
}) {
  const [form, setForm] = useState({
    orgUnitId: member?.unitId ?? defaultUnitId ?? "",
    name: member?.name ?? "",
    mobile: member?.mobile ?? "",
    department: member?.department ?? "",
    series: member?.series ?? "",
    joiningDate: member?.joiningDate ?? todayISO(),
  });
  const [dups, setDups] = useState<DuplicateCandidate[] | null>(null);
  const s = useSubmit();
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  async function save(allowDuplicate = false) {
    const body = {
      ...form,
      mobile: form.mobile || null,
      department: form.department || null,
      series: form.series || null,
      allowDuplicate,
    };
    const saved = await s.run(
      () =>
        member
          ? api<Member>(`/api/members/${member.id}`, { method: "PATCH", body: { ...body, orgUnitId: undefined } })
          : api<Member>(`${ledgerApi(ledger)}/members`, { body }),
      (e) => {
        if (e.code === "DUPLICATE") {
          setDups((e.details as { candidates: DuplicateCandidate[] }).candidates);
          return true;
        }
        return false;
      },
    );
    if (saved) {
      toast.success(member ? "তথ্য সংশোধন হয়েছে" : `${saved.name} (${saved.code}) যুক্ত হয়েছে`);
      onSaved(saved);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={member ? `সম্পাদনা: ${member.name}` : `নতুন ${LEDGER_LABEL[ledger]} যুক্ত করুন`}
      footer={
        dups ? (
          <>
            <Button variant="outline" onClick={() => setDups(null)}>
              ফিরে যান
            </Button>
            <Button variant="danger" onClick={() => save(true)} loading={s.loading}>
              তবুও সংরক্ষণ করুন
            </Button>
          </>
        ) : (
          <>
            <CancelBtn onClose={onClose} />
            <Button onClick={() => save(false)} loading={s.loading}>
              সংরক্ষণ
            </Button>
          </>
        )
      }
    >
      {dups ? (
        <div className="space-y-3">
          <Alert tone="amber">
            <p className="mb-2 font-medium">সম্ভাব্য ডুপ্লিকেট পাওয়া গেছে। একই ব্যক্তি হলে নতুন করে যুক্ত করবেন না।</p>
            <DuplicateList candidates={dups} />
          </Alert>
        </div>
      ) : (
        <div className="space-y-4">
          {s.error && <Alert>{s.error}</Alert>}
          {!member && (
            <Field label="সাংগঠনিক ইউনিট *" htmlFor="mf-unit" error={s.fields.orgUnitId}>
              <UnitSelect id="mf-unit" units={units} value={form.orgUnitId} onChange={(v) => setForm({ ...form, orgUnitId: v })} invalid={!!s.fields.orgUnitId} />
            </Field>
          )}
          <Field label="নাম *" htmlFor="mf-name" error={s.fields.name}>
            <Input id="mf-name" value={form.name} onChange={set("name")} invalid={!!s.fields.name} autoFocus />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="মোবাইল" htmlFor="mf-mobile" error={s.fields.mobile}>
              <Input id="mf-mobile" inputMode="tel" value={form.mobile} onChange={set("mobile")} invalid={!!s.fields.mobile} />
            </Field>
            <Field label="যোগদানের তারিখ *" htmlFor="mf-join" error={s.fields.joiningDate}>
              <Input id="mf-join" type="date" max={todayISO()} value={form.joiningDate} onChange={set("joiningDate")} invalid={!!s.fields.joiningDate} />
            </Field>
            <Field label="Department" htmlFor="mf-dept">
              <Input id="mf-dept" value={form.department} onChange={set("department")} />
            </Field>
            <Field label="Series" htmlFor="mf-series">
              <Input id="mf-series" value={form.series} onChange={set("series")} />
            </Field>
          </div>
          {member && <p className="text-xs text-slate-500">ইউনিট পরিবর্তনের জন্য &quot;ইউনিট পরিবর্তন&quot; ব্যবহার করুন — এতে কার্যকর তারিখসহ ইতিহাস থাকে।</p>}
        </div>
      )}
    </Modal>
  );
}

export function TransferDialog({
  units,
  memberIds,
  title,
  onClose,
  onDone,
}: {
  units: UnitOption[];
  memberIds: string[];
  title: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [orgUnitId, setUnit] = useState("");
  const [effectiveDate, setDate] = useState(todayISO());
  const s = useSubmit();
  async function save() {
    const r = await s.run(() =>
      memberIds.length === 1
        ? api(`/api/members/${memberIds[0]}/transfer`, { body: { orgUnitId, effectiveDate } })
        : api(`/api/members/bulk/transfer`, { body: { memberIds, orgUnitId, effectiveDate } }),
    );
    if (r !== undefined) {
      toast.success("ইউনিট পরিবর্তন সম্পন্ন হয়েছে");
      onDone();
    }
  }
  return (
    <Modal open onClose={onClose} title={title} footer={<><CancelBtn onClose={onClose} /><Button onClick={save} loading={s.loading}>পরিবর্তন করুন</Button></>}>
      <div className="space-y-4">
        {s.error && <Alert>{s.error}</Alert>}
        <Field label="নতুন সাংগঠনিক ইউনিট *" htmlFor="tr-unit" error={s.fields.orgUnitId}>
          <UnitSelect id="tr-unit" units={units} value={orgUnitId} onChange={setUnit} />
        </Field>
        <Field label="কার্যকর তারিখ *" htmlFor="tr-date" error={s.fields.effectiveDate} hint="এই তারিখ থেকে নতুন ইউনিটে গণ্য হবে; আগের সময়ের ইতিহাস আগের ইউনিটেই থাকবে।">
          <Input id="tr-date" type="date" max={todayISO()} value={effectiveDate} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

export function DeactivateDialog({ memberIds, title, onClose, onDone }: { memberIds: string[]; title: string; onClose: () => void; onDone: () => void }) {
  const [effectiveDate, setDate] = useState(todayISO());
  const [reason, setReason] = useState("");
  const s = useSubmit();
  async function save() {
    const body = { effectiveDate, reason: reason || null };
    const r = await s.run(() =>
      memberIds.length === 1
        ? api(`/api/members/${memberIds[0]}/deactivate`, { body })
        : api(`/api/members/bulk/deactivate`, { body: { ...body, memberIds } }),
    );
    if (r !== undefined) {
      toast.success("নিষ্ক্রিয় করা হয়েছে");
      onDone();
    }
  }
  return (
    <Modal open onClose={onClose} title={title} footer={<><CancelBtn onClose={onClose} /><Button variant="danger" onClick={save} loading={s.loading}>নিষ্ক্রিয় করুন</Button></>}>
      <div className="space-y-4">
        {s.error && <Alert>{s.error}</Alert>}
        <Field label="কার্যকর তারিখ *" htmlFor="de-date" hint="এই তারিখ থেকে আর তালিকা ও উপস্থিতিতে গণ্য হবে না। আগের সব রেকর্ড অক্ষত থাকবে।">
          <Input id="de-date" type="date" max={todayISO()} value={effectiveDate} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="কারণ (ঐচ্ছিক)" htmlFor="de-reason">
          <Input id="de-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

export function BulkEditDialog({ memberIds, onClose, onDone }: { memberIds: string[]; onClose: () => void; onDone: () => void }) {
  const [dept, setDept] = useState({ on: false, value: "" });
  const [series, setSeries] = useState({ on: false, value: "" });
  const s = useSubmit();
  async function save() {
    const set: Record<string, string | null> = {};
    if (dept.on) set.department = dept.value || null;
    if (series.on) set.series = series.value || null;
    if (!Object.keys(set).length) return s.setError("অন্তত একটি ঘর নির্বাচন করুন");
    const r = await s.run(() => api<{ updated: number }>(`/api/members/bulk/update`, { body: { memberIds, set } }));
    if (r) {
      toast.success(`${toBnDigits(r.updated)} জনের তথ্য সংশোধন হয়েছে`);
      onDone();
    }
  }
  const row = (label: string, st: { on: boolean; value: string }, setSt: (v: { on: boolean; value: string }) => void) => (
    <div className="space-y-1.5">
      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" className="size-4 accent-brand-700" checked={st.on} onChange={(e) => setSt({ ...st, on: e.target.checked })} />
        {label} পরিবর্তন করুন
      </label>
      {st.on && <Input aria-label={label} value={st.value} placeholder="খালি রাখলে মুছে যাবে" onChange={(e) => setSt({ ...st, value: e.target.value })} />}
    </div>
  );
  return (
    <Modal open onClose={onClose} title={`${toBnDigits(memberIds.length)} জনের তথ্য একসাথে সম্পাদনা`} footer={<><CancelBtn onClose={onClose} /><Button onClick={save} loading={s.loading}>সংরক্ষণ</Button></>}>
      <div className="space-y-4">
        {s.error && <Alert>{s.error}</Alert>}
        {row("Department", dept, setDept)}
        {row("Series", series, setSeries)}
      </div>
    </Modal>
  );
}

export function ChangeLedgerDialog({
  member,
  units,
  scopeLevel,
  onClose,
  onDone,
}: {
  member: Member;
  units: UnitOption[];
  scopeLevel: OrgLevelKey;
  onClose: () => void;
  onDone: (m: Member) => void;
}) {
  const options = ledgersForLevel(scopeLevel).filter((l) => l !== member.ledgerType);
  const [toLedger, setLedger] = useState<LedgerKey | "">(options[0] ?? "");
  const [effectiveDate, setDate] = useState(todayISO());
  const [orgUnitId, setUnit] = useState(member.unitId);
  const [reason, setReason] = useState("");
  const s = useSubmit();
  async function save() {
    const r = await s.run(() =>
      api<Member>(`/api/members/${member.id}/change-ledger`, { body: { toLedger, effectiveDate, orgUnitId, reason: reason || null } }),
    );
    if (r) {
      toast.success(`${r.name} এখন ${LEDGER_LABEL[r.ledgerType]}`);
      onDone(r);
    }
  }
  return (
    <Modal open onClose={onClose} title="স্তর পরিবর্তন / পদোন্নতি" footer={<><CancelBtn onClose={onClose} /><Button onClick={save} loading={s.loading} disabled={!toLedger}>পরিবর্তন করুন</Button></>}>
      <div className="space-y-4">
        {s.error && <Alert>{s.error}</Alert>}
        <Field label="নতুন স্তর *" htmlFor="cl-ledger">
          <Select id="cl-ledger" value={toLedger} onChange={(e) => setLedger(e.target.value as LedgerKey)}>
            {options.map((l) => (
              <option key={l} value={l}>
                {LEDGER_LABEL[l]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="কার্যকর তারিখ *" htmlFor="cl-date">
          <Input id="cl-date" type="date" max={todayISO()} value={effectiveDate} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="সাংগঠনিক ইউনিট" htmlFor="cl-unit">
          <UnitSelect id="cl-unit" units={units} value={orgUnitId} onChange={setUnit} />
        </Field>
        <Field label="মন্তব্য (ঐচ্ছিক)" htmlFor="cl-reason">
          <Input id="cl-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Alert tone="brand">একই ব্যক্তি ও একই আইডি ({member.code}) বজায় থাকবে। আগের স্তরের সব উপস্থিতি ও ইতিহাস অপরিবর্তিত থাকবে।</Alert>
      </div>
    </Modal>
  );
}

export function ReactivateDialog({ member, units, onClose, onDone }: { member: Member; units: UnitOption[]; onClose: () => void; onDone: (m: Member) => void }) {
  const [orgUnitId, setUnit] = useState(member.unitId);
  const [joiningDate, setDate] = useState(todayISO());
  const s = useSubmit();
  async function save() {
    const r = await s.run(() => api<Member>(`/api/members/${member.id}/reactivate`, { body: { orgUnitId, joiningDate } }));
    if (r) {
      toast.success("পুনরায় সক্রিয় করা হয়েছে");
      onDone(r);
    }
  }
  return (
    <Modal open onClose={onClose} title="পুনরায় সক্রিয় করুন" footer={<><CancelBtn onClose={onClose} /><Button onClick={save} loading={s.loading}>সক্রিয় করুন</Button></>}>
      <div className="space-y-4">
        {s.error && <Alert>{s.error}</Alert>}
        <Field label="সাংগঠনিক ইউনিট *" htmlFor="ra-unit">
          <UnitSelect id="ra-unit" units={units} value={orgUnitId} onChange={setUnit} />
        </Field>
        <Field label="পুনরায় যোগদানের তারিখ *" htmlFor="ra-date">
          <Input id="ra-date" type="date" max={todayISO()} value={joiningDate} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
