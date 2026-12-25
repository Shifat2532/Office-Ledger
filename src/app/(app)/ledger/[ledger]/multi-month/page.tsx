import { redirect } from "next/navigation";

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : "");

/** The multi-month report now lives on the single "রিপোর্ট" page; old links keep working. */
export default async function MultiMonthRedirect({ params, searchParams }: { params: Promise<{ ledger: string }>; searchParams: Promise<SP> }) {
  const { ledger } = await params;
  const sp = await searchParams;
  const q = new URLSearchParams();
  if (/^\d{4}-\d{2}(,\d{4}-\d{2})*$/.test(one(sp.months))) q.set("months", one(sp.months));
  for (const k of ["programme", "unit", "group"]) if (one(sp[k])) q.set(k, one(sp[k]));
  redirect(`/ledger/${encodeURIComponent(ledger)}/report${q.size ? `?${q.toString()}` : ""}`);
}
