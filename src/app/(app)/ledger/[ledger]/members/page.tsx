import type { Metadata } from "next";
import { ledgerFromSlug, LEDGER_LABEL } from "@/lib/org-levels";
import { requirePageAuth } from "@/server/auth/page-auth";
import { Suspense } from "react";
import { Spinner } from "@/components/ui";
import { MembersList } from "./members-list";

export async function generateMetadata({ params }: { params: Promise<{ ledger: string }> }): Promise<Metadata> {
  const l = ledgerFromSlug((await params).ledger);
  return { title: l ? `${LEDGER_LABEL[l]} তালিকা` : "লেজার" };
}

export default async function MembersPage({ params }: { params: Promise<{ ledger: string }> }) {
  const auth = await requirePageAuth();
  return (
    <Suspense fallback={<Spinner />}>
      <MembersList ledger={ledgerFromSlug((await params).ledger)!} scopeLevel={auth.scopeLevel} />
    </Suspense>
  );
}
