import { NextResponse } from "next/server";
import { authedRoute, ledgerParam } from "@/server/http";
import { getPeriods } from "@/server/services/sessions";

export const GET = authedRoute<{ ledger: string }>(async (_req, { auth, params }) => NextResponse.json(await getPeriods(auth, ledgerParam(params.ledger))));
