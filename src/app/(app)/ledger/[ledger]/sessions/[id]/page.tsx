import type { Metadata } from "next";
import { ledgerFromSlug } from "@/lib/org-levels";
import { AttendanceSheet } from "./attendance-sheet";

export const metadata: Metadata = { title: "উপস্থিতি শীট" };

export default async function SheetPage({ params }: { params: Promise<{ ledger: string; id: string }> }) {
  const p = await params;
  return <AttendanceSheet ledger={ledgerFromSlug(p.ledger)!} sessionId={p.id} />;
}
