import { NextResponse } from "next/server";
import { authedRoute, readJson } from "@/server/http";
import { changePassword } from "@/server/auth/password-change";

export const POST = authedRoute(async (req, { auth }) => NextResponse.json(await changePassword(auth, await readJson(req))));
