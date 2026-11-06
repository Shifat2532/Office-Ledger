import { NextResponse } from "next/server";
import { publicRoute } from "@/server/http";
import { revokeSession, SESSION_COOKIE } from "@/server/auth/session";

export const POST = publicRoute(async (req) => {
  await revokeSession(req.cookies.get(SESSION_COOKIE)?.value);
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, "", { path: "/", expires: new Date(0), httpOnly: true, sameSite: "lax" });
  return res;
});
