import { NextResponse } from "next/server";
import { authedRoute, readJson } from "@/server/http";
import { reorderUnits } from "@/server/services/org";

/** Saves the order of one ledger's units: { ledgerType, ids: [...] } top to bottom. */
export const PUT = authedRoute(async (req, { auth }) => NextResponse.json(await reorderUnits(auth, await readJson(req))));
