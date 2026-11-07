"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Check, Eye, FileDown, FileSpreadsheet, Pencil, Plus, Printer, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { toBnDigits } from "@/lib/bn";
import { LEDGER_SLUG, type LedgerKey } from "@/lib/org-levels";
import { Button, Card, Input, Spinner } from "@/components/ui";
import { ledgerApi } from "./shared";

/** Preview / PDF / Print / Excel buttons for a report query string (without format). */
export function ReportActions({
  ledger,
  kind,
  query,
  disabled,
  pdf,
}: {
  ledger: LedgerKey;
  kind: "monthly" | "multi";
  query: string;
  disabled?: boolean;
  pdf?: { allowed: boolean; estimatedPages: number; maxPages: number };
}) {
  const base = `${ledgerApi(ledger)}/reports/${kind}?${query}`;
  const cls = "inline-flex h-10 items-center gap-2 rounded-lg px-4 text-sm font-medium";
  if (disabled) return null;
  const pdfOk = pdf?.allowed !== false;
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap gap-2">
        {pdfOk ? (
          <>
            <Link href={`/ledger/${LEDGER_SLUG[ledger]}/report-preview?kind=${kind}&${query}`} className={`${cls} bg-brand-700 text-white hover:bg-brand-800`}>
              <Eye className="size-4" /> PDF প্রিভিউ
            </Link>
            <a href={`${base}&format=pdf`} className={`${cls} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>
              <FileDown className="size-4" /> PDF
            </a>
          </>
        ) : (
          <span className={`${cls} cursor-not-allowed border border-slate-200 bg-slate-100 text-slate-400`} aria-disabled="true" data-testid="pdf-disabled">
            <FileDown className="size-4" /> PDF
          </span>
        )}
        <a
          href={`${base}&format=print`}
          target="_blank"
          rel="noopener"
          className={`${cls} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}
          data-testid="print-report"
        >
          <Printer className="size-4" /> প্রিন্ট / PDF হিসেবে সেভ
        </a>
        <a href={`${base}&format=xlsx`} className={`${cls} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>
          <FileSpreadsheet className="size-4" /> Excel
        </a>
      </div>
      {!pdfOk && pdf && (
        <p className="max-w-md text-xs text-amber-700" data-testid="pdf-too-large">
          PDF-এর জন্য রিপোর্টটি অনেক বড় (আনুমানিক {toBnDigits(pdf.estimatedPages)} পৃষ্ঠা; সর্বোচ্চ {toBnDigits(pdf.maxPages)})। ইউনিট বা প্রোগ্রাম ফিল্টার দিন, কম মাস বাছাই করুন, অথবা “প্রিন্ট / PDF হিসেবে সেভ” বা Excel নিন।
        </p>
      )}
    </div>
  );
}

type Note = { id: string; content: string; sortOrder: number };
type Notes = { KORMOSUCHI: Note[]; PORAMORSHO: Note[]; SIDDHANTO: Note[] };
const KINDS: { key: keyof Notes; title: string }[] = [
  { key: "KORMOSUCHI", title: "কর্মসূচি" },
  { key: "PORAMORSHO", title: "পরামর্শসমূহ" },
  { key: "SIDDHANTO", title: "সিদ্ধান্তসমূহ" },
];

/** কর্মসূচি / পরামর্শ / সিদ্ধান্ত editor for one month (add, edit, delete). */
export function NotesEditor({ ledger, year, month, onChanged }: { ledger: LedgerKey; year: number; month: number; onChanged?: () => void }) {
  const [notes, setNotes] = useState<Notes | null>(null);
  const load = useCallback(async () => {
    try {
      setNotes((await api<{ notes: Notes }>(`${ledgerApi(ledger)}/report-notes?year=${year}&month=${month}`)).notes);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "লোড করা যায়নি");
    }
  }, [ledger, year, month]);
  useEffect(() => {
    setNotes(null);
    void load();
  }, [load]);

  const changed = async () => {
    await load();
    onChanged?.();
  };

  return (
    <Card className="p-4">
      <h2 className="mb-1 font-semibold">কর্মসূচি, পরামর্শ ও সিদ্ধান্ত</h2>
      <p className="mb-3 text-xs text-slate-500">এই মাসের রিপোর্ট ও PDF-এ অন্তর্ভুক্ত হবে। পরিবর্তন অডিট লগে সংরক্ষিত হয়।</p>
      {!notes ? (
        <Spinner />
      ) : (
        <div className="grid gap-4 md:grid-cols-3">
          {KINDS.map((k) => (
            <NoteColumn key={k.key} ledger={ledger} year={year} month={month} kind={k.key} title={k.title} items={notes[k.key]} onChanged={changed} />
          ))}
        </div>
      )}
    </Card>
  );
}

function NoteColumn({
  ledger,
  year,
  month,
  kind,
  title,
  items,
  onChanged,
}: {
  ledger: LedgerKey;
  year: number;
  month: number;
  kind: keyof Notes;
  title: string;
  items: Note[];
  onChanged: () => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      await onChanged();
      return true;
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "সম্পন্ন করা যায়নি");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async () => {
    if (!text.trim()) return;
    if (await run(() => api(`${ledgerApi(ledger)}/report-notes`, { body: { year, month, kind, content: text } }), "যুক্ত হয়েছে")) setText("");
  };
  return (
    <section data-testid={`notes-${kind}`}>
      <h3 className="mb-2 text-sm font-semibold underline underline-offset-4">{title}ঃ</h3>
      <ol className="space-y-1.5">
        {items.map((n, i) => (
          <li key={n.id} className="group flex items-start gap-2 rounded-lg bg-slate-50 px-2 py-1.5 text-sm">
            <span className="text-slate-500">{toBnDigits(i + 1)}।</span>
            {editing?.id === n.id ? (
              <div className="flex flex-1 gap-1">
                <Input
                  aria-label={`${title} সম্পাদনা`}
                  className="h-8"
                  value={editing.text}
                  onChange={(e) => setEditing({ id: n.id, text: e.target.value })}
                  onKeyDown={(e) => e.key === "Enter" && run(() => api(`/api/report-notes/${n.id}`, { method: "PATCH", body: { content: editing.text } }), "সংশোধন হয়েছে").then((ok) => ok && setEditing(null))}
                />
                <button
                  className="rounded p-1 text-emerald-700 hover:bg-emerald-50"
                  aria-label="সংরক্ষণ"
                  onClick={() => run(() => api(`/api/report-notes/${n.id}`, { method: "PATCH", body: { content: editing.text } }), "সংশোধন হয়েছে").then((ok) => ok && setEditing(null))}
                >
                  <Check className="size-4" />
                </button>
                <button className="rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="বাতিল" onClick={() => setEditing(null)}>
                  <X className="size-4" />
                </button>
              </div>
            ) : (
              <>
                <span className="flex-1 break-words">{n.content}</span>
                <button className="rounded p-1 text-slate-400 hover:bg-white hover:text-slate-700" aria-label={`${title} ${i + 1} সম্পাদনা`} onClick={() => setEditing({ id: n.id, text: n.content })}>
                  <Pencil className="size-3.5" />
                </button>
                <button
                  className="rounded p-1 text-slate-400 hover:bg-white hover:text-rose-600"
                  aria-label={`${title} ${i + 1} মুছুন`}
                  onClick={() => window.confirm("এই লেখাটি মুছে ফেলবেন?") && run(() => api(`/api/report-notes/${n.id}`, { method: "DELETE" }), "মুছে ফেলা হয়েছে")}
                >
                  <Trash2 className="size-3.5" />
                </button>
              </>
            )}
          </li>
        ))}
      </ol>
      <div className="mt-2 flex gap-1">
        <Input aria-label={`নতুন ${title}`} className="h-9" placeholder="নতুন লিখুন…" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
        <Button size="sm" className="h-9" onClick={add} loading={busy} aria-label={`${title} যুক্ত করুন`}>
          <Plus className="size-4" />
        </Button>
      </div>
    </section>
  );
}
