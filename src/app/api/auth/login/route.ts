import { NextResponse } from "next/server";
import { publicRoute, readJson } from "@/server/http";
import { authenticate } from "@/server/auth/login";
import { cookieOptions, createSession, SESSION_COOKIE } from "@/server/auth/session";

export const POST = publicRoute(
  async (req, { ip }) => {
    const userId = await authenticate(await readJson(req), ip);
    const { token, expiresAt } = await createSession(userId, { ip, userAgent: req.headers.get("user-agent") });
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, token, cookieOptions(expiresAt));
    return res;
  },
  { limit: { key: "login", max: 20, windowMs: 15 * 60 * 1000 } },
);
