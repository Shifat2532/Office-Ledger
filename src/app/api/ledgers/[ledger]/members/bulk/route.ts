import { NextResponse } from "next/server";
import { authedRoute, ledgerParam, readJson } from "@/server/http";
import { bulkCreateMembers } from "@/server/services/members";

export const POST = authedRoute<{ ledger: string }>(async (req, { auth, params }) =>
  NextResponse.json(await bulkCreateMembers(auth, ledgerParam(params.ledger), await readJson(req)), { status: 201 }),
);
