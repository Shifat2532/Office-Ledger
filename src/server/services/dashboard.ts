import { db } from "../db";
import type { AuthContext } from "../auth/session";
import { ledgersForLevel, PROMOTION_LEDGERS, type LedgerKey } from "@/lib/org-levels";

/** The parts of the session the dashboard needs (lets tests pass a scoped context). */
type DashboardCtx = Pick<AuthContext, "accountId" | "scopeOrgUnitId" | "scopeLevel">;

/**
 * Dashboard numbers: active people of each ledger in the caller's scope, and the
 * total workforce (মোট জনশক্তি) = সদস্য + সাথী + কর্মী. সেক্রেটারিয়েট and
 * দায়িত্বশীল বৈঠক are listed on their own and not added to the total: their people
 * normally also belong to one of the three. Read-only.
 */
export async function getDashboard(ctx: DashboardCtx) {
  const inScope = { accountId: ctx.accountId, ancestorLinks: { some: { ancestorId: ctx.scopeOrgUnitId } } };
  const byLedger = await db.member.groupBy({
    by: ["ledgerType"],
    where: { accountId: ctx.accountId, status: "ACTIVE", assignments: { some: { effectiveTo: null, orgUnit: inScope } } },
    _count: true,
  });
  const ledgers = ledgersForLevel(ctx.scopeLevel);
  const workforce = Object.fromEntries(ledgers.map((l) => [l, byLedger.find((r) => r.ledgerType === l)?._count ?? 0])) as Record<LedgerKey, number>;
  const total = PROMOTION_LEDGERS.reduce((s, l) => s + (workforce[l] ?? 0), 0);
  return { ledgers, workforce, total };
}
