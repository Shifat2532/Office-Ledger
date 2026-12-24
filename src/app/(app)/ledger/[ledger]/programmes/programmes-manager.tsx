"use client";

import { useCallback, useEffect, useState } from "react";
import { Archive, ArrowDown, ArrowUp, ListChecks, Pause, Pencil, Play, Plus, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { toBnDigits } from "@/lib/bn";
import { formatBnDate } from "@/lib/dates";
import { LEDGER_LABEL, LEDGER_TITLE, type LedgerKey } from "@/lib/org-levels";
import { Alert, Badge, Button, Card, Field, Input, Modal, Spinner } from "@/components/ui";
import { ledgerApi } from "@/components/ledger/shared";

export type Programme = {
  id: string;
  name: string;
  description: string | null;
  status: "ACTIVE" | "INACTIVE" | "ARCHIVED";
  sortOrder: number;
  ownerUnitId: string;
  ownerUnitName: string;
  canManage: boolean;
  sessionCount: number;
  attendanceCount: number;
  lastHeldOn: string | null;
  archivedAt: string | null;
};

type Dialog = { kind: "form"; programme?: Programme; preset?: string } | { kind: "archive"; programme: Programme } | { kind: "delete"; programme: Programme } | null;

export function ProgrammesManager({ ledger }: { ledger: LedgerKey }) {
  const [tab, setTab] = useState<"CURRENT" | "ARCHIVED">("CURRENT");
  const [items, setItems] = useState<Programme[] | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const label = LEDGER_LABEL[ledger];
  const suggestions = [`${label} বৈঠক`, "কুরআন ক্লাস", "আলোচনা চক্র", "মাসিক সভা", "প্রশিক্ষণ"];

  const load = useCallback(async () => {
    try {
      setItems((await api<{ programmes: Programme[] }>(`${ledgerApi(ledger)}/programmes?status=${tab}`)).programmes);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "লোড করা যায়নি");
    }
  }, [ledger, tab]);
  useEffect(() => {
    setItems(null);
    void load();
  }, [load]);

  async function act(id: string, fn: () => Promise<unknown>, ok: string) {
    setBusy(id);
    try {
      await fn();
      toast.success(ok);
      await load();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "সম্পন্ন করা যায়নি");
    } finally {
      setBusy(null);
    }
  }

  async function move(index: number, dir: -1 | 1) {
    if (!items) return;
    const manageable = items.filter((p) => p.canManage);
    const a = items[index]!;
    const b = items[index + dir];
    if (!b || !b.canManage) return;
    const ids = manageable.map((p) => p.id);
    const ia = ids.indexOf(a.id);
    const ib = ids.indexOf(b.id);
    [ids[ia], ids[ib]] = [ids[ib]!, ids[ia]!];
    await act(a.id, () => api(`${ledgerApi(ledger)}/programmes/reorder`, { body: { ids } }), "ক্রম পরিবর্তন হয়েছে");
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">প্রোগ্রাম তালিকা</h1>
          <p className="text-sm text-slate-500">{LEDGER_TITLE[ledger]} লেজারের প্রোগ্রাম। উপস্থিতি নেওয়ার সময় এগুলো থেকে বাছাই করা হবে।</p>
        </div>
        <Button onClick={() => setDialog({ kind: "form" })}>
          <Plus className="size-4" /> নতুন প্রোগ্রাম
        </Button>
      </div>

      <div className="flex gap-2" role="tablist">
        {(
          [
            ["CURRENT", "চলমান"],
            ["ARCHIVED", "আর্কাইভ"],
          ] as const
        ).map(([k, l]) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={cn("rounded-lg px-3 py-1.5 text-sm", tab === k ? "bg-slate-900 text-white" : "bg-white text-slate-600 hover:bg-slate-100")}
          >
            {l}
          </button>
        ))}
      </div>

      {!items ? (
        <Spinner />
      ) : items.length === 0 ? (
        <Card className="flex flex-col items-center gap-3 p-8 text-center">
          <ListChecks className="size-8 text-slate-300" />
          <p className="text-sm text-slate-500">{tab === "ARCHIVED" ? "কোনো আর্কাইভ করা প্রোগ্রাম নেই" : "এখনো কোনো প্রোগ্রাম যুক্ত করা হয়নি"}</p>
          {tab === "CURRENT" && (
            <div className="flex flex-wrap justify-center gap-2">
              {suggestions.map((s) => (
                <Button key={s} size="sm" variant="secondary" onClick={() => setDialog({ kind: "form", preset: s })}>
                  <Plus className="size-3.5" /> {s}
                </Button>
              ))}
            </div>
          )}
        </Card>
      ) : (
        <ul className="space-y-2">
          {items.map((p, i) => (
            <li key={p.id}>
              <Card className={cn("flex flex-col gap-3 p-4 sm:flex-row sm:items-center", busy === p.id && "opacity-60")}>
                {tab === "CURRENT" && p.canManage && (
                  <div className="hidden flex-col sm:flex">
                    <button className="rounded p-0.5 text-slate-400 hover:bg-slate-100 disabled:opacity-30" disabled={i === 0 || !items[i - 1]?.canManage} onClick={() => move(i, -1)} aria-label={`${p.name} উপরে`}>
                      <ArrowUp className="size-4" />
                    </button>
                    <button className="rounded p-0.5 text-slate-400 hover:bg-slate-100 disabled:opacity-30" disabled={i === items.length - 1 || !items[i + 1]?.canManage} onClick={() => move(i, 1)} aria-label={`${p.name} নিচে`}>
                      <ArrowDown className="size-4" />
                    </button>
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{p.name}</span>
                    {p.status === "INACTIVE" && <Badge tone="amber">নিষ্ক্রিয়</Badge>}
                    {p.status === "ARCHIVED" && <Badge tone="rose">আর্কাইভ</Badge>}
                    {!p.canManage && <Badge tone="sky">উপরের স্তর: {p.ownerUnitName}</Badge>}
                  </div>
                  {p.description && <p className="text-sm text-slate-600">{p.description}</p>}
                  <p className="text-xs text-slate-500">
                    সেশন {toBnDigits(p.sessionCount)} · উপস্থিতির রেকর্ড {toBnDigits(p.attendanceCount)}
                    {p.lastHeldOn && ` · সর্বশেষ ${formatBnDate(p.lastHeldOn)}`}
                  </p>
                </div>
                {p.canManage && (
                  <div className="flex flex-wrap gap-1">
                    {p.status === "ARCHIVED" ? (
                      <Button size="sm" variant="outline" onClick={() => act(p.id, () => api(`/api/programmes/${p.id}/restore`, { body: {} }), "পুনরুদ্ধার করা হয়েছে")}>
                        <RotateCcw className="size-4" /> পুনরুদ্ধার
                      </Button>
                    ) : (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "form", programme: p })} aria-label={`${p.name} সম্পাদনা`}>
                          <Pencil className="size-4" /> <span className="sm:hidden lg:inline">সম্পাদনা</span>
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            act(
                              p.id,
                              () => api(`/api/programmes/${p.id}`, { method: "PATCH", body: { status: p.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" } }),
                              p.status === "ACTIVE" ? "নিষ্ক্রিয় করা হয়েছে" : "সক্রিয় করা হয়েছে",
                            )
                          }
                        >
                          {p.status === "ACTIVE" ? <Pause className="size-4" /> : <Play className="size-4" />}
                          {p.status === "ACTIVE" ? "নিষ্ক্রিয়" : "সক্রিয়"}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "archive", programme: p })}>
                          <Archive className="size-4" /> আর্কাইভ
                        </Button>
                        {p.sessionCount === 0 && (
                          <Button size="sm" variant="ghost" className="text-rose-600 hover:bg-rose-50" onClick={() => setDialog({ kind: "delete", programme: p })} aria-label={`${p.name} মুছুন`}>
                            <Trash2 className="size-4" />
                          </Button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </Card>
            </li>
          ))}
        </ul>
      )}

      {dialog?.kind === "form" && (
        <ProgrammeForm ledger={ledger} programme={dialog.programme} preset={dialog.preset} onClose={() => setDialog(null)} onSaved={() => (setDialog(null), load())} />
      )}
      {dialog?.kind === "archive" && (
        <Modal
          open
          onClose={() => setDialog(null)}
          title={`"${dialog.programme.name}" আর্কাইভ করুন`}
          footer={
            <>
              <Button variant="outline" onClick={() => setDialog(null)}>
                বাতিল
              </Button>
              <Button onClick={() => (act(dialog.programme.id, () => api(`/api/programmes/${dialog.programme.id}/archive`, { body: {} }), "আর্কাইভ করা হয়েছে"), setDialog(null))}>
                আর্কাইভ করুন
              </Button>
            </>
          }
        >
          <p className="text-sm text-slate-600">
            আর্কাইভ করলে নতুন সেশনে এটি আর দেখাবে না। আগের {toBnDigits(dialog.programme.sessionCount)}টি সেশন ও {toBnDigits(dialog.programme.attendanceCount)}টি উপস্থিতির রেকর্ড অক্ষত থাকবে এবং রিপোর্টে দেখাবে। যেকোনো সময় পুনরুদ্ধার করা যাবে।
          </p>
        </Modal>
      )}
      {dialog?.kind === "delete" && (
        <Modal
          open
          onClose={() => setDialog(null)}
          title={`"${dialog.programme.name}" মুছে ফেলুন`}
          footer={
            <>
              <Button variant="outline" onClick={() => setDialog(null)}>
                বাতিল
              </Button>
              <Button variant="danger" onClick={() => (act(dialog.programme.id, () => api(`/api/programmes/${dialog.programme.id}`, { method: "DELETE" }), "মুছে ফেলা হয়েছে"), setDialog(null))}>
                স্থায়ীভাবে মুছুন
              </Button>
            </>
          }
        >
          <p className="text-sm text-slate-600">এই প্রোগ্রামের কোনো সেশন নেই, তাই স্থায়ীভাবে মুছে ফেলা যাবে।</p>
        </Modal>
      )}
    </div>
  );
}

function ProgrammeForm({ ledger, programme, preset, onClose, onSaved }: { ledger: LedgerKey; programme?: Programme; preset?: string; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(programme?.name ?? preset ?? "");
  const [description, setDescription] = useState(programme?.description ?? "");
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);

  async function save() {
    setLoading(true);
    setError(null);
    try {
      const body = { name, description: description || null };
      if (programme) await api(`/api/programmes/${programme.id}`, { method: "PATCH", body });
      else await api(`${ledgerApi(ledger)}/programmes`, { body });
      toast.success(programme ? "সংশোধন হয়েছে" : "প্রোগ্রাম যুক্ত হয়েছে");
      onSaved();
    } catch (e) {
      if (e instanceof ApiError) {
        setError(e.message);
        setFields(e.fields);
      } else setError("সংরক্ষণ করা যায়নি");
      setLoading(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={programme ? "প্রোগ্রাম সম্পাদনা" : "নতুন প্রোগ্রাম"}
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
        <Field label="প্রোগ্রামের নাম *" htmlFor="pg-name" error={fields.name}>
          <Input id="pg-name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} />
        </Field>
        <Field label="বিবরণ (ঐচ্ছিক)" htmlFor="pg-desc" error={fields.description}>
          <Input id="pg-desc" value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        {programme && programme.sessionCount > 0 && (
          <p className="text-xs text-slate-500">নাম পরিবর্তন করলে আগের সেশন ও উপস্থিতি অক্ষত থাকবে; প্রতিটি সেশনে তৈরির সময়ের নামও সংরক্ষিত থাকে।</p>
        )}
      </div>
    </Modal>
  );
}
