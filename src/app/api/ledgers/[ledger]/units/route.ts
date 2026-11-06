import { NextResponse } from "next/server";
import { authedRoute, ledgerParam } from "@/server/http";
import { unitCounts } from "@/server/services/members";

export const GET = authedRoute<{ ledger: string }>(async (_req, { auth, params }) =>
  NextResponse.json({ units: await unitCounts(auth, ledgerParam(params.ledger)) }),
);
