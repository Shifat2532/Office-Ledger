import { NextResponse } from "next/server";
import { authedRoute, readJson } from "@/server/http";
import { bulkDeactivate } from "@/server/services/members";

export const POST = authedRoute(async (req, { auth }) => NextResponse.json(await bulkDeactivate(auth, await readJson(req))));
