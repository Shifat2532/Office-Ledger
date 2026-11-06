import { NextResponse } from "next/server";
import { authedRoute } from "@/server/http";
import { getSheet } from "@/server/services/attendance";

export const GET = authedRoute<{ id: string }>(async (_req, { auth, params }) =>
  NextResponse.json(await getSheet(auth, params.id), { headers: { "cache-control": "no-store" } }),
);
