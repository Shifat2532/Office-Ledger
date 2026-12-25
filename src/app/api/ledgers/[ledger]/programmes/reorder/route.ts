import { NextResponse } from "next/server";
import { authedRoute, ledgerParam, readJson } from "@/server/http";
import { reorderProgrammes } from "@/server/services/programmes";

export const POST = authedRoute<{ ledger: string }>(async (req, { auth, params }) =>
  NextResponse.json(await reorderProgrammes(auth, ledgerParam(params.ledger), await readJson(req))),
);
