import type { OrgUnit } from "@prisma/client";
import type { Tx } from "../db";
import type { AuthContext } from "../auth/session";
import { AppError } from "../errors";

export type ScopeCtx = Pick<AuthContext, "userId" | "accountId" | "scopeOrgUnitId"> & { ip?: string | null };

/**
 * Loads an org unit only if it belongs to the caller's account AND lies inside the
 * caller's scope subtree. Anything else is reported as NOT_FOUND so that the
 * existence of other tenants' ids is never revealed.
 */
export async function getUnitInScope(tx: Tx, ctx: ScopeCtx, unitId: string): Promise<OrgUnit> {
  if (!/^[0-9a-f-]{36}$/i.test(unitId)) throw new AppError("NOT_FOUND", "সাংগঠনিক ইউনিট পাওয়া যায়নি");
  const unit = await tx.orgUnit.findFirst({
    where: {
      id: unitId,
      accountId: ctx.accountId,
      ancestorLinks: { some: { ancestorId: ctx.scopeOrgUnitId } },
    },
  });
  if (!unit) throw new AppError("NOT_FOUND", "সাংগঠনিক ইউনিট পাওয়া যায়নি");
  return unit;
}

/** Ids of every unit (active and archived) in the caller's scope. */
export async function scopeUnitIds(tx: Tx, ctx: ScopeCtx, rootId = ctx.scopeOrgUnitId): Promise<string[]> {
  const rows = await tx.orgUnitClosure.findMany({
    where: { ancestorId: rootId, ancestor: { accountId: ctx.accountId } },
    select: { descendantId: true },
  });
  return rows.map((r) => r.descendantId);
}
