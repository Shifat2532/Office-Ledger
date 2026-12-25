import type { LedgerType } from "@prisma/client";
import type { Tx } from "../db";
import { AppError } from "../errors";
import { toDate, todayISO } from "@/lib/dates";
import { lockBoundary } from "./history-policy";
import { toBnDigits } from "@/lib/bn";

/**
 * History-protection rules.
 *
 * Every workforce change has an *effective date range* during which it alters who
 * is on a programme session's roster (e.g. a transfer from date E changes the
 * roster of every session on/after E). To guarantee that **past months' attendance
 * sheets and reports never change**, a change is rejected when its range touches
 * an existing session held before the start of the current month that covers any
 * of the affected units.
 *
 * In addition, a change may never contradict recorded attendance: a member cannot
 * leave, move or have their joining date pushed past a session they already have
 * attendance for.
 */
export async function assertNoHistoryImpact(
  tx: Tx,
  args: {
    accountId: string;
    ledgerType: LedgerType;
    /** Units whose rosters change (old and new unit). */
    unitIds: string[];
    /** Inclusive YYYY-MM-DD range; `to` null = open-ended. */
    from: string;
    to: string | null;
    /** When set, the member's own attendance inside the range also blocks the change. */
    memberId?: string;
  },
) {
  const { accountId, ledgerType, unitIds, from, to, memberId } = args;
  if (to !== null && to < from) return;

  if (memberId) {
    const att = await tx.attendance.findFirst({
      where: {
        memberId,
        session: { heldOn: { gte: toDate(from), ...(to ? { lte: toDate(to) } : {}) } },
      },
      select: { session: { select: { heldOn: true } } },
      orderBy: { session: { heldOn: "asc" } },
    });
    if (att) {
      throw new AppError(
        "CONFLICT",
        `এই পরিবর্তন ${fmt(att.session.heldOn)} তারিখের রেকর্ড করা উপস্থিতির সাথে সাংঘর্ষিক। উপস্থিতির ইতিহাস রক্ষার জন্য কার্যকর তারিখ সর্বশেষ উপস্থিতির পরে দিন।`,
        { reason: "ATTENDANCE_CONFLICT", date: att.session.heldOn.toISOString().slice(0, 10) },
      );
    }
  }

  const frozenBefore = lockBoundary();
  if (from >= frozenBefore) return;
  const upper = to && to < frozenBefore ? to : null;
  const session = await tx.programmeSession.findFirst({
    where: {
      accountId,
      ledgerType,
      heldOn: { gte: toDate(from), ...(upper ? { lte: toDate(upper) } : { lt: toDate(frozenBefore) }) },
      // the session's org unit is an ancestor-or-self of an affected unit
      orgUnit: { descendantLinks: { some: { descendantId: { in: unitIds } } } },
    },
    select: { heldOn: true },
    orderBy: { heldOn: "asc" },
  });
  if (session) {
    throw new AppError(
      "CONFLICT",
      `${fmt(session.heldOn)} তারিখে অনুষ্ঠিত প্রোগ্রামের হিসাব পরিবর্তিত হয়ে যাবে। পুরোনো মাসের উপস্থিতি ও রিপোর্ট সুরক্ষিত রাখতে কার্যকর তারিখ চলতি মাস থেকে দিন।`,
      { reason: "PAST_MONTH_LOCKED", date: session.heldOn.toISOString().slice(0, 10) },
    );
  }
}

function fmt(d: Date) {
  const iso = d.toISOString().slice(0, 10);
  const [y, m, day] = iso.split("-");
  return toBnDigits(`${day}/${m}/${y}`);
}

/** Effective dates cannot be in the future (records describe what has happened). */
export function assertNotFuture(iso: string, label = "তারিখ") {
  if (iso > todayISO()) throw new AppError("VALIDATION", `${label} ভবিষ্যতের হতে পারে না`);
}
