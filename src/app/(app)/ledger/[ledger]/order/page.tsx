import type { Metadata } from "next";
import { ledgerFromSlug, LEDGER_LABEL } from "@/lib/org-levels";
import { requirePageAuth } from "@/server/auth/page-auth";
import { OrderEditor } from "./order-editor";

export async function generateMetadata({ params }: { params: Promise<{ ledger: string }> }): Promise<Metadata> {
  const l = ledgerFromSlug((await params).ledger);
  return { title: l ? `${LEDGER_LABEL[l]} তালিকার ক্রম` : "লেজার" };
}

export default async function OrderPage({ params }: { params: Promise<{ ledger: string }> }) {
  await requirePageAuth();
  return <OrderEditor ledger={ledgerFromSlug((await params).ledger)!} />;
}
