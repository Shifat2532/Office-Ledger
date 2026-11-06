import { NextResponse } from "next/server";
import { authedRoute, readJson } from "@/server/http";
import { deleteNote, updateNote } from "@/server/services/notes";

type P = { id: string };
export const PATCH = authedRoute<P>(async (req, { auth, params }) => NextResponse.json(await updateNote(auth, params.id, await readJson(req))));
export const DELETE = authedRoute<P>(async (_req, { auth, params }) => NextResponse.json(await deleteNote(auth, params.id)));
