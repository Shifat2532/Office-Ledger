import { z } from "zod";
import { db } from "../db";
import { AppError } from "../errors";
import { audit } from "../audit";
import { parse } from "../validate";
import { rateLimit } from "../rate-limit";
import { hashPassword, verifyPassword } from "./password";
import type { AuthContext } from "./session";
import { password } from "@/lib/validation";

const schema = z
  .object({
    currentPassword: z.string().min(1, "বর্তমান পাসওয়ার্ড দিন").max(128),
    newPassword: password,
    confirmPassword: z.string(),
  })
  .refine((v) => v.newPassword === v.confirmPassword, { message: "নতুন পাসওয়ার্ড ও কনফার্ম পাসওয়ার্ড মেলেনি", path: ["confirmPassword"] })
  .refine((v) => v.newPassword !== v.currentPassword, { message: "নতুন পাসওয়ার্ড বর্তমানটির থেকে আলাদা হতে হবে", path: ["newPassword"] });

/**
 * Self-service password change. Requires the current password, stores only an
 * Argon2id hash, signs out every other session of the user, and is audited.
 */
export async function changePassword(ctx: Pick<AuthContext, "userId" | "accountId" | "sessionId"> & { ip?: string | null }, input: unknown) {
  rateLimit(`pwchange:${ctx.userId}`, 5, 15 * 60 * 1000);
  const d = parse(schema, input);
  const user = await db.user.findUniqueOrThrow({ where: { id: ctx.userId } });
  if (!(await verifyPassword(user.passwordHash, d.currentPassword))) {
    await audit(db, ctx, "auth.password_change_failed", "user", user.id);
    throw new AppError("VALIDATION", "বর্তমান পাসওয়ার্ড সঠিক নয়", { fields: { currentPassword: "বর্তমান পাসওয়ার্ড সঠিক নয়" } });
  }
  const passwordHash = await hashPassword(d.newPassword);
  return db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { passwordHash, failedLogins: 0, lockedUntil: null } });
    const revoked = await tx.authSession.deleteMany({ where: { userId: user.id, id: { not: ctx.sessionId } } });
    await audit(tx, ctx, "auth.password_change", "user", user.id, { after: { otherSessionsSignedOut: revoked.count } });
    return { ok: true, otherSessionsSignedOut: revoked.count };
  });
}
