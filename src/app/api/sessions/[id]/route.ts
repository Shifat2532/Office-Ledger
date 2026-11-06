import { NextResponse } from "next/server";
import { authedRoute, readJson } from "@/server/http";
import { deleteSession, updateSession } from "@/server/services/sessions";

type P = { id: string };
export const PATCH = authedRoute<P>(async (req, { auth, params }) => NextResponse.json(await updateSession(auth, params.id, await readJson(req))));
export const DELETE = authedRoute<P>(async (_req, { auth, params }) => NextResponse.json(await deleteSession(auth, params.id)));
