import { NextResponse } from "next/server";
import { authedRoute, ledgerParam, readJson } from "@/server/http";
import { getTakeSheet, takeAttendance } from "@/server/services/take-attendance";

type P = { ledger: string };

/** Everyone to mark for ?programmeId=&date= (the saved session, or a fresh roster). */
export const GET = authedRoute<P>(async (req, { auth, params }) =>
  NextResponse.json(await getTakeSheet(auth, ledgerParam(params.ledger), Object.fromEntries(req.nextUrl.searchParams)), { headers: { "cache-control": "no-store" } }),
);

/** Saves { programmeId, heldOn, changes: [{ memberId, status, note, expectedVersion }] }. */
export const POST = authedRoute<P>(async (req, { auth, params }) => NextResponse.json(await takeAttendance(auth, ledgerParam(params.ledger), await readJson(req))));
