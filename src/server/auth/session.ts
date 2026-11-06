import { createHash, randomBytes } from "node:crypto";
import { db } from "../db";
import type { OrgLevel, UserRole } from "@prisma/client";

export const SESSION_COOKIE = "ol_session";
const DAY_MS = 24 * 60 * 60 * 1000;

export function sessionTtlMs(): number {
  const days = Number(process.env.SESSION_TTL_DAYS ?? 7);
  return (Number.isFinite(days) && days > 0 ? days : 7) * DAY_MS;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function cookieOptions(expires: Date) {
  return {
    httpOnly: true,
    secure: process.env.COOKIE_SECURE === "true",
    sameSite: "lax" as const,
    path: "/",
    expires,
  };
}

/** Creates a session and returns the raw token for the cookie. */
export async function createSession(userId: string, meta: { ip?: string | null; userAgent?: string | null } = {}) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + sessionTtlMs());
  await db.authSession.create({
    data: {
      id: hashToken(token),
      userId,
      expiresAt,
      ip: meta.ip ?? null,
      userAgent: meta.userAgent?.slice(0, 300) ?? null,
    },
  });
  return { token, expiresAt };
}

export type AuthContext = {
  userId: string;
  username: string;
  role: UserRole;
  accountId: string;
  accountName: string;
  rootLevel: OrgLevel;
  scopeOrgUnitId: string;
  scopeLevel: OrgLevel;
  permissions: string[];
  sessionId: string;
  ip?: string | null;
};

/** Resolves a raw cookie token to an auth context, or null if invalid/expired. */
export async function resolveSession(token: string | undefined | null): Promise<AuthContext | null> {
  if (!token || token.length > 200) return null;
  const id = hashToken(token);
  const session = await db.authSession.findUnique({
    where: { id },
    include: { user: { include: { account: true, scopeUnit: true } } },
  });
  if (!session) return null;
  const now = Date.now();
  if (session.expiresAt.getTime() <= now || !session.user.isActive || session.user.scopeUnit.archivedAt) {
    if (session.expiresAt.getTime() <= now) await db.authSession.delete({ where: { id } }).catch(() => {});
    return null;
  }
  // Sliding expiration, refreshed at most once per hour.
  if (now - session.lastSeenAt.getTime() > 60 * 60 * 1000) {
    await db.authSession
      .update({ where: { id }, data: { lastSeenAt: new Date(now), expiresAt: new Date(now + sessionTtlMs()) } })
      .catch(() => {});
  }
  const u = session.user;
  return {
    userId: u.id,
    username: u.username,
    role: u.role,
    accountId: u.accountId,
    accountName: u.account.name,
    rootLevel: u.account.rootLevel,
    scopeOrgUnitId: u.scopeOrgUnitId,
    scopeLevel: u.scopeUnit.level,
    permissions: u.permissions,
    sessionId: id,
  };
}

/** Deletes the session; returns its user (if it existed) for audit logging. */
export async function revokeSession(token: string | undefined | null) {
  if (!token || token.length > 200) return null;
  const s = await db.authSession.findUnique({ where: { id: hashToken(token) }, select: { user: { select: { id: true, accountId: true } } } });
  await db.authSession.deleteMany({ where: { id: hashToken(token) } });
  return s?.user ?? null;
}

export async function revokeAllSessions(userId: string) {
  await db.authSession.deleteMany({ where: { userId } });
}
