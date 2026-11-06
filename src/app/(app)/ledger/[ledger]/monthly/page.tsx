import type { Metadata } from "next";
import { Suspense } from "react";
import { ledgerFromSlug } from "@/lib/org-levels";
import { Spinner } from "@/components/ui";
import { MonthlyView } from "./monthly-view";

export const metadata: Metadata = { title: "মাসিক উপস্থিতি" };

export default async function MonthlyPage({ params }: { params: Promise<{ ledger: string }> }) {
  return (
    <Suspense fallback={<Spinner />}>
      <MonthlyView ledger={ledgerFromSlug((await params).ledger)!} />
    </Suspense>
  );
}
