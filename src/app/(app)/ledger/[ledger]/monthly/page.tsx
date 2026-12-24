import { redirect } from "next/navigation";

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : "");

/** The monthly report now lives on the single "রিপোর্ট" page; old links keep working. */
export default async function MonthlyRedirect({ params, searchParams }: { params: Promise<{ ledger: string }>; searchParams: Promise<SP> }) {
  const { ledger } = await params;
  const sp = await searchParams;
  const q = new URLSearchParams();
  const y = Number(one(sp.year));
  const m = Number(one(sp.month));
  if (y >= 2000 && y <= 2100 && m >= 1 && m <= 12) q.set("months", `${y}-${String(m).padStart(2, "0")}`);
  for (const k of ["programme", "unit", "group"]) if (one(sp[k])) q.set(k, one(sp[k]));
  redirect(`/ledger/${encodeURIComponent(ledger)}/report${q.size ? `?${q.toString()}` : ""}`);
}
