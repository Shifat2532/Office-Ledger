import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { db } from "@/server/db";
import { AppError } from "@/server/errors";
import { changePassword } from "@/server/auth/password-change";
import { authenticate } from "@/server/auth/login";
import { createSession, resolveSession } from "@/server/auth/session";
import { POST as signupPOST } from "@/app/api/auth/signup/route";
import { POST as passwordPOST } from "@/app/api/auth/password/route";
import { POST as loginPOST } from "@/app/api/auth/login/route";
import { generatePassword, passwordProblem, resetPassword } from "../scripts/reset-password.mjs";
import { jsonRequest, makeAccount, noParams, PASSWORD, shakhaTree } from "./helpers";

const err = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as AppError;
  }
  throw new Error("expected rejection");
};

async function owner() {
  const a = await makeAccount();
  const s1 = await createSession(a.userId);
  const s2 = await createSession(a.userId);
  const ctx = (await resolveSession(s1.token))!;
  return { ...a, ctx, s1, s2 };
}

describe("self-service password change", () => {
  it("requires the current password, hashes the new one, signs out other sessions, audits", async () => {
    const { ctx, s1, s2, userId } = await owner();
    const before = (await db.user.findUniqueOrThrow({ where: { id: userId } })).passwordHash;
    const r = await changePassword(ctx, { currentPassword: PASSWORD, newPassword: "newSecret99", confirmPassword: "newSecret99" });
    expect(r.otherSessionsSignedOut).toBe(1);
    const u = await db.user.findUniqueOrThrow({ where: { id: userId } });
    expect(u.passwordHash).not.toBe(before);
    expect(u.passwordHash.startsWith("$argon2id$")).toBe(true);
    expect(u.passwordHash).not.toContain("newSecret99");
    expect(await resolveSession(s1.token)).not.toBeNull(); // current device stays signed in
    expect(await resolveSession(s2.token)).toBeNull(); // others are signed out
    expect(await authenticate({ username: "radiant", password: "newSecret99" })).toBe(userId);
    expect((await err(authenticate({ username: "radiant", password: PASSWORD }))).code).toBe("UNAUTHENTICATED");
    const log = await db.auditLog.findFirstOrThrow({ where: { action: "auth.password_change" } });
    expect(JSON.stringify({ ...log, id: String(log.id) })).not.toContain("newSecret99");
  });

  it("rejects a wrong current password (audited), weak, mismatched or unchanged passwords", async () => {
    const { ctx } = await owner();
    const wrong = await err(changePassword(ctx, { currentPassword: "nope12345", newPassword: "newSecret99", confirmPassword: "newSecret99" }));
    expect((wrong.details as { fields: Record<string, string> }).fields.currentPassword).toBeTruthy();
    expect(await db.auditLog.count({ where: { action: "auth.password_change_failed" } })).toBe(1);
    expect((await err(changePassword(ctx, { currentPassword: PASSWORD, newPassword: "short1", confirmPassword: "short1" }))).code).toBe("VALIDATION");
    expect((await err(changePassword(ctx, { currentPassword: PASSWORD, newPassword: "newSecret99", confirmPassword: "other999" }))).code).toBe("VALIDATION");
    expect((await err(changePassword(ctx, { currentPassword: PASSWORD, newPassword: PASSWORD, confirmPassword: PASSWORD }))).code).toBe("VALIDATION");
  });

  it("is rate limited against guessing the current password", async () => {
    const { ctx } = await owner();
    let last: AppError | null = null;
    for (let i = 0; i < 6; i++) last = await err(changePassword(ctx, { currentPassword: `bad${i}xxxxx`, newPassword: "newSecret99", confirmPassword: "newSecret99" }));
    expect(last!.code).toBe("RATE_LIMITED");
  });

  it("works over HTTP for the logged-in user only, with CSRF protection", async () => {
    await makeAccount();
    const body = { currentPassword: PASSWORD, newPassword: "newSecret99", confirmPassword: "newSecret99" };
    expect((await passwordPOST(jsonRequest("/api/auth/password", body), noParams)).status).toBe(401);
    const cookie = (await loginPOST(jsonRequest("/api/auth/login", { username: "radiant", password: PASSWORD }), noParams)).headers.get("set-cookie")!.split(";")[0]!;
    expect((await passwordPOST(jsonRequest("/api/auth/password", body, { cookie, origin: "https://evil.example" }), noParams)).status).toBe(403);
    expect((await passwordPOST(jsonRequest("/api/auth/password", body, { cookie }), noParams)).status).toBe(200);
  });
});

describe("operator password reset (scripts/reset-password.mjs)", () => {
  const operator = { user: "deploy", host: "vps-1" };

  it("resets with Argon2id, clears lockout, signs out everywhere and audits without the password", async () => {
    const { userId, s1 } = await owner();
    await db.user.update({ where: { id: userId }, data: { failedLogins: 4, lockedUntil: new Date(Date.now() + 60_000) } });
    const r = await resetPassword(db, { username: "  RADIANT ", newPassword: "operatorSet9", operator });
    expect(r.sessionsSignedOut).toBe(2);
    expect(await resolveSession(s1.token)).toBeNull();
    const u = await db.user.findUniqueOrThrow({ where: { id: userId } });
    expect(u).toMatchObject({ failedLogins: 0, lockedUntil: null });
    expect(u.passwordHash.startsWith("$argon2id$")).toBe(true);
    expect(await authenticate({ username: "radiant", password: "operatorSet9" })).toBe(userId);
    const log = await db.auditLog.findFirstOrThrow({ where: { action: "auth.password_reset_by_operator" } });
    expect(log).toMatchObject({ userId: null, entityId: userId });
    expect(log.after).toMatchObject({ username: "radiant", operator: "deploy", host: "vps-1", generated: false });
    expect(JSON.stringify({ ...log, id: String(log.id) })).not.toContain("operatorSet9");
  });

  it("enforces the same password policy and rejects unknown users", async () => {
    await owner();
    await expect(resetPassword(db, { username: "radiant", newPassword: "weak", operator })).rejects.toThrow(/৮ অক্ষর/);
    await expect(resetPassword(db, { username: "ghost", newPassword: "valid1234", operator })).rejects.toThrow(/পাওয়া যায়নি/);
    expect(passwordProblem("onlyletters")).toBeTruthy();
    for (let i = 0; i < 20; i++) expect(passwordProblem(generatePassword())).toBeNull();
  });

  it("CLI refuses to run without a terminal or without database credentials", () => {
    const run = (env: NodeJS.ProcessEnv) => spawnSync(process.execPath, ["scripts/reset-password.mjs", "radiant"], { env, input: "radiant\n", encoding: "utf8" });
    const noDb = run({ PATH: process.env.PATH } as unknown as NodeJS.ProcessEnv);
    expect(noDb.status).toBe(2);
    expect(noDb.stderr).toContain("DATABASE_URL");
    const noTty = run({ PATH: process.env.PATH, DATABASE_URL: process.env.DATABASE_URL } as unknown as NodeJS.ProcessEnv);
    expect(noTty.status).toBe(2);
    expect(noTty.stderr).toContain("ইন্টারঅ্যাকটিভ");
  });
});

describe("ALLOW_SIGNUP", () => {
  it("public sign-up is refused unless ALLOW_SIGNUP is exactly 'true'", async () => {
    const prev = process.env.ALLOW_SIGNUP;
    try {
      for (const v of [undefined, "", "false", "TRUE", "1", "yes"]) {
        if (v === undefined) delete process.env.ALLOW_SIGNUP;
        else process.env.ALLOW_SIGNUP = v;
        const res = await signupPOST(jsonRequest("/api/auth/signup", shakhaTree), noParams);
        expect(res.status).toBe(403);
      }
      expect(await db.account.count()).toBe(0);
      process.env.ALLOW_SIGNUP = "true";
      expect((await signupPOST(jsonRequest("/api/auth/signup", shakhaTree), noParams)).status).toBe(201);
    } finally {
      process.env.ALLOW_SIGNUP = prev;
    }
  });
});
