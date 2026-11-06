import { NextResponse } from "next/server";
import { authedRoute, ledgerParam, readJson } from "@/server/http";
import { createSession, listSessions } from "@/server/services/sessions";

type P = { ledger: string };

export const GET = authedRoute<P>(async (req, { auth, params }) =>
  NextResponse.json(await listSessions(auth, ledgerParam(params.ledger), Object.fromEntries(req.nextUrl.searchParams))),
);

export const POST = authedRoute<P>(async (req, { auth, params }) =>
  NextResponse.json(await createSession(auth, ledgerParam(params.ledger), await readJson(req)), { status: 201 }),
);
