"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Archive, ChevronDown, ChevronRight, Pencil, Plus, RotateCcw, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { toBnDigits } from "@/lib/bn";
import { childLevel, LEVEL_LABEL, type OrgLevelKey } from "@/lib/org-levels";
import { Alert, Badge, Button, Card, Input, Modal, Spinner } from "@/components/ui";

export type Unit = {
  id: string;
  parentId: string | null;
  level: OrgLevelKey;
  name: string;
  ledgerType: "SODOSSO" | "SATHI" | "KORMI" | null;
  sortOrder: number;
  archivedAt: string | null;
  memberCount: number;
};
export type Impact = {
  descendantUnits: number;
  activeMembers: number;
  assignmentRecords: number;
  sessions: number;
  attendanceRecords: number;
  users: number;
  monthlyReports: number;
  hasData: boolean;
};

type Dialog =
  | { kind: "add"; unit: Unit }
  | { kind: "rename"; unit: Unit }
  | { kind: "remove"; unit: Unit; impact: Impact | null }
  | { kind: "restore"; unit: Unit }
  | null;

/** The older multi-level tree (shared units). `legacyOnly` hides the per-ledger units. */
export function StructureManager({ legacyOnly = false }: { legacyOnly?: boolean } = {}) {
  const [units, setUnits] = useState<Unit[] | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<Dialog>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ units: Unit[] }>(`/api/org/units?archived=1`);
      setUnits(legacyOnly ? r.units.filter((u) => !u.ledgerType) : r.units);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "কাঠামো লোড করা যায়নি");
    }
  }, [legacyOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  const childrenOf = useMemo(() => {
    const m = new Map<string | null, Unit[]>();
    for (const u of units ?? []) {
      if (!showArchived && u.archivedAt) continue;
      const list = m.get(u.parentId) ?? [];
      list.push(u);
      m.set(u.parentId, list);
    }
    return m;
  }, [units, showArchived]);

  const archivedCount = units?.filter((u) => u.archivedAt).length ?? 0;
  const root = childrenOf.get(null)?.[0];

  const toggle = (id: string) =>
    setCollapsed((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  async function openRemove(unit: Unit) {
    setDialog({ kind: "remove", unit, impact: null });
    try {
      const impact = await api<Impact>(`/api/org/units/${unit.id}/impact`);
      setDialog({ kind: "remove", unit, impact });
    } catch (e) {
      setDialog(null);
      toast.error(e instanceof ApiError ? e.message : "তথ্য লোড করা যায়নি");
    }
  }

  function renderUnit(u: Unit, depth: number): React.ReactNode {
    const kids = childrenOf.get(u.id) ?? [];
    const isCollapsed = collapsed.has(u.id);
    const canHaveChildren = !!childLevel(u.level);
    const isRoot = u.parentId === null;
    return (
      <li key={u.id}>
        <div
          className={cn(
            "group flex flex-wrap items-center gap-2 rounded-lg px-2 py-2 hover:bg-slate-50",
            u.archivedAt && "opacity-60",
          )}
          style={{ paddingLeft: `${depth * 1.25 + 0.5}rem` }}
        >
          <button
            className={cn("rounded p-0.5 text-slate-400 hover:bg-slate-200", kids.length === 0 && "invisible")}
            onClick={() => toggle(u.id)}
            aria-label={isCollapsed ? "খুলুন" : "বন্ধ করুন"}
            aria-expanded={!isCollapsed}
          >
            {isCollapsed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
          </button>
          <Badge tone={u.level === "SHAKHA" ? "brand" : u.level === "THANA" ? "sky" : u.level === "WARD" ? "amber" : "slate"}>
            {LEVEL_LABEL[u.level]}
          </Badge>
          <span className={cn("min-w-0 flex-1 basis-36 break-words text-sm font-medium", isRoot && "text-base")}>{u.name}</span>
          {u.archivedAt && <Badge tone="rose">আর্কাইভ</Badge>}
          {u.memberCount > 0 && (
            <span className="flex items-center gap-1 text-xs text-slate-500" title="সরাসরি যুক্ত সক্রিয় জনশক্তি">
              <Users className="size-3.5" /> {toBnDigits(u.memberCount)}
            </span>
          )}
          <div className="ml-auto flex items-center gap-1">
            {u.archivedAt ? (
              <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "restore", unit: u })}>
                <RotateCcw className="size-4" /> <span className="hidden sm:inline">পুনরুদ্ধার</span>
              </Button>
            ) : (
              <>
                {canHaveChildren && (
                  <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "add", unit: u })} aria-label={`${u.name}-এর অধীনে যুক্ত করুন`}>
                    <Plus className="size-4" /> <span className="hidden sm:inline">{LEVEL_LABEL[childLevel(u.level)!]}</span>
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "rename", unit: u })} aria-label={`${u.name} নাম পরিবর্তন`}>
                  <Pencil className="size-4" />
                </Button>
                {!isRoot && (
                  <Button size="sm" variant="ghost" className="text-rose-600 hover:bg-rose-50" onClick={() => openRemove(u)} aria-label={`${u.name} বাদ দিন`}>
                    <Trash2 className="size-4" />
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
        {!isCollapsed && kids.length > 0 && <ul>{kids.map((k) => renderUnit(k, depth + 1))}</ul>}
      </li>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          {legacyOnly ? (
            <>
              <h2 className="text-lg font-semibold">পুরোনো স্তরভিত্তিক কাঠামো</h2>
              <p className="text-sm text-slate-500">আগে তৈরি থানা / ওয়ার্ড / উপশাখা (সব খাতার জন্য একসাথে)। নতুন ইউনিট উপরে খাতা অনুযায়ী যুক্ত করুন।</p>
            </>
          ) : (
            <>
              <h1 className="text-2xl font-semibold">সাংগঠনিক কাঠামো</h1>
              <p className="text-sm text-slate-500">ইউনিট যুক্ত, নাম পরিবর্তন, আর্কাইভ বা পুনরুদ্ধার করুন</p>
            </>
          )}
        </div>
        {archivedCount > 0 && (
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <input type="checkbox" className="size-4 accent-brand-700" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
            আর্কাইভ করা ইউনিট দেখান ({toBnDigits(archivedCount)})
          </label>
        )}
      </div>

      <Card className="p-2 sm:p-3">{!units ? <Spinner /> : root ? <ul>{renderUnit(root, 0)}</ul> : <p className="p-4 text-sm">কোনো ইউনিট নেই</p>}</Card>

      {dialog?.kind === "add" && <AddDialog unit={dialog.unit} onClose={() => setDialog(null)} onDone={load} />}
      {dialog?.kind === "rename" && <RenameDialog unit={dialog.unit} onClose={() => setDialog(null)} onDone={load} />}
      {dialog?.kind === "remove" && <RemoveDialog unit={dialog.unit} impact={dialog.impact} onClose={() => setDialog(null)} onDone={load} />}
      {dialog?.kind === "restore" && <RestoreDialog unit={dialog.unit} onClose={() => setDialog(null)} onDone={load} />}
    </div>
  );
}

function AddDialog({ unit, onClose, onDone }: { unit: Unit; onClose: () => void; onDone: () => Promise<void> }) {
  const lvl = childLevel(unit.level)!;
  const [names, setNames] = useState<string[]>([""]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function save() {
    const clean = names.map((n) => n.trim()).filter(Boolean);
    if (!clean.length) return setError("অন্তত একটি নাম দিন");
    setLoading(true);
    setError(null);
    try {
      await api("/api/org/units", { body: { parentId: unit.id, names: clean } });
      toast.success(`${toBnDigits(clean.length)}টি ${LEVEL_LABEL[lvl]} যুক্ত হয়েছে`);
      await onDone();
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "যুক্ত করা যায়নি");
      setLoading(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`${unit.name}-এর অধীনে ${LEVEL_LABEL[lvl]} যুক্ত করুন`}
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
      <div className="space-y-3">
        {error && <Alert>{error}</Alert>}
        {names.map((n, i) => (
          <div key={i} className="flex gap-2">
            <Input
              value={n}
              aria-label={`${LEVEL_LABEL[lvl]} ${i + 1}-এর নাম`}
              placeholder={`${LEVEL_LABEL[lvl]}-এর নাম`}
              onChange={(e) => setNames(names.map((x, j) => (j === i ? e.target.value : x)))}
              onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), setNames([...names, ""]))}
            />
            {names.length > 1 && (
              <Button variant="ghost" size="sm" className="h-10" onClick={() => setNames(names.filter((_, j) => j !== i))} aria-label="মুছুন">
                <Trash2 className="size-4" />
              </Button>
            )}
          </div>
        ))}
        <Button variant="secondary" size="sm" onClick={() => setNames([...names, ""])}>
          <Plus className="size-4" /> আরও যুক্ত করুন
        </Button>
      </div>
    </Modal>
  );
}

export function RenameDialog({ unit, onClose, onDone }: { unit: Unit; onClose: () => void; onDone: () => Promise<void> }) {
  const [name, setName] = useState(unit.name);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function save() {
    setLoading(true);
    setError(null);
    try {
      await api(`/api/org/units/${unit.id}`, { method: "PATCH", body: { name } });
      toast.success("নাম পরিবর্তন হয়েছে");
      await onDone();
      onClose();
      if (unit.parentId === null) window.location.reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "পরিবর্তন করা যায়নি");
      setLoading(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="নাম পরিবর্তন"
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
      <div className="space-y-3">
        {error && <Alert>{error}</Alert>}
        <Input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} aria-label="নতুন নাম" />
        <p className="text-xs text-slate-500">নাম পরিবর্তনে পুরনো রিপোর্টের তথ্য নষ্ট হবে না।</p>
      </div>
    </Modal>
  );
}

export function RemoveDialog({ unit, impact, onClose, onDone }: { unit: Unit; impact: Impact | null; onClose: () => void; onDone: () => Promise<void> }) {
  const [loading, setLoading] = useState<"archive" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(kind: "archive" | "delete") {
    setLoading(kind);
    setError(null);
    try {
      if (kind === "archive") await api(`/api/org/units/${unit.id}/archive`, { body: {} });
      else await api(`/api/org/units/${unit.id}`, { method: "DELETE" });
      toast.success(kind === "archive" ? "আর্কাইভ করা হয়েছে" : "স্থায়ীভাবে মুছে ফেলা হয়েছে");
      await onDone();
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "সম্পন্ন করা যায়নি");
      setLoading(null);
    }
  }

  const rows: [string, number][] = impact
    ? [
        ["অধীনস্থ ইউনিট", impact.descendantUnits],
        ["সক্রিয় জনশক্তি", impact.activeMembers],
        ["প্রোগ্রাম সেশন", impact.sessions],
        ["উপস্থিতির রেকর্ড", impact.attendanceRecords],
        ["মাসিক রিপোর্ট", impact.monthlyReports],
        ["সংশ্লিষ্ট ব্যবহারকারী", impact.users],
      ]
    : [];

  return (
    <Modal
      open
      onClose={onClose}
      title={`"${unit.name}" বাদ দিন`}
      footer={
        impact && (
          <>
            <Button variant="outline" onClick={onClose}>
              বাতিল
            </Button>
            <Button variant="secondary" onClick={() => run("archive")} loading={loading === "archive"} disabled={!!loading}>
              <Archive className="size-4" /> আর্কাইভ করুন
            </Button>
            {!impact.hasData && (
              <Button variant="danger" onClick={() => run("delete")} loading={loading === "delete"} disabled={!!loading}>
                <Trash2 className="size-4" /> স্থায়ীভাবে মুছুন
              </Button>
            )}
          </>
        )
      }
    >
      {!impact ? (
        <Spinner label="প্রভাব যাচাই করা হচ্ছে…" />
      ) : (
        <div className="space-y-3 text-sm">
          {error && <Alert>{error}</Alert>}
          <dl className="grid grid-cols-2 gap-2">
            {rows.map(([k, v]) => (
              <div key={k} className="rounded-lg bg-slate-50 px-3 py-2">
                <dt className="text-xs text-slate-500">{k}</dt>
                <dd className="font-semibold">{toBnDigits(v)}</dd>
              </div>
            ))}
          </dl>
          {impact.hasData ? (
            <Alert tone="amber">
              এই ইউনিটে বা এর অধীনে জনশক্তি/উপস্থিতির তথ্য আছে, তাই স্থায়ীভাবে মুছে ফেলা যাবে না। আর্কাইভ করলে ইউনিটটি তালিকা থেকে সরে যাবে, কিন্তু
              পুরনো রিপোর্ট ও ইতিহাস অক্ষত থাকবে এবং পরে পুনরুদ্ধার করা যাবে।
            </Alert>
          ) : (
            <Alert tone="brand">
              এই ইউনিটে কোনো তথ্য নেই। আর্কাইভ (পরে পুনরুদ্ধারযোগ্য) অথবা স্থায়ীভাবে মুছে ফেলতে পারেন। স্থায়ীভাবে মুছলে অধীনস্থ{" "}
              {toBnDigits(impact.descendantUnits)}টি ইউনিটও মুছে যাবে।
            </Alert>
          )}
        </div>
      )}
    </Modal>
  );
}

export function RestoreDialog({ unit, onClose, onDone }: { unit: Unit; onClose: () => void; onDone: () => Promise<void> }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setLoading(true);
    try {
      await api(`/api/org/units/${unit.id}/restore`, { body: {} });
      toast.success("পুনরুদ্ধার করা হয়েছে");
      await onDone();
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "পুনরুদ্ধার করা যায়নি");
      setLoading(false);
    }
  }
  return (
    <Modal
      open
      onClose={onClose}
      title={`"${unit.name}" পুনরুদ্ধার`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            বাতিল
          </Button>
          <Button onClick={run} loading={loading}>
            পুনরুদ্ধার করুন
          </Button>
        </>
      }
    >
      {error ? <Alert>{error}</Alert> : <p className="text-sm text-slate-600">ইউনিটটি এবং এর সাথে আর্কাইভ হওয়া অধীনস্থ ইউনিটগুলো আবার সক্রিয় হবে।</p>}
    </Modal>
  );
}
