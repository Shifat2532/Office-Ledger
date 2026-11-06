import { db } from "../db";
import { AppError } from "../errors";
import { audit } from "../audit";
import { burnPasswordCheck, verifyPassword } from "./password";
import { loginSchema } from "@/lib/validation";
import { parse } from "../validate";

export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;

const INVALID = () => new AppError("UNAUTHENTICATED", "ইউজারনেম বা পাসওয়ার্ড সঠিক নয়");

/** Verifies credentials with lockout. Returns the user id on success. */
export async function authenticate(input: unknown, ip?: string | null): Promise<string> {
  const { username, password } = parse(loginSchema, input);
  const user = await db.user.findUnique({ where: { username } });
  if (!user) {
    await burnPasswordCheck(password);
    throw INVALID();
  }
  if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
    throw new AppError("LOCKED", `বারবার ভুল পাসওয়ার্ডের কারণে অ্যাকাউন্ট সাময়িকভাবে বন্ধ। ${LOCK_MINUTES} মিনিট পর আবার চেষ্টা করুন।`);
  }
  const ok = await verifyPassword(user.passwordHash, password);
  const actor = { accountId: user.accountId, userId: user.id, ip };
  if (!ok || !user.isActive) {
    const failed = user.failedLogins + 1;
    const lock = failed >= MAX_FAILED_LOGINS;
    await db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          failedLogins: lock ? 0 : failed,
          lockedUntil: lock ? new Date(Date.now() + LOCK_MINUTES * 60_000) : user.lockedUntil,
        },
      });
      await audit(tx, actor, lock ? "auth.lockout" : "auth.login_failed", "user", user.id);
    });
    throw INVALID();
  }
  await db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() },
    });
    await audit(tx, actor, "auth.login", "user", user.id);
  });
  return user.id;
}
