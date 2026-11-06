import { describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { signup, flattenTree } from "@/server/services/account";
import { authenticate, MAX_FAILED_LOGINS } from "@/server/auth/login";
import { createSession, resolveSession, revokeSession, hashToken } from "@/server/auth/session";
import { hashPassword, verifyPassword } from "@/server/auth/password";
import { AppError } from "@/server/errors";
import { makeAccount, PASSWORD, shakhaTree } from "./helpers";

const err = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as AppError;
  }
  throw new Error("expected rejection");
};

describe("password hashing", () => {
  it("uses argon2id and never stores plain text", async () => {
    const h = await hashPassword("abc12345");
    expect(h.startsWith("$argon2id$")).toBe(true);
    expect(h).not.toContain("abc12345");
    expect(await verifyPassword(h, "abc12345")).toBe(true);
    expect(await verifyPassword(h, "wrong")).toBe(false);
    expect(await verifyPassword("garbage", "x")).toBe(false);
  });
});

describe("account creation", () => {
  it("creates account, full hierarchy, closure rows and owner user atomically", async () => {
    const r = await makeAccount();
    expect(r.unitCount).toBe(8);
    const account = await db.account.findUniqueOrThrow({ where: { id: r.accountId } });
    expect(account.name).toBe("রেডিয়্যান্ট একাডেমি");
    expect(account.rootLevel).toBe("SHAKHA");
    const units = await db.orgUnit.findMany({ where: { accountId: r.accountId } });
    expect(units.filter((u) => u.level === "THANA")).toHaveLength(2);
    expect(units.filter((u) => u.level === "WARD")).toHaveLength(3);
    expect(units.filter((u) => u.level === "UPOSHAKHA")).toHaveLength(2);
    // closure: root reaches all 8 units
    expect(await db.orgUnitClosure.count({ where: { ancestorId: r.rootUnitId } })).toBe(8);
    const upo = units.find((u) => u.name === "উপশাখা ক")!;
    const anc = await db.orgUnitClosure.findMany({ where: { descendantId: upo.id }, orderBy: { depth: "asc" } });
    expect(anc.map((a) => a.depth)).toEqual([0, 1, 2, 3]);
    const user = await db.user.findUniqueOrThrow({ where: { username: "radiant" } });
    expect(user.passwordHash).not.toContain(PASSWORD);
    expect(user.scopeOrgUnitId).toBe(r.rootUnitId);
    expect(user.role).toBe("ACCOUNT_OWNER");
    expect(await db.auditLog.count({ where: { action: "account.create" } })).toBe(1);
  });

  it.each([
    ["THANA", [{ name: "ওয়ার্ড ১", children: [{ name: "উপ ১" }] }], 3],
    ["WARD", [{ name: "উপ ১" }, { name: "উপ ২" }], 3],
    ["UPOSHAKHA", [], 1],
  ] as const)("supports %s as top level", async (level, children, count) => {
    const r = await signup({ ...shakhaTree, level, children, username: `u_${level.toLowerCase()}` });
    expect(r.unitCount).toBe(count);
    const root = await db.orgUnit.findUniqueOrThrow({ where: { id: r.rootUnitId } });
    expect(root.level).toBe(level);
  });

  it("rejects children below উপশাখা", async () => {
    const e = await err(signup({ ...shakhaTree, level: "UPOSHAKHA", children: [{ name: "x" }] }));
    expect(e.code).toBe("VALIDATION");
    expect(await db.account.count()).toBe(0);
  });

  it("rejects too-deep trees for a ward account", () => {
    expect(() => flattenTree("WARD", "w", [{ name: "u", children: [{ name: "deeper" }] }])).toThrow(AppError);
  });

  it("rejects duplicate sibling names (case/space-insensitive)", async () => {
    const e = await err(signup({ ...shakhaTree, children: [{ name: "Thana A" }, { name: "  thana   a " }] }));
    expect(e.code).toBe("VALIDATION");
    expect(e.message).toContain("একাধিকবার");
  });

  it("allows the same name under different parents", async () => {
    const r = await signup({
      ...shakhaTree,
      children: [
        { name: "থানা ১", children: [{ name: "ওয়ার্ড ১" }] },
        { name: "থানা ২", children: [{ name: "ওয়ার্ড ১" }] },
      ],
    });
    expect(r.unitCount).toBe(5);
  });

  it("validates password rules and confirmation", async () => {
    expect((await err(signup({ ...shakhaTree, password: "short1", confirmPassword: "short1" }))).code).toBe("VALIDATION");
    expect((await err(signup({ ...shakhaTree, password: "onlyletters", confirmPassword: "onlyletters" }))).code).toBe(
      "VALIDATION",
    );
    const e = await err(signup({ ...shakhaTree, confirmPassword: "different1" }));
    expect((e.details as { fields: Record<string, string> }).fields.confirmPassword).toBeDefined();
  });

  it("validates username format and blank names", async () => {
    expect((await err(signup({ ...shakhaTree, username: "a" }))).code).toBe("VALIDATION");
    expect((await err(signup({ ...shakhaTree, username: "বাংলা" }))).code).toBe("VALIDATION");
    expect((await err(signup({ ...shakhaTree, rootName: "   " }))).code).toBe("VALIDATION");
    expect((await err(signup({ ...shakhaTree, children: [{ name: "" }] }))).code).toBe("VALIDATION");
  });

  it("rejects a taken username (case-insensitive) without creating anything", async () => {
    await makeAccount();
    const before = await db.orgUnit.count();
    const e = await err(signup({ ...shakhaTree, username: "RADIANT" }));
    expect(e.code).toBe("CONFLICT");
    expect(await db.orgUnit.count()).toBe(before);
    expect(await db.account.count()).toBe(1);
  });
});

describe("login & sessions", () => {
  it("authenticates with correct credentials (username case-insensitive)", async () => {
    const r = await makeAccount();
    expect(await authenticate({ username: " Radiant ", password: PASSWORD })).toBe(r.userId);
    const u = await db.user.findUniqueOrThrow({ where: { id: r.userId } });
    expect(u.lastLoginAt).not.toBeNull();
  });

  it("gives the same error for unknown user and wrong password", async () => {
    await makeAccount();
    const a = await err(authenticate({ username: "nobody", password: PASSWORD }));
    const b = await err(authenticate({ username: "radiant", password: "wrong1234" }));
    expect(a.code).toBe("UNAUTHENTICATED");
    expect(b.message).toBe(a.message);
  });

  it("locks the account after repeated failures, even for the right password", async () => {
    await makeAccount();
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) await err(authenticate({ username: "radiant", password: "bad12345" }));
    const e = await err(authenticate({ username: "radiant", password: PASSWORD }));
    expect(e.code).toBe("LOCKED");
    expect(await db.auditLog.count({ where: { action: "auth.lockout" } })).toBe(1);
    // lock expires
    await db.user.update({ where: { username: "radiant" }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    expect(await authenticate({ username: "radiant", password: PASSWORD })).toBeTruthy();
  });

  it("rejects deactivated users", async () => {
    const r = await makeAccount();
    await db.user.update({ where: { id: r.userId }, data: { isActive: false } });
    expect((await err(authenticate({ username: "radiant", password: PASSWORD }))).code).toBe("UNAUTHENTICATED");
  });

  it("stores only a hash of the session token, resolves and revokes it", async () => {
    const r = await makeAccount();
    const { token } = await createSession(r.userId);
    expect(await db.authSession.findUnique({ where: { id: token } })).toBeNull();
    expect(await db.authSession.findUnique({ where: { id: hashToken(token) } })).not.toBeNull();
    const ctx = await resolveSession(token);
    expect(ctx?.accountId).toBe(r.accountId);
    expect(ctx?.scopeOrgUnitId).toBe(r.rootUnitId);
    expect(ctx?.accountName).toBe("রেডিয়্যান্ট একাডেমি");
    await revokeSession(token);
    expect(await resolveSession(token)).toBeNull();
  });

  it("rejects expired and forged sessions", async () => {
    const r = await makeAccount();
    const { token } = await createSession(r.userId);
    await db.authSession.update({ where: { id: hashToken(token) }, data: { expiresAt: new Date(Date.now() - 1) } });
    expect(await resolveSession(token)).toBeNull();
    expect(await db.authSession.count()).toBe(0);
    expect(await resolveSession("forged-token")).toBeNull();
    expect(await resolveSession(undefined)).toBeNull();
  });
});
