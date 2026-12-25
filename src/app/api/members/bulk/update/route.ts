import { NextResponse } from "next/server";
import { authedRoute, readJson } from "@/server/http";
import { bulkUpdate } from "@/server/services/members";

export const POST = authedRoute(async (req, { auth }) => NextResponse.json(await bulkUpdate(auth, await readJson(req))));
