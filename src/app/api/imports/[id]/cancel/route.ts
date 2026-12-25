import { NextResponse } from "next/server";
import { authedRoute } from "@/server/http";
import { cancelImport } from "@/server/services/excel";

export const POST = authedRoute<{ id: string }>(async (_req, { auth, params }) => NextResponse.json(await cancelImport(auth, params.id)));
