import { NextResponse } from "next/server";
import { authedRoute, ledgerParam, readJson } from "@/server/http";
import { createMember, listMembers } from "@/server/services/members";

type P = { ledger: string };

export const GET = authedRoute<P>(async (req, { auth, params }) =>
  NextResponse.json(await listMembers(auth, ledgerParam(params.ledger), Object.fromEntries(req.nextUrl.searchParams))),
);

export const POST = authedRoute<P>(async (req, { auth, params }) =>
  NextResponse.json(await createMember(auth, ledgerParam(params.ledger), await readJson(req)), { status: 201 }),
);
