import { NextResponse } from "next/server";
import { authedRoute, ledgerParam, readJson } from "@/server/http";
import { addNote, listNotes } from "@/server/services/notes";

type P = { ledger: string };
export const GET = authedRoute<P>(async (req, { auth, params }) =>
  NextResponse.json(await listNotes(auth, ledgerParam(params.ledger), Object.fromEntries(req.nextUrl.searchParams))),
);
export const POST = authedRoute<P>(async (req, { auth, params }) =>
  NextResponse.json(await addNote(auth, ledgerParam(params.ledger), await readJson(req)), { status: 201 }),
);
