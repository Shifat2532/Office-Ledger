import { NextResponse } from "next/server";
import { authedRoute } from "@/server/http";
import { archiveProgramme } from "@/server/services/programmes";

export const POST = authedRoute<{ id: string }>(async (_req, { auth, params }) => NextResponse.json(await archiveProgramme(auth, params.id)));
