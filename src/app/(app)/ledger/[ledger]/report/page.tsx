import type { Metadata } from "next";
import { Suspense } from "react";
import { ledgerFromSlug } from "@/lib/org-levels";
import { Spinner } from "@/components/ui";
import { ReportView } from "./report-view";

export const metadata: Metadata = { title: "রিপোর্ট" };

export default async function ReportPage({ params }: { params: Promise<{ ledger: string }> }) {
  return (
    <Suspense fallback={<Spinner />}>
      <ReportView ledger={ledgerFromSlug((await params).ledger)!} />
    </Suspense>
  );
}
