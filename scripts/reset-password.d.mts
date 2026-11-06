import type { PrismaClient } from "@prisma/client";

export declare const ARGON2_OPTIONS: { memoryCost: number; timeCost: number; parallelism: number; outputLen: number };
export declare function passwordProblem(p: string): string | null;
export declare function generatePassword(): string;
export declare function resetPassword(
  prisma: PrismaClient,
  opts: { username: string; newPassword: string; operator: { user: string; host: string }; generated?: boolean },
): Promise<{ userId: string; sessionsSignedOut: number }>;
