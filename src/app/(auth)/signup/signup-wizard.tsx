"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, ChevronDown, ChevronRight, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { toBnDigits } from "@/lib/bn";
import { childLevel, LEVEL_LABEL, LEVEL_LABEL_POSSESSIVE, levelsFrom, ORG_LEVELS, type OrgLevelKey } from "@/lib/org-levels";
import { Alert, Button, Card, Field, Input, Select } from "@/components/ui";

type Node = { key: string; name: string; children: Node[]; open: boolean };

let keySeq = 0;
const newNode = (): Node => ({ key: `n${++keySeq}`, name: "", children: [], open: false });

const STEPS = ["সাংগঠনিক স্তর", "সাংগঠনিক কাঠামো", "লগইন তথ্য"];

function updateAt(nodes: Node[], path: number[], fn: (n: Node) => Node): Node[] {
  const [i, ...rest] = path;
  return nodes.map((n, idx) => (idx !== i ? n : rest.length === 0 ? fn(n) : { ...n, children: updateAt(n.children, rest, fn) }));
}

function countByLevel(level: OrgLevelKey, nodes: Node[], acc: Record<string, number> = {}): Record<string, number> {
  const lvl = childLevel(level);
  if (!lvl) return acc;
  for (const n of nodes) {
    if (!n.name.trim()) continue;
    acc[lvl] = (acc[lvl] ?? 0) + 1;
    countByLevel(lvl, n.children, acc);
  }
  return acc;
}

/** Returns a human message for the first blank or duplicate name, or null. */
function findTreeProblem(level: OrgLevelKey, nodes: Node[], trail: string): string | null {
  const lvl = childLevel(level);
  if (!lvl) return null;
  const seen = new Set<string>();
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    const name = n.name.trim().replace(/\s+/g, " ");
    if (!name) return `${trail}${LEVEL_LABEL[lvl]} #${toBnDigits(i + 1)}-এর নাম দিন (অথবা ঘরটি মুছে দিন)`;
    const key = name.toLowerCase();
    if (seen.has(key)) return `${trail}"${name}" নামটি একাধিকবার দেওয়া হয়েছে`;
    seen.add(key);
    const inner = findTreeProblem(lvl, n.children, `${trail}${name} → `);
    if (inner) return inner;
  }
  return null;
}

function toPayload(nodes: Node[]): { name: string; children: unknown[] }[] {
  return nodes.map((n) => ({ name: n.name, children: toPayload(n.children) }));
}

function ChildList({
  parentLevel,
  parentName,
  nodes,
  onChange,
  depth,
}: {
  parentLevel: OrgLevelKey;
  parentName: string;
  nodes: Node[];
  onChange: (next: Node[]) => void;
  depth: number;
}) {
  const lvl = childLevel(parentLevel);
  if (!lvl) return null;
  const grandChild = childLevel(lvl);
  const label = LEVEL_LABEL[lvl];

  const setCount = (raw: string) => {
    const n = Math.max(0, Math.min(500, Math.floor(Number(raw) || 0)));
    if (n === nodes.length) return;
    if (n > nodes.length) {
      onChange([...nodes, ...Array.from({ length: n - nodes.length }, newNode)]);
    } else {
      const removed = nodes.slice(n);
      if (removed.some((r) => r.name.trim() || r.children.length) && !window.confirm(`শেষের ${toBnDigits(removed.length)}টি ${label}-এর তথ্য মুছে যাবে। নিশ্চিত?`)) {
        return;
      }
      onChange(nodes.slice(0, n));
    }
  };

  return (
    <div className={cn("space-y-3", depth > 0 && "mt-3 rounded-lg border border-dashed border-slate-300 bg-slate-50/60 p-3")}>
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-40">
          <Field label={`${parentName ? `${parentName}-এর ` : ""}অধীনস্থ ${label} সংখ্যা`} htmlFor={`count-${depth}-${parentName}`}>
            <Input
              id={`count-${depth}-${parentName}`}
              type="number"
              inputMode="numeric"
              min={0}
              max={500}
              value={nodes.length}
              onChange={(e) => setCount(e.target.value)}
            />
          </Field>
        </div>
        {depth > 0 && <p className="pb-2 text-xs text-slate-500">ঐচ্ছিক — না থাকলে ০ রাখুন</p>}
      </div>

      {nodes.map((n, i) => (
        <div key={n.key} className="rounded-lg border border-slate-200 bg-white p-3">
          <div className="flex items-center gap-2">
            <span className="w-7 shrink-0 text-right text-sm text-slate-500">{toBnDigits(i + 1)}.</span>
            <Input
              aria-label={`${label} ${i + 1}-এর নাম`}
              placeholder={`${LEVEL_LABEL_POSSESSIVE[lvl]} নাম`}
              value={n.name}
              onChange={(e) => onChange(updateAt(nodes, [i], (x) => ({ ...x, name: e.target.value })))}
            />
            {grandChild && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="shrink-0"
                onClick={() => onChange(updateAt(nodes, [i], (x) => ({ ...x, open: !x.open })))}
                aria-expanded={n.open}
              >
                {n.open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                <span className="hidden sm:inline">{LEVEL_LABEL[grandChild]}</span>
                {n.children.length > 0 && <span className="text-xs text-brand-700">({toBnDigits(n.children.length)})</span>}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="shrink-0 text-rose-600 hover:bg-rose-50"
              aria-label={`${label} ${i + 1} মুছুন`}
              onClick={() => {
                if ((n.name.trim() || n.children.length) && !window.confirm(`"${n.name || label}" মুছে ফেলবেন?`)) return;
                onChange(nodes.filter((_, j) => j !== i));
              }}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
          {grandChild && n.open && (
            <ChildList
              parentLevel={lvl}
              parentName={n.name.trim() || `${label} ${toBnDigits(i + 1)}`}
              nodes={n.children}
              onChange={(children) => onChange(updateAt(nodes, [i], (x) => ({ ...x, children })))}
              depth={depth + 1}
            />
          )}
        </div>
      ))}

      <Button type="button" variant="secondary" size="sm" onClick={() => onChange([...nodes, newNode()])}>
        <Plus className="size-4" /> আরও {label} যুক্ত করুন
      </Button>
    </div>
  );
}

export function SignupWizard() {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [level, setLevel] = useState<OrgLevelKey | "">("");
  const [rootName, setRootName] = useState("");
  const [children, setChildren] = useState<Node[]>([]);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);

  const counts = useMemo(() => (level ? countByLevel(level, children) : {}), [level, children]);

  function next() {
    setError(null);
    if (step === 0) {
      if (!level) return setError("একটি সাংগঠনিক স্তর নির্বাচন করুন");
    }
    if (step === 1 && level) {
      if (!rootName.trim()) return setError(`${LEVEL_LABEL_POSSESSIVE[level]} নাম দিন`);
      const problem = findTreeProblem(level, children, "");
      if (problem) return setError(problem);
    }
    setStep((s) => s + 1);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFields({});
    const f: Record<string, string> = {};
    if (password !== confirmPassword) f.confirmPassword = "পাসওয়ার্ড ও কনফার্ম পাসওয়ার্ড মেলেনি";
    if (password.length < 8) f.password = "পাসওয়ার্ড কমপক্ষে ৮ অক্ষরের হতে হবে";
    if (Object.keys(f).length) return setFields(f);
    setLoading(true);
    try {
      await api("/api/auth/signup", {
        body: { level, rootName, children: toPayload(children), username, password, confirmPassword },
      });
      toast.success("অ্যাকাউন্ট তৈরি হয়েছে");
      router.replace("/dashboard");
      router.refresh();
    } catch (err) {
      setLoading(false);
      if (err instanceof ApiError) {
        setFields(err.fields);
        setError(err.message);
      } else setError("অ্যাকাউন্ট তৈরি করা যায়নি");
    }
  }

  return (
    <div className="mx-auto mt-4 max-w-3xl">
      <ol className="mb-6 flex items-center gap-2 text-sm" aria-label="ধাপ">
        {STEPS.map((s, i) => (
          <li key={s} className="flex flex-1 items-center gap-2">
            <span
              className={cn(
                "flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                i < step ? "bg-brand-700 text-white" : i === step ? "bg-brand-100 text-brand-800 ring-2 ring-brand-600" : "bg-slate-200 text-slate-500",
              )}
            >
              {i < step ? <Check className="size-4" /> : toBnDigits(i + 1)}
            </span>
            <span className={cn("hidden sm:inline", i === step ? "font-medium text-slate-900" : "text-slate-500")}>{s}</span>
            {i < STEPS.length - 1 && <span className="h-px flex-1 bg-slate-200" />}
          </li>
        ))}
      </ol>

      <Card className="p-5 sm:p-8">
        <h1 className="text-xl font-semibold">{STEPS[step]}</h1>
        {error && (
          <div className="mt-4">
            <Alert>{error}</Alert>
          </div>
        )}

        {step === 0 && (
          <div className="mt-5 space-y-4">
            <Field label="আপনার সাংগঠনিক স্তর" htmlFor="level" hint="যে স্তরের দায়িত্বে আছেন, সেটি নির্বাচন করুন। এর অধীনস্থ স্তরগুলো পরের ধাপে যুক্ত করবেন।">
              <Select
                id="level"
                value={level}
                onChange={(e) => {
                  const v = e.target.value as OrgLevelKey;
                  if (children.length && !window.confirm("স্তর পরিবর্তন করলে যুক্ত করা অধীনস্থ কাঠামো মুছে যাবে। নিশ্চিত?")) return;
                  setLevel(v);
                  setChildren([]);
                }}
              >
                <option value="">— নির্বাচন করুন —</option>
                {ORG_LEVELS.map((l) => (
                  <option key={l} value={l}>
                    {LEVEL_LABEL[l]}
                  </option>
                ))}
              </Select>
            </Field>
            {level && (
              <p className="text-sm text-slate-600">
                কাঠামো: <span className="font-medium text-slate-900">{levelsFrom(level).map((l) => LEVEL_LABEL[l]).join(" → ")}</span>
              </p>
            )}
          </div>
        )}

        {step === 1 && level && (
          <div className="mt-5 space-y-6">
            <Field label={`${LEVEL_LABEL_POSSESSIVE[level]} নাম`} htmlFor="rootName">
              <Input id="rootName" value={rootName} onChange={(e) => setRootName(e.target.value)} placeholder={`যেমন: রেডিয়্যান্ট একাডেমি`} />
            </Field>
            {childLevel(level) ? (
              <ChildList parentLevel={level} parentName="" nodes={children} onChange={setChildren} depth={0} />
            ) : (
              <p className="text-sm text-slate-500">উপশাখার অধীনে আর কোনো স্তর নেই।</p>
            )}
            <p className="text-xs text-slate-500">পরবর্তীতে সেটিংস থেকে যেকোনো সময় ইউনিট যুক্ত, নাম পরিবর্তন বা আর্কাইভ করতে পারবেন।</p>
          </div>
        )}

        {step === 2 && level && (
          <form onSubmit={submit} className="mt-5 space-y-5" noValidate>
            <div className="rounded-lg bg-slate-50 p-4 text-sm">
              <p className="font-medium text-slate-900">
                {LEVEL_LABEL[level]}: {rootName}
              </p>
              <p className="mt-1 text-slate-600">
                {levelsFrom(level)
                  .slice(1)
                  .map((l) => `${LEVEL_LABEL[l]} ${toBnDigits(counts[l] ?? 0)}টি`)
                  .join(" · ") || "অধীনস্থ ইউনিট নেই"}
              </p>
            </div>
            <Field label="ইউজারনেম" htmlFor="su-username" error={fields.username} hint="ইংরেজি ছোট হাতের অক্ষর, সংখ্যা, . _ - (৩–৩২ অক্ষর)">
              <Input id="su-username" autoComplete="username" autoCapitalize="none" value={username} onChange={(e) => setUsername(e.target.value)} invalid={!!fields.username} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="পাসওয়ার্ড" htmlFor="su-password" error={fields.password} hint="কমপক্ষে ৮ অক্ষর, অক্ষর ও সংখ্যা মিলিয়ে">
                <Input id="su-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} invalid={!!fields.password} />
              </Field>
              <Field label="কনফার্ম পাসওয়ার্ড" htmlFor="su-confirm" error={fields.confirmPassword}>
                <Input id="su-confirm" type="password" autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} invalid={!!fields.confirmPassword} />
              </Field>
            </div>
            <div className="flex justify-between gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setStep(1)}>
                পেছনে
              </Button>
              <Button type="submit" loading={loading}>
                অ্যাকাউন্ট তৈরি করুন
              </Button>
            </div>
          </form>
        )}

        {step < 2 && (
          <div className="mt-8 flex justify-between gap-2">
            {step > 0 ? (
              <Button type="button" variant="outline" onClick={() => setStep((s) => s - 1)}>
                পেছনে
              </Button>
            ) : (
              <span />
            )}
            <Button type="button" onClick={next}>
              পরবর্তী ধাপ
            </Button>
          </div>
        )}
      </Card>
      <p className="mt-6 text-center text-sm text-slate-600">
        ইতোমধ্যে অ্যাকাউন্ট আছে?{" "}
        <Link href="/login" className="font-medium text-brand-700 hover:underline">
          লগইন করুন
        </Link>
      </p>
    </div>
  );
}
