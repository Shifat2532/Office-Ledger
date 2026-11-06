import { NextResponse } from "next/server";
import { authedRoute, readJson } from "@/server/http";
import { deleteProgramme, updateProgramme } from "@/server/services/programmes";

type P = { id: string };
export const PATCH = authedRoute<P>(async (req, { auth, params }) => NextResponse.json(await updateProgramme(auth, params.id, await readJson(req))));
export const DELETE = authedRoute<P>(async (_req, { auth, params }) => NextResponse.json(await deleteProgramme(auth, params.id)));
