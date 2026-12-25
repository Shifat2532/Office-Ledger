"use client";

import Link from "next/link";
import { DownloadLink } from "@/components/ledger/download-link";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, FileDown, FileSpreadsheet, Loader2, Printer } from "lucide-react";
import { LEDGER_LABEL, type LedgerKey } from "@/lib/org-levels";
import { ledgerApi, ledgerPath } from "@/components/ledger/shared";

/** Shows exactly the document that will be printed to PDF, before downloading. */
export function ReportPreview({ ledger }: { ledger: LedgerKey }) {
  const sp = useSearchParams();
  const kind = sp.get("kind") === "multi" ? "multi" : "monthly";
  const q = new URLSearchParams(sp.toString());
  q.delete("kind");
  const query = q.toString();
  const src = `${ledgerApi(ledger)}/reports/${kind}?${query}`;
  const [loaded, setLoaded] = useState(false);
  const back =
    kind === "monthly"
      ? `${ledgerPath(ledger)}/report?months=${q.get("year") ?? ""}-${(q.get("month") ?? "").padStart(2, "0")}${q.get("programmeId") ? `&programme=${q.get("programmeId")}` : ""}${q.get("unitId") ? `&unit=${q.get("unitId")}` : ""}${q.get("group") ? `&group=${q.get("group")}` : ""}`
      : `${ledgerPath(ledger)}/report?months=${q.get("months") ?? ""}${q.get("programmeId") ? `&programme=${q.get("programmeId")}` : ""}${q.get("unitId") ? `&unit=${q.get("unitId")}` : ""}${q.get("group") ? `&group=${q.get("group")}` : ""}`;
  const btn = "inline-flex h-10 items-center gap-2 rounded-lg px-4 text-sm font-medium";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href={back} className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-brand-700">
          <ArrowLeft className="size-4" /> রিপোর্টে ফিরে যান
        </Link>
        <div className="flex flex-wrap gap-2">
          <DownloadLink href={`${src}&format=pdf`} label="PDF" className={`${btn} bg-brand-700 text-white hover:bg-brand-800`}>
            <FileDown className="size-4" /> PDF ডাউনলোড
          </DownloadLink>
          <a
            href={`${src}&format=print`}
            target="_blank"
            rel="noopener"
            className={`${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}
            data-testid="print-report"
          >
            <Printer className="size-4" /> প্রিন্ট / PDF হিসেবে সেভ
          </a>
          <DownloadLink href={`${src}&format=xlsx`} label="Excel" className={`${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>
            <FileSpreadsheet className="size-4" /> Excel
          </DownloadLink>
        </div>
      </div>
      <p className="text-sm text-slate-500">
        {LEDGER_LABEL[ledger]} — {kind === "monthly" ? "মাসিক" : "একাধিক মাসের"} রিপোর্টের প্রিভিউ (A4; ১২টির বেশি প্রোগ্রাম হলে আড়াআড়ি)। PDF-এ ও “প্রিন্ট / PDF হিসেবে সেভ”-এ হুবহু এই বিন্যাস থাকবে; প্রতি পৃষ্ঠার নিচে পৃষ্ঠা নম্বর যুক্ত হবে। প্রিন্ট বোতাম নতুন ট্যাবে আপনার ব্রাউজারের প্রিন্ট উইন্ডো খোলে।
      </p>
      <div className="relative overflow-auto rounded-xl border border-slate-300 bg-slate-200 p-2 sm:p-4">
        {!loaded && (
          <div className="absolute inset-0 flex items-center justify-center text-sm text-slate-600">
            <Loader2 className="mr-2 size-5 animate-spin" /> প্রিভিউ তৈরি হচ্ছে…
          </div>
        )}
        <iframe
          title="রিপোর্ট প্রিভিউ"
          src={`${src}&format=html`}
          onLoad={() => setLoaded(true)}
          sandbox=""
          className="mx-auto block h-[75vh] w-[1123px] max-w-none bg-white shadow-lg"
        />
      </div>
    </div>
  );
}
