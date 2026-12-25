import { NextResponse } from "next/server";
import { z } from "zod";
import { authedRoute, ledgerParam, readJson } from "@/server/http";
import { parse } from "@/server/validate";
import { assertLedgerAllowed } from "@/server/services/scope";
import { checkDuplicates } from "@/server/services/members";

const schema = z.object({
  name: z.string().max(200),
  mobile: z.string().max(40).nullish(),
  orgUnitId: z.string().uuid(),
  excludePersonId: z.string().uuid().optional(),
});

export const POST = authedRoute<{ ledger: string }>(async (req, { auth, params }) => {
  const ledger = ledgerParam(params.ledger);
  assertLedgerAllowed(auth, ledger);
  return NextResponse.json({ candidates: await checkDuplicates(auth, ledger, parse(schema, await readJson(req))) });
});
