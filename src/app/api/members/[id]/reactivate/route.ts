import { NextResponse } from "next/server";
import { authedRoute, readJson } from "@/server/http";
import { reactivateMember } from "@/server/services/members";

export const POST = authedRoute<{ id: string }>(async (req, { auth, params }) =>
  NextResponse.json(await reactivateMember(auth, params.id, await readJson(req))),
);
