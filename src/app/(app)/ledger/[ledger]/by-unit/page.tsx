import type { Metadata } from "next";
import { ledgerFromSlug } from "@/lib/org-levels";
import { ByUnit } from "./by-unit";

export const metadata: Metadata = { title: "স্তরভিত্তিক তালিকা" };

export default async function ByUnitPage({ params }: { params: Promise<{ ledger: string }> }) {
  return <ByUnit ledger={ledgerFromSlug((await params).ledger)!} />;
}
