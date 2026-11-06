import type { Metadata } from "next";
import { ledgerFromSlug } from "@/lib/org-levels";
import { BulkAdd } from "./bulk-add";

export const metadata: Metadata = { title: "একসাথে যুক্ত করুন" };

export default async function BulkAddPage({ params }: { params: Promise<{ ledger: string }> }) {
  return <BulkAdd ledger={ledgerFromSlug((await params).ledger)!} />;
}
