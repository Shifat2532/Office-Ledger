import { NextResponse } from "next/server";
import { authedRoute, ledgerParam, readJson } from "@/server/http";
import { createProgramme, listProgrammes } from "@/server/services/programmes";

type P = { ledger: string };

export const GET = authedRoute<P>(async (req, { auth, params }) =>
  NextResponse.json({ programmes: await listProgrammes(auth, ledgerParam(params.ledger), Object.fromEntries(req.nextUrl.searchParams)) }),
);

export const POST = authedRoute<P>(async (req, { auth, params }) =>
  NextResponse.json(await createProgramme(auth, ledgerParam(params.ledger), await readJson(req)), { status: 201 }),
);
