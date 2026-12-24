"use client";

import Link from "next/link";
import { Eye, FileDown, FileSpreadsheet, Printer } from "lucide-react";
import { BN_MONTHS, toBnDigits } from "@/lib/bn";
import { LEDGER_SLUG, type LedgerKey } from "@/lib/org-levels";
import { Card } from "@/components/ui";
import { ledgerApi } from "./shared";
import { DownloadLink } from "./download-link";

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
            <DownloadLink href={`${base}&format=pdf`} label="PDF" className={`${cls} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>
              <FileDown className="size-4" /> PDF
            </DownloadLink>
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
        <DownloadLink href={`${base}&format=xlsx`} label="Excel" className={`${cls} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>
          <FileSpreadsheet className="size-4" /> Excel
        </DownloadLink>
      </div>
      {!pdfOk && pdf && (
        <p className="max-w-md text-xs text-amber-700" data-testid="pdf-too-large">
          PDF-এর জন্য রিপোর্টটি অনেক বড় (আনুমানিক {toBnDigits(pdf.estimatedPages)} পৃষ্ঠা; সর্বোচ্চ {toBnDigits(pdf.maxPages)})। কম মাস বাছাই করুন, অথবা “প্রিন্ট / PDF হিসেবে সেভ” বা Excel নিন।
        </p>
      )}
    </div>
  );
}

type Note = { id: string; content: string; source?: string };
export type NoteMonth = { year: number; month: number; notes: Record<"KORMOSUCHI" | "PORAMORSHO" | "SIDDHANTO", Note[]> };
const KINDS = [
  { key: "KORMOSUCHI", title: "কর্মসূচি" },
  { key: "PORAMORSHO", title: "পরামর্শসমূহ" },
  { key: "SIDDHANTO", title: "সিদ্ধান্তসমূহ" },
] as const;

/**
 * কর্মসূচি / পরামর্শ / সিদ্ধান্ত of the report, read-only. They are written with each
 * programme on the attendance page; each line names its date and programme. Notes
 * written earlier for a whole month are kept and shown as they were.
 */
export function NotesView({ ledger, notes, multi }: { ledger: LedgerKey; notes: NoteMonth[]; multi: boolean }) {
  const any = notes.some((n) => KINDS.some((k) => n.notes[k.key].length));
  return (
    <div data-testid="report-notes">
      <Card className="p-4">
        <h2 className="mb-1 font-semibold">কর্মসূচি, পরামর্শ ও সিদ্ধান্ত</h2>
        <p className="mb-3 text-xs text-slate-500">
          প্রতিটি প্রোগ্রামের উপস্থিতি নেওয়ার পাতায় লেখা হয়; রিপোর্ট, PDF ও Excel-এ অন্তর্ভুক্ত হয়।{" "}
          <Link href={`/ledger/${LEDGER_SLUG[ledger]}`} className="text-brand-700 underline">
            উপস্থিতি নিন
          </Link>
        </p>
        {!any ? (
          <p className="text-sm text-slate-400">এখনো কিছু লেখা হয়নি।</p>
        ) : (
          <div className="grid gap-4 md:grid-cols-3">
            {KINDS.map((k) => {
              const items = notes.flatMap((n) => n.notes[k.key].map((x) => ({ ...x, label: x.source ?? (multi ? `${BN_MONTHS[n.month - 1]} ${toBnDigits(n.year)}` : "") })));
              return (
                <section key={k.key} data-testid={`notes-${k.key}`}>
                  <h3 className="mb-2 text-sm font-semibold underline underline-offset-4">{k.title}ঃ</h3>
                  {items.length === 0 ? (
                    <p className="text-sm text-slate-400">—</p>
                  ) : (
                    <ol className="space-y-1.5">
                      {items.map((x, i) => (
                        <li key={x.id} className="flex gap-2 rounded-lg bg-slate-50 px-2 py-1.5 text-sm">
                          <span className="text-slate-500">{toBnDigits(i + 1)}।</span>
                          <span className="min-w-0 flex-1 break-words">
                            {x.label && <b className="font-semibold">{x.label}ঃ </b>}
                            {x.content}
                          </span>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
