import type { LedgerType } from "@prisma/client";
import type { Tx } from "../db";
import { AppError } from "../errors";
import { endOfNextMonthISO, toDate, todayISO } from "@/lib/dates";

/**
 * Central date policy for attendance.
 *
 * Rule (changed December 2026 at the owner's request): no month is locked any
 * more. Attendance of earlier months can be taken and corrected, sessions there
 * can be created, and workforce changes may be back-dated. Attendance can also be
 * taken ahead of time up to the end of the next month (a January programme is
 * often held in late December). Every change is still audit-logged, recorded
 * attendance can never contradict a member's dates (database triggers), and the
 * attendance event log stays append-only.
 *
 * The correction workflow below (authorizeHistoricalChange) is kept for a future
 * lock; with the earliest allowed date as boundary it is never reached.
 */

export const HISTORY_CORRECTION = "HISTORY_CORRECTION";

/** Earliest date the app accepts (dates are validated to years 2000–2100). */
export const EARLIEST_DATE = "2000-01-01";

/** First unlocked day (YYYY-MM-DD). Dates strictly before this are locked: none now. */
export function lockBoundary(): string {
  return EARLIEST_DATE;
}

export function isLockedDate(iso: string): boolean {
  return iso < lockBoundary();
}

/** Latest date attendance may be taken for: the last day of next month. */
export function latestAttendanceDate(now = new Date()): string {
  return endOfNextMonthISO(todayISO(now));
}

/** True when a date is too far ahead to take attendance for. */
export function isTooFarAhead(iso: string, now = new Date()): boolean {
  return iso > latestAttendanceDate(now);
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
