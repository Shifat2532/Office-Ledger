import type { Metadata } from "next";
import { Suspense } from "react";
import { ledgerFromSlug } from "@/lib/org-levels";
import { Spinner } from "@/components/ui";
import { MultiMonthView } from "./multi-month-view";

export const metadata: Metadata = { title: "একাধিক মাসের রিপোর্ট" };

export default async function MultiMonthPage({ params }: { params: Promise<{ ledger: string }> }) {
  return (
    <Suspense fallback={<Spinner />}>
      <MultiMonthView ledger={ledgerFromSlug((await params).ledger)!} />
    </Suspense>
  );
}
