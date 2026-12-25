import type { Metadata } from "next";
import { ledgerFromSlug } from "@/lib/org-levels";
import { ProgrammesManager } from "./programmes-manager";

export const metadata: Metadata = { title: "প্রোগ্রাম তালিকা" };

export default async function ProgrammesPage({ params }: { params: Promise<{ ledger: string }> }) {
  return <ProgrammesManager ledger={ledgerFromSlug((await params).ledger)!} />;
}
