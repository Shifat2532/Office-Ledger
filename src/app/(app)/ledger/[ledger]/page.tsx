import { redirect } from "next/navigation";

export default async function LedgerIndex({ params }: { params: Promise<{ ledger: string }> }) {
  redirect(`/ledger/${(await params).ledger}/members`);
}
