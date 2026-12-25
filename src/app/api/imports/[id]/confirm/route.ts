import { NextResponse } from "next/server";
import { authedRoute, readJson } from "@/server/http";
import { confirmImport } from "@/server/services/excel";

export const POST = authedRoute<{ id: string }>(async (req, { auth, params }) =>
  NextResponse.json(await confirmImport(auth, params.id, await readJson(req))),
);
