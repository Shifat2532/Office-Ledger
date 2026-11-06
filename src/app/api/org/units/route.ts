import { NextResponse } from "next/server";
import { authedRoute, readJson } from "@/server/http";
import { addUnits, listUnits } from "@/server/services/org";

export const GET = authedRoute(async (req, { auth }) => {
  const includeArchived = req.nextUrl.searchParams.get("archived") === "1";
  return NextResponse.json({ units: await listUnits(auth, { includeArchived }) });
});

export const POST = authedRoute(async (req, { auth }) =>
  NextResponse.json({ units: await addUnits(auth, await readJson(req)) }, { status: 201 }),
);
