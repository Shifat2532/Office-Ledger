import { NextResponse } from "next/server";
import { authedRoute, readJson } from "@/server/http";
import { deleteUnit, renameUnit } from "@/server/services/org";

type P = { id: string };

export const PATCH = authedRoute<P>(async (req, { auth, params }) =>
  NextResponse.json(await renameUnit(auth, params.id, await readJson(req))),
);

export const DELETE = authedRoute<P>(async (_req, { auth, params }) => NextResponse.json(await deleteUnit(auth, params.id)));
