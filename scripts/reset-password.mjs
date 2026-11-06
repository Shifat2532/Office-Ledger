#!/usr/bin/env node
// Office Ledger — operator password reset.
//
// Only someone with shell access to the server (and therefore the database
// credentials in DATABASE_URL) can run this; that access is the authorisation.
// Run inside the app container on the VPS:
//
//   docker compose exec app node scripts/reset-password.mjs <username>              # prompts for the new password
//   docker compose exec app node scripts/reset-password.mjs <username> --generate   # prints a random temporary password once
//
// Effects: Argon2id-hashes the new password, clears any lockout, signs the user
// out of every device, and writes an audit-log entry (operator OS user + host).
// The password itself is never logged.

import { randomInt } from "node:crypto";
import os from "node:os";
import readline from "node:readline";
import { pathToFileURL } from "node:url";

// Same parameters and rules as the application (src/server/auth/password.ts, src/lib/validation.ts).
export const ARGON2_OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1, outputLen: 32 };

export function passwordProblem(p) {
  if (typeof p !== "string" || p.length < 8) return "পাসওয়ার্ড কমপক্ষে ৮ অক্ষরের হতে হবে";
  if (p.length > 128) return "পাসওয়ার্ড সর্বোচ্চ ১২৮ অক্ষরের হতে পারে";
  if (!/[A-Za-z]/.test(p) || !/[0-9]/.test(p)) return "পাসওয়ার্ডে অন্তত একটি অক্ষর ও একটি সংখ্যা থাকতে হবে";
  return null;
}

export function generatePassword() {
  const letters = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ";
  const digits = "23456789";
  const all = letters + digits;
  const chars = [letters[randomInt(letters.length)], digits[randomInt(digits.length)]];
  while (chars.length < 16) chars.push(all[randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

/**
 * Resets a user's password. `prisma` is a PrismaClient; `operator` describes who ran it.
 * Throws on unknown user or invalid password. Returns { userId }.
 */
export async function resetPassword(prisma, { username, newPassword, operator, generated = false }) {
  const { hash } = await import("@node-rs/argon2");
  const name = String(username ?? "").trim().toLowerCase();
  const problem = passwordProblem(newPassword);
  if (problem) throw new Error(problem);
  const user = await prisma.user.findUnique({ where: { username: name } });
  if (!user) throw new Error(`ব্যবহারকারী "${name}" পাওয়া যায়নি`);
  const passwordHash = await hash(newPassword, ARGON2_OPTIONS);
  return prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { passwordHash, failedLogins: 0, lockedUntil: null } });
    const sessions = await tx.authSession.deleteMany({ where: { userId: user.id } });
    await tx.auditLog.create({
      data: {
        accountId: user.accountId,
        userId: null, // performed outside the application by a server operator
        action: "auth.password_reset_by_operator",
        entity: "user",
        entityId: user.id,
        after: { username: user.username, operator: operator.user, host: operator.host, generated, sessionsSignedOut: sessions.count },
      },
    });
    return { userId: user.id, sessionsSignedOut: sessions.count };
  });
}

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      rl._writeToOutput = (s) => {
        if (s.includes(question)) rl.output.write(s);
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(answer);
    });
  });
}

async function main() {
  const args = process.argv.slice(2);
  const username = args.find((a) => !a.startsWith("--"));
  const generate = args.includes("--generate");
  if (!username || args.includes("--help")) {
    console.log("ব্যবহার: node scripts/reset-password.mjs <username> [--generate]");
    process.exit(username ? 0 : 2);
  }
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL সেট করা নেই। অ্যাপ কন্টেইনারের ভেতরে চালান: docker compose exec app node scripts/reset-password.mjs <username>");
    process.exit(2);
  }
  if (!process.stdin.isTTY) {
    console.error("নিরাপত্তার জন্য এই কমান্ড শুধু ইন্টারঅ্যাকটিভ টার্মিনালে চলে (docker compose exec -it ...)।");
    process.exit(2);
  }
  const confirm = await ask(`নিশ্চিত করতে ইউজারনেমটি আবার লিখুন (${username}): `);
  if (confirm.trim().toLowerCase() !== username.trim().toLowerCase()) {
    console.error("ইউজারনেম মেলেনি — কিছুই পরিবর্তন করা হয়নি।");
    process.exit(1);
  }
  let password;
  if (generate) password = generatePassword();
  else {
    password = await ask("নতুন পাসওয়ার্ড: ", { hidden: true });
    const again = await ask("নতুন পাসওয়ার্ড আবার: ", { hidden: true });
    if (password !== again) {
      console.error("পাসওয়ার্ড দুটি মেলেনি — কিছুই পরিবর্তন করা হয়নি।");
      process.exit(1);
    }
  }
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();
  try {
    const operator = { user: process.env.SUDO_USER || os.userInfo().username, host: os.hostname() };
    const r = await resetPassword(prisma, { username, newPassword: password, operator, generated: generate });
    console.log(`✔ পাসওয়ার্ড রিসেট হয়েছে। ${r.sessionsSignedOut}টি সেশন থেকে লগআউট করা হয়েছে। অডিট লগে রেকর্ড করা হয়েছে।`);
    if (generate) console.log(`অস্থায়ী পাসওয়ার্ড (একবারই দেখানো হচ্ছে): ${password}\nব্যবহারকারীকে লগইনের পর "অ্যাকাউন্ট সেটিংস" থেকে পাসওয়ার্ড বদলাতে বলুন।`);
  } catch (e) {
    console.error(`✘ ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
