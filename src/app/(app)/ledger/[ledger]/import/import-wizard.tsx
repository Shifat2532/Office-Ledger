"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { CheckCircle2, Download, FileSpreadsheet, Upload } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { toBnDigits } from "@/lib/bn";
import { LEDGER_LABEL, type LedgerKey } from "@/lib/org-levels";
import { Alert, Badge, Button, Card } from "@/components/ui";
import { DuplicateList, ledgerApi, ledgerPath, type DuplicateCandidate } from "@/components/ledger/shared";
import { DownloadLink } from "@/components/ledger/download-link";

type PreviewRow = {
  row: number;
  kind: "NEW" | "UPDATE" | "UNCHANGED";
  status: "OK" | "DUPLICATE" | "ERROR";
  values: Record<string, string | undefined>;
  changes: { field: string; from: string | null; to: string | null }[];
  errors: { column: string; message: string }[];
  duplicates: DuplicateCandidate[];
  inFileDuplicates: number[];
};
type Preview = {
  batchId: string;
  fileName: string;
  summary: { total: number; new: number; update: number; unchanged: number; duplicate: number; error: number };
  rows: PreviewRow[];
};
type Result = { created: number; updated: number; skippedDuplicates: number; skippedErrors: number; unchanged: number };
type Tab = "all" | "new" | "update" | "duplicate" | "error" | "unchanged";

const match = (r: PreviewRow, t: Tab) =>
  t === "all" ||
  (t === "new" && r.kind === "NEW" && r.status === "OK") ||
  (t === "update" && r.kind === "UPDATE" && r.status === "OK") ||
  (t === "duplicate" && r.status === "DUPLICATE") ||
  (t === "error" && r.status === "ERROR") ||
  (t === "unchanged" && r.kind === "UNCHANGED");

export function ImportWizard({ ledger }: { ledger: LedgerKey }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<Tab>("all");
  const [include, setInclude] = useState<Set<number>>(new Set());
  const [skipErrors, setSkipErrors] = useState(false);
  const label = LEDGER_LABEL[ledger];

  async function upload(file: File) {
    setError(null);
    setLoading(true);
    setResult(null);
    try {
      const form = new FormData();
      form.set("file", file);
      const res = await fetch(`${ledgerApi(ledger)}/import`, { method: "POST", body: form, credentials: "same-origin" });
      const data = await res.json();
      if (!res.ok) throw new ApiError(data?.error?.message ?? "আপলোড ব্যর্থ", res.status, data?.error?.code ?? "", {}, data?.error?.details);
      setPreview(data);
      setInclude(new Set());
      setSkipErrors(false);
      setTab(data.summary.error ? "error" : "all");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "আপলোড ব্যর্থ");
    } finally {
      setLoading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function confirm() {
    if (!preview) return;
    setLoading(true);
    setError(null);
    try {
      const r = await api<Result>(`/api/imports/${preview.batchId}/confirm`, { body: { includeDuplicateRows: [...include], skipErrorRows: skipErrors } });
      setResult(r);
      setPreview(null);
      toast.success("Import সম্পন্ন হয়েছে");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Import ব্যর্থ");
    } finally {
      setLoading(false);
    }
  }

  async function cancel() {
    if (preview) await api(`/api/imports/${preview.batchId}/cancel`, { body: {} }).catch(() => {});
    setPreview(null);
  }

  const rows = useMemo(() => preview?.rows.filter((r) => match(r, tab)) ?? [], [preview, tab]);
  const s = preview?.summary;
  const willApply = s ? s.new + s.update + include.size : 0;
  const blocked = !!s && s.error > 0 && !skipErrors;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">{label} — Excel Import</h1>
        <p className="text-sm text-slate-500">ফাইল আপলোড করলে প্রথমে সম্পূর্ণ প্রিভিউ দেখানো হবে। নিশ্চিত না করা পর্যন্ত কিছুই সংরক্ষিত হবে না।</p>
      </div>

      {error && <Alert>{error}</Alert>}

      {result && (
        <Card className="flex flex-col items-start gap-3 p-5">
          <div className="flex items-center gap-2 text-brand-800">
            <CheckCircle2 className="size-5" /> <span className="font-semibold">Import সম্পন্ন</span>
          </div>
          <p className="text-sm text-slate-700">
            নতুন যুক্ত {toBnDigits(result.created)} জন · সংশোধিত {toBnDigits(result.updated)} জন · অপরিবর্তিত {toBnDigits(result.unchanged)} · বাদ পড়া ডুপ্লিকেট{" "}
            {toBnDigits(result.skippedDuplicates)} · বাদ পড়া ভুল সারি {toBnDigits(result.skippedErrors)}
          </p>
          <Link href={`${ledgerPath(ledger)}/members`} className="text-sm font-medium text-brand-700 hover:underline">
            {label} তালিকায় যান →
          </Link>
        </Card>
      )}

      {!preview && (
        <Card className="p-5">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <h2 className="font-semibold">১. Template ডাউনলোড করুন</h2>
              <p className="text-sm text-slate-600">Template-এ তিনটি ঘর: নাম, ইউনিট ও শপথের তারিখ। ইউনিটের ড্রপডাউন থাকবে। নতুন সারি থেকে নতুন জনশক্তি যোগ হয়। সবার শপথের তারিখ একসাথে ঠিক করতে “বর্তমান তালিকা Export” নিন, সেই ফাইলেই তারিখগুলো বদলে এখানে Import করুন।</p>
              <div className="flex flex-wrap gap-2">
                <DownloadLink href={`${ledgerApi(ledger)}/template`} label="Template" className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm hover:bg-slate-50">
                  <Download className="size-4" /> Template
                </DownloadLink>
                <DownloadLink href={`${ledgerApi(ledger)}/export?status=ACTIVE`} label="Excel" className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm hover:bg-slate-50">
                  <Download className="size-4" /> বর্তমান তালিকা Export
                </DownloadLink>
              </div>
            </div>
            <label
              className={cn(
                "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 p-6 text-center hover:border-brand-600 hover:bg-brand-50/40",
                loading && "pointer-events-none opacity-60",
              )}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const f = e.dataTransfer.files[0];
                if (f) void upload(f);
              }}
            >
              <Upload className="size-7 text-brand-700" />
              <span className="font-medium">২. Excel ফাইল (.xlsx) নির্বাচন করুন</span>
              <span className="text-xs text-slate-500">অথবা এখানে টেনে আনুন · সর্বোচ্চ ৫ MB</span>
              <input
                ref={fileRef}
                type="file"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="sr-only"
                onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])}
                aria-label="Excel ফাইল নির্বাচন"
              />
              {loading && <span className="text-sm text-slate-600">যাচাই করা হচ্ছে…</span>}
            </label>
          </div>
        </Card>
      )}

      {preview && s && (
        <>
          <Card className="p-4">
            <div className="mb-3 flex items-center gap-2 text-sm text-slate-600">
              <FileSpreadsheet className="size-4" /> {preview.fileName} · মোট {toBnDigits(s.total)} সারি
            </div>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
              {(
                [
                  ["all", "সব", s.total, "slate"],
                  ["new", "নতুন", s.new, "brand"],
                  ["update", "সংশোধন", s.update, "sky"],
                  ["duplicate", "ডুপ্লিকেট", s.duplicate, "amber"],
                  ["error", "ভুল", s.error, "rose"],
                  ["unchanged", "অপরিবর্তিত", s.unchanged, "slate"],
                ] as const
              ).map(([k, l, n, tone]) => (
                <button
                  key={k}
                  onClick={() => setTab(k)}
                  className={cn(
                    "rounded-lg border px-3 py-2 text-left",
                    tab === k ? "border-brand-600 ring-2 ring-brand-600/20" : "border-slate-200",
                    tone === "rose" && n > 0 && "bg-rose-50",
                    tone === "amber" && n > 0 && "bg-amber-50",
                  )}
                  aria-pressed={tab === k}
                >
                  <span className="block text-xs text-slate-500">{l}</span>
                  <span className="text-lg font-semibold">{toBnDigits(n)}</span>
                </button>
              ))}
            </div>
          </Card>

          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs text-slate-500">
                  <tr>
                    <th className="px-3 py-2">সারি</th>
                    <th className="px-3 py-2">অবস্থা</th>
                    <th className="px-3 py-2">নাম</th>
                    <th className="px-3 py-2">ইউনিট</th>
                    <th className="min-w-[18rem] px-3 py-2">বিস্তারিত</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 align-top">
                  {rows.map((r) => (
                    <tr key={r.row} className={cn(r.status === "ERROR" && "bg-rose-50/40", r.status === "DUPLICATE" && "bg-amber-50/40")}>
                      <td className="px-3 py-2 font-mono text-slate-500">{toBnDigits(r.row)}</td>
                      <td className="px-3 py-2">
                        <RowBadge r={r} />
                      </td>
                      <td className="px-3 py-2">
                        <div className="font-medium">{r.values.name || "—"}</div>
                      </td>
                      <td className="px-3 py-2 text-slate-700">{r.values.unit || "—"}</td>
                      <td className="px-3 py-2">
                        {r.errors.length > 0 && (
                          <ul className="space-y-1 text-xs text-rose-700">
                            {r.errors.map((e, i) => (
                              <li key={i}>
                                <span className="font-semibold">[{e.column}]</span> {e.message}
                              </li>
                            ))}
                          </ul>
                        )}
                        {r.changes.length > 0 && (
                          <ul className="space-y-0.5 text-xs">
                            {r.changes.map((c, i) => (
                              <li key={i}>
                                <span className="font-medium">{c.field}:</span> <span className="text-slate-500 line-through">{c.from || "—"}</span> →{" "}
                                <span className="text-sky-800">{c.to || "—"}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                        {r.status === "DUPLICATE" && (
                          <div className="space-y-2">
                            {r.duplicates.length > 0 && <DuplicateList candidates={r.duplicates} />}
                            {r.inFileDuplicates.length > 0 && (
                              <p className="text-xs text-amber-800">ফাইলের সারি {r.inFileDuplicates.map((n) => toBnDigits(n)).join(", ")}-এর সাথে মিল</p>
                            )}
                            <label className="flex items-center gap-2 text-xs font-medium">
                              <input
                                type="checkbox"
                                className="size-4 accent-brand-700"
                                checked={include.has(r.row)}
                                onChange={(e) =>
                                  setInclude((s) => {
                                    const n = new Set(s);
                                    if (e.target.checked) n.add(r.row);
                                    else n.delete(r.row);
                                    return n;
                                  })
                                }
                              />
                              তবুও অন্তর্ভুক্ত করুন
                            </label>
                          </div>
                        )}
                        {r.status === "OK" && r.kind === "NEW" && (
                          <span className="text-xs text-slate-500">
                            {r.values.joiningDate}
                          </span>
                        )}
                        {r.kind === "UNCHANGED" && <span className="text-xs text-slate-400">কোনো পরিবর্তন নেই</span>}
                      </td>
                    </tr>
                  ))}
                  {rows.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-3 py-8 text-center text-slate-500">
                        এই বিভাগে কোনো সারি নেই
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>

          <Card className="sticky bottom-2 flex flex-wrap items-center justify-between gap-3 p-3">
            <div className="space-y-1 text-sm">
              {s.error > 0 && (
                <label className="flex items-center gap-2">
                  <input type="checkbox" className="size-4 accent-brand-700" checked={skipErrors} onChange={(e) => setSkipErrors(e.target.checked)} />
                  {toBnDigits(s.error)}টি ভুল সারি বাদ দিয়ে বাকিগুলো Import করুন
                </label>
              )}
              <p className="text-slate-600">
                Import হবে: <span className="font-semibold">{toBnDigits(willApply)}</span> সারি (উপস্থিতি বা পুরোনো ইতিহাসে কোনো পরিবর্তন হবে না)
              </p>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={cancel} disabled={loading}>
                বাতিল
              </Button>
              <Button onClick={confirm} loading={loading} disabled={blocked || willApply === 0}>
                নিশ্চিত করে Import করুন
              </Button>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

function RowBadge({ r }: { r: PreviewRow }) {
  if (r.status === "ERROR") return <Badge tone="rose">ভুল</Badge>;
  if (r.status === "DUPLICATE") return <Badge tone="amber">ডুপ্লিকেট</Badge>;
  if (r.kind === "NEW") return <Badge tone="brand">নতুন</Badge>;
  if (r.kind === "UPDATE") return <Badge tone="sky">সংশোধন</Badge>;
  return <Badge>অপরিবর্তিত</Badge>;
}
