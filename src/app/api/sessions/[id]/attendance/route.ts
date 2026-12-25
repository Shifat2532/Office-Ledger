import { NextResponse } from "next/server";
import { authedRoute, readJson } from "@/server/http";
import { saveAttendance } from "@/server/services/attendance";

export const POST = authedRoute<{ id: string }>(async (req, { auth, params }) => NextResponse.json(await saveAttendance(auth, params.id, await readJson(req))));
