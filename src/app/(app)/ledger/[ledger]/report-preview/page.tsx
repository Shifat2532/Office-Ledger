import type { Metadata } from "next";
import { Suspense } from "react";
import { ledgerFromSlug } from "@/lib/org-levels";
import { Spinner } from "@/components/ui";
import { ReportPreview } from "./report-preview";

export const metadata: Metadata = { title: "রিপোর্ট প্রিভিউ" };

export default async function ReportPreviewPage({ params }: { params: Promise<{ ledger: string }> }) {
  return (
    <Suspense fallback={<Spinner />}>
      <ReportPreview ledger={ledgerFromSlug((await params).ledger)!} />
    </Suspense>
  );
}
