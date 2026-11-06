import { NextResponse } from "next/server";
import { authedRoute } from "@/server/http";
import { getUnitImpact } from "@/server/services/org";

export const GET = authedRoute<{ id: string }>(async (_req, { auth, params }) =>
  NextResponse.json(await getUnitImpact(auth, params.id)),
);
