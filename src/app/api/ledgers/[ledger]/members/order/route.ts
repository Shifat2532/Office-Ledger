import { NextResponse } from "next/server";
import { authedRoute, ledgerParam, readJson } from "@/server/http";
import { getMemberOrder, reorderMembers } from "@/server/services/members";

type P = { ledger: string };

/** Active people of the ledger in display order (for the "arrange order" page). */
export const GET = authedRoute<P>(async (_req, { auth, params }) => NextResponse.json(await getMemberOrder(auth, ledgerParam(params.ledger))));

/** Saves a new order: { ids: [...] } top to bottom. */
export const PUT = authedRoute<P>(async (req, { auth, params }) => NextResponse.json(await reorderMembers(auth, ledgerParam(params.ledger), await readJson(req))));
