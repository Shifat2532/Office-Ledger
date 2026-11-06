import { NextResponse } from "next/server";
import { authedRoute } from "@/server/http";
import { restoreUnit } from "@/server/services/org";

export const POST = authedRoute<{ id: string }>(async (_req, { auth, params }) =>
  NextResponse.json(await restoreUnit(auth, params.id)),
);
