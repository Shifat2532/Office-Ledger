import { NextResponse } from "next/server";
import { authedRoute } from "@/server/http";
import { getMemberHistory } from "@/server/services/members";

export const GET = authedRoute<{ id: string }>(async (_req, { auth, params }) => NextResponse.json(await getMemberHistory(auth, params.id)));
