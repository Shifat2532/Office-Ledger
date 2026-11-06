import { NextResponse } from "next/server";
import { authedRoute, readJson } from "@/server/http";
import { bulkTransfer } from "@/server/services/members";

export const POST = authedRoute(async (req, { auth }) => NextResponse.json(await bulkTransfer(auth, await readJson(req))));
