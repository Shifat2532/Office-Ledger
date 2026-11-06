import type { PrismaClient } from "@prisma/client";

export type IntegrityResult = {
  ok: boolean;
  checks: { id: string; rule: string; violations: number; samples: Record<string, unknown>[] }[];
  lockedMonths: Record<string, string>;
  counts: Record<string, number>;
};
export declare function runIntegrityChecks(prisma: PrismaClient, opts?: { sampleSize?: number }): Promise<IntegrityResult>;
