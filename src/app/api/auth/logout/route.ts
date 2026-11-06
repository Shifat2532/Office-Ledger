import { NextResponse } from "next/server";
import { publicRoute } from "@/server/http";
import { revokeSession, SESSION_COOKIE } from "@/server/auth/session";
import { audit } from "@/server/audit";
import { db } from "@/server/db";

export const POST = publicRoute(async (req, { ip }) => {
  const user = await revokeSession(req.cookies.get(SESSION_COOKIE)?.value);
  if (user) await audit(db, { accountId: user.accountId, userId: user.id, ip }, "auth.logout", "user", user.id);
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, "", { path: "/", expires: new Date(0), httpOnly: true, sameSite: "lax" });
  return res;
});
