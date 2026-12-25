import { NextResponse } from "next/server";
import { authedRoute, readJson } from "@/server/http";
import { getMember, updateMember } from "@/server/services/members";

type P = { id: string };
export const GET = authedRoute<P>(async (_req, { auth, params }) => NextResponse.json(await getMember(auth, params.id)));
export const PATCH = authedRoute<P>(async (req, { auth, params }) => NextResponse.json(await updateMember(auth, params.id, await readJson(req))));
