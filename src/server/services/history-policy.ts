import type { LedgerType } from "@prisma/client";
import type { Tx } from "../db";
import { AppError } from "../errors";
import { monthStartISO, toDate, todayISO } from "@/lib/dates";

/**
 * Central history-lock policy.
 *
 * Rule today: everything dated before the first day of the current month
 * (Asia/Dhaka) is locked — sessions there cannot be created, moved or deleted,
 * and workforce changes may not alter their rosters.
 *
 * Future: an *approved* HistoryCorrection (requested by one user, approved by a
 * different user holding the HISTORY_CORRECTION permission, unexpired, covering the
 * date range and ledger) can unlock a specific range. Services accept an optional
 * `correctionId`, but no API or UI passes one yet, and no API grants the
 * permission — so historical data cannot currently be changed by anyone.
 */

export const HISTORY_CORRECTION = "HISTORY_CORRECTION";

/** First unlocked day (YYYY-MM-DD). Dates strictly before this are locked. */
export function lockBoundary(now = new Date()): string {
  return monthStartISO(todayISO(now));
}

export function isLockedDate(iso: string, now = new Date()): boolean {
  return iso < lockBoundary(now);
}

export type HistoryActor = { accountId: string; userId: string; permissions?: string[] };

/**
 * Throws unless the caller holds a valid approved correction covering
 * [from, to] for `ledgerType`. Returns the correction id for audit logging.
 */
export async function authorizeHistoricalChange(
  tx: Tx,
  actor: HistoryActor,
  args: { ledgerType: LedgerType; from: string; to: string; correctionId?: string | null; message: string; details?: Record<string, unknown> },
): Promise<string> {
  const locked = () => new AppError("CONFLICT", args.message, { reason: "PAST_MONTH_LOCKED", ...args.details });
  if (!args.correctionId) throw locked();
  if (!actor.permissions?.includes(HISTORY_CORRECTION)) throw locked();
  const c = await tx.historyCorrection.findFirst({
    where: { id: args.correctionId, accountId: actor.accountId, status: "APPROVED" },
  });
  if (
    !c ||
    (c.ledgerType && c.ledgerType !== args.ledgerType) ||
    (c.expiresAt && c.expiresAt.getTime() < Date.now()) ||
    toDate(args.from) < c.fromDate ||
    toDate(args.to) > c.toDate ||
    c.approvedById === actor.userId // the approver may not apply their own approval
  ) {
    throw locked();
  }
  return c.id;
}
