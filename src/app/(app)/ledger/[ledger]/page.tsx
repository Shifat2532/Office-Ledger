import type { Metadata } from "next";
import { ledgerFromSlug, LEDGER_LABEL } from "@/lib/org-levels";
import { requirePageAuth } from "@/server/auth/page-auth";
import { TakeAttendance } from "./take-attendance";

export async function generateMetadata({ params }: { params: Promise<{ ledger: string }> }): Promise<Metadata> {
  const l = ledgerFromSlug((await params).ledger);
  return { title: l ? `${LEDGER_LABEL[l]} উপস্থিতি` : "লেজার" };
}

/** Opening a ledger goes straight to taking attendance. */
export default async function LedgerIndex({
  params,
  searchParams,
}: {
  params: Promise<{ ledger: string }>;
  searchParams: Promise<{ programme?: string; date?: string }>;
}) {
  await requirePageAuth();
  const q = await searchParams;
  // From "আগের উপস্থিতি": open that programme + date (validated again by the API).
  const initial =
    typeof q.programme === "string" && /^[0-9a-f-]{36}$/i.test(q.programme) && typeof q.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(q.date)
      ? { programmeId: q.programme, date: q.date }
      : undefined;
  return <TakeAttendance ledger={ledgerFromSlug((await params).ledger)!} initial={initial} />;
}
