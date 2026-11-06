import { NextResponse } from "next/server";
import { publicRoute, readJson } from "@/server/http";
import { signup } from "@/server/services/account";
import { cookieOptions, createSession, SESSION_COOKIE } from "@/server/auth/session";

export const POST = publicRoute(
  async (req, { ip }) => {
    const result = await signup(await readJson(req), ip);
    const { token, expiresAt } = await createSession(result.userId, { ip, userAgent: req.headers.get("user-agent") });
    const res = NextResponse.json({ ok: true, unitCount: result.unitCount }, { status: 201 });
    res.cookies.set(SESSION_COOKIE, token, cookieOptions(expiresAt));
    return res;
  },
  { limit: { key: "signup", max: 10, windowMs: 60 * 60 * 1000 } },
);
