import { NextResponse } from "next/server";
import { authedRoute, ledgerParam } from "@/server/http";
import { getMonthly } from "@/server/services/attendance";

export const GET = authedRoute<{ ledger: string }>(async (req, { auth, params }) =>
  NextResponse.json(await getMonthly(auth, ledgerParam(params.ledger), Object.fromEntries(req.nextUrl.searchParams)), {
    headers: { "cache-control": "no-store" },
  }),
);
