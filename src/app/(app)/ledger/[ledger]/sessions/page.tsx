import type { Metadata } from "next";
import { Suspense } from "react";
import { ledgerFromSlug } from "@/lib/org-levels";
import { Spinner } from "@/components/ui";
import { SessionsView } from "./sessions-view";

export const metadata: Metadata = { title: "উপস্থিতি গ্রহণ" };

export default async function SessionsPage({ params }: { params: Promise<{ ledger: string }> }) {
  return (
    <Suspense fallback={<Spinner />}>
      <SessionsView ledger={ledgerFromSlug((await params).ledger)!} />
    </Suspense>
  );
}
