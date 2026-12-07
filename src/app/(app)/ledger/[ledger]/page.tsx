import type { Metadata } from "next";
import { ledgerFromSlug, LEDGER_LABEL } from "@/lib/org-levels";
import { requirePageAuth } from "@/server/auth/page-auth";
import { TakeAttendance } from "./take-attendance";

export async function generateMetadata({ params }: { params: Promise<{ ledger: string }> }): Promise<Metadata> {
  const l = ledgerFromSlug((await params).ledger);
  return { title: l ? `${LEDGER_LABEL[l]} উপস্থিতি` : "লেজার" };
}

/** Opening a ledger goes straight to taking attendance. */
export default async function LedgerIndex({ params }: { params: Promise<{ ledger: string }> }) {
  await requirePageAuth();
  return <TakeAttendance ledger={ledgerFromSlug((await params).ledger)!} />;
}
