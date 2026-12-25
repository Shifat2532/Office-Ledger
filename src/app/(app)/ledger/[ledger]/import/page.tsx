import type { Metadata } from "next";
import { ledgerFromSlug } from "@/lib/org-levels";
import { ImportWizard } from "./import-wizard";

export const metadata: Metadata = { title: "Excel Import" };

export default async function ImportPage({ params }: { params: Promise<{ ledger: string }> }) {
  return <ImportWizard ledger={ledgerFromSlug((await params).ledger)!} />;
}
