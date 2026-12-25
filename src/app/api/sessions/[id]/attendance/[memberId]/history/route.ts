import { NextResponse } from "next/server";
import { authedRoute } from "@/server/http";
import { getCellHistory } from "@/server/services/attendance";

export const GET = authedRoute<{ id: string; memberId: string }>(async (_req, { auth, params }) =>
  NextResponse.json({ events: await getCellHistory(auth, params.id, params.memberId) }),
);
