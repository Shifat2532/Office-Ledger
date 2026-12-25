import { NextResponse, type NextRequest } from "next/server";
import { AppError } from "./errors";
import { resolveSession, SESSION_COOKIE, type AuthContext } from "./auth/session";
import { rateLimit } from "./rate-limit";
import { ledgerFromSlug } from "@/lib/org-levels";

const HEADER_NAME = /^[a-z0-9-]{1,64}$/;

/**
 * The caller's IP, used for rate limiting and the audit log.
 * - CLIENT_IP_HEADER set (e.g. "true-client-ip" on Render, whose proxy keeps any
 *   client-supplied X-Forwarded-For and only appends to it): that header, which the
 *   platform edge writes itself. Falls back to the rules below if it is absent.
 * - Otherwise the first X-Forwarded-For entry (correct behind Caddy, which replaces
 *   a client-supplied value), then X-Real-IP.
 */
export function clientIp(req: NextRequest): string | null {
  const name = process.env.CLIENT_IP_HEADER?.trim().toLowerCase();
  if (name && HEADER_NAME.test(name)) {
    const v = req.headers.get(name)?.split(",")[0]?.trim();
    if (v) return v;
  }
  const fwd = req.headers.get("x-forwarded-for");
  return (fwd ? fwd.split(",")[0]!.trim() : req.headers.get("x-real-ip")) || null;
}

/**
 * CSRF defence for state-changing requests: the Origin header must match this
 * app (APP_ORIGIN or the Host header). Combined with SameSite=Lax cookies and a
 * JSON-only body requirement this blocks cross-site form/fetch submissions.
 */
function checkOrigin(req: NextRequest) {
  const origin = req.headers.get("origin");
  if (!origin) throw new AppError("BAD_ORIGIN", "অনুরোধের উৎস যাচাই করা যায়নি");
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    throw new AppError("BAD_ORIGIN", "অনুরোধের উৎস যাচাই করা যায়নি");
  }
  const allowed = new Set<string>();
  const reqHost = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (reqHost) allowed.add(reqHost);
  if (process.env.APP_ORIGIN) {
    try {
      allowed.add(new URL(process.env.APP_ORIGIN).host);
    } catch {
      /* ignore malformed env */
    }
  }
  if (!allowed.has(host)) throw new AppError("BAD_ORIGIN", "অনুরোধের উৎস যাচাই করা যায়নি");
}

export async function readJson(req: NextRequest): Promise<unknown> {
  const ct = req.headers.get("content-type") ?? "";
  if (!ct.includes("application/json")) throw new AppError("VALIDATION", "JSON ফরম্যাটে তথ্য পাঠাতে হবে");
  const text = await req.text();
  if (text.length > 2_000_000) throw new AppError("VALIDATION", "তথ্যের আকার অনেক বড়");
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new AppError("VALIDATION", "অবৈধ JSON");
  }
}

export function errorResponse(e: unknown) {
  if (e instanceof AppError) {
    return NextResponse.json({ error: { code: e.code, message: e.message, details: e.details } }, { status: e.status });
  }
  console.error(e);
  return NextResponse.json(
    { error: { code: "INTERNAL", message: "সার্ভারে একটি অপ্রত্যাশিত সমস্যা হয়েছে" } },
    { status: 500 },
  );
}

type Handler<P> = (req: NextRequest, ctx: { params: P; ip: string | null }) => Promise<Response>;
type AuthedHandler<P> = (req: NextRequest, ctx: { params: P; ip: string | null; auth: AuthContext }) => Promise<Response>;

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Wraps a public route handler with origin checks, rate limiting and error mapping. */
export function publicRoute<P = Record<string, string>>(
  handler: Handler<P>,
  opts: { limit?: { key: string; max: number; windowMs: number } } = {},
) {
  return async (req: NextRequest, routeCtx: { params: Promise<P> }) => {
    try {
      if (MUTATING.has(req.method)) checkOrigin(req);
      const ip = clientIp(req);
      if (opts.limit) rateLimit(`${opts.limit.key}:${ip ?? "unknown"}`, opts.limit.max, opts.limit.windowMs);
      return await handler(req, { params: await routeCtx.params, ip });
    } catch (e) {
      return errorResponse(e);
    }
  };
}

/** Like publicRoute but requires a valid session; the auth context is passed in. */
export function authedRoute<P = Record<string, string>>(handler: AuthedHandler<P>) {
  return publicRoute<P>(async (req, c) => {
    const auth = await resolveSession(req.cookies.get(SESSION_COOKIE)?.value);
    if (!auth) throw new AppError("UNAUTHENTICATED", "অনুগ্রহ করে আবার লগইন করুন");
    return handler(req, { ...c, auth: { ...auth, ip: c.ip } });
  });
}

export function ledgerParam(slug: string) {
  const l = ledgerFromSlug(slug);
  if (!l) throw new AppError("NOT_FOUND", "লেজার পাওয়া যায়নি");
  return l;
}

/**
 * Content-Disposition with a plain ASCII file name. (Some Chromium builds discard
 * RFC 5987 non-ASCII names and save as "download", so names are kept ASCII.)
 */
export function attachment(fileName: string, inline = false) {
  const safe = fileName.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-+/g, "-");
  return `${inline ? "inline" : "attachment"}; filename="${safe}"`;
}

export function xlsxResponse(buf: Buffer, fileName: string) {
  return new Response(new Uint8Array(buf), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": attachment(fileName),
      "cache-control": "no-store",
    },
  });
}
