import { notFound } from "next/navigation";
import { requirePageAuth } from "@/server/auth/page-auth";
import { ledgerFromSlug, ledgersForLevel } from "@/lib/org-levels";
import { LedgerNav } from "./ledger-nav";

export default async function LedgerLayout({ children, params }: { children: React.ReactNode; params: Promise<{ ledger: string }> }) {
  const auth = await requirePageAuth();
  const ledger = ledgerFromSlug((await params).ledger);
  if (!ledger || !ledgersForLevel(auth.scopeLevel).includes(ledger)) notFound();
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4 xl:flex-row xl:gap-6">
      <LedgerNav ledger={ledger} />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
