import type { Metadata } from "next";
import { requirePageAuth } from "@/server/auth/page-auth";
import { ledgerFromSlug } from "@/lib/org-levels";
import { MemberDetail } from "./member-detail";

export const metadata: Metadata = { title: "জনশক্তির বিস্তারিত" };

export default async function MemberPage({ params }: { params: Promise<{ ledger: string; id: string }> }) {
  const auth = await requirePageAuth();
  const p = await params;
  return <MemberDetail ledger={ledgerFromSlug(p.ledger)!} id={p.id} scopeLevel={auth.scopeLevel} />;
}
