import type { OrgLevel } from "@prisma/client";
import { db, type Tx } from "../db";
import { AppError } from "../errors";
import { audit } from "../audit";
import { parse } from "../validate";
import { getUnitInScope, scopeUnitIds, type ScopeCtx } from "./scope";
import { addUnitsSchema, renameUnitSchema } from "@/lib/validation";
import { childLevel, LEVEL_LABEL } from "@/lib/org-levels";

export type OrgUnitDTO = {
  id: string;
  parentId: string | null;
  level: OrgLevel;
  name: string;
  sortOrder: number;
  archivedAt: string | null;
  /** Members currently assigned directly to this unit. */
  memberCount: number;
};

/** Flat list of every unit in the caller's scope, ordered for tree rendering. */
export async function listUnits(ctx: ScopeCtx, opts: { includeArchived?: boolean } = {}): Promise<OrgUnitDTO[]> {
  const units = await db.orgUnit.findMany({
    where: {
      accountId: ctx.accountId,
      ancestorLinks: { some: { ancestorId: ctx.scopeOrgUnitId } },
      ...(opts.includeArchived ? {} : { archivedAt: null }),
    },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    include: {
      _count: { select: { assignments: { where: { effectiveTo: null, member: { status: "ACTIVE" } } } } },
    },
  });
  return units.map((u) => ({
    id: u.id,
    parentId: u.id === ctx.scopeOrgUnitId ? null : u.parentId,
    level: u.level,
    name: u.name,
    sortOrder: u.sortOrder,
    archivedAt: u.archivedAt?.toISOString() ?? null,
    memberCount: u._count.assignments,
  }));
}

async function assertSiblingNamesFree(tx: Tx, accountId: string, parentId: string, names: string[], exceptId?: string) {
  const lowered = names.map((n) => n.toLowerCase());
  const dupInInput = lowered.find((n, i) => lowered.indexOf(n) !== i);
  if (dupInInput) throw new AppError("VALIDATION", `"${names[lowered.indexOf(dupInInput)]}" নামটি একাধিকবার দেওয়া হয়েছে`);
  const siblings = await tx.orgUnit.findMany({
    where: { accountId, parentId, archivedAt: null, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { name: true },
  });
  const taken = new Set(siblings.map((s) => s.name.trim().toLowerCase()));
  const clash = names.find((n) => taken.has(n.toLowerCase()));
  if (clash) throw new AppError("CONFLICT", `একই স্তরে "${clash}" নামে একটি ইউনিট ইতোমধ্যে আছে`);
}

export async function addUnits(ctx: ScopeCtx, input: unknown) {
  const { parentId, names } = parse(addUnitsSchema, input);
  return db.$transaction(async (tx) => {
    const parent = await getUnitInScope(tx, ctx, parentId);
    if (parent.archivedAt) throw new AppError("CONFLICT", "আর্কাইভ করা ইউনিটের অধীনে নতুন ইউনিট যুক্ত করা যায় না");
    const level = childLevel(parent.level);
    if (!level) throw new AppError("VALIDATION", `${LEVEL_LABEL[parent.level]}-এর অধীনে কোনো ইউনিট যুক্ত করা যায় না`);
    await assertSiblingNamesFree(tx, ctx.accountId, parent.id, names);
    const maxSort = await tx.orgUnit.aggregate({ where: { parentId: parent.id }, _max: { sortOrder: true } });
    let sort = (maxSort._max.sortOrder ?? -1) + 1;
    const created = [];
    for (const name of names) {
      created.push(
        await tx.orgUnit.create({
          data: { accountId: ctx.accountId, parentId: parent.id, level, name, sortOrder: sort++ },
        }),
      );
    }
    await audit(tx, ctx, "org.add", "org_unit", parent.id, {
      after: created.map((c) => ({ id: c.id, name: c.name, level: c.level })),
    });
    return created.map((c) => ({ id: c.id, name: c.name, level: c.level, parentId: c.parentId }));
  });
}

export async function renameUnit(ctx: ScopeCtx, unitId: string, input: unknown) {
  const { name } = parse(renameUnitSchema, input);
  return db.$transaction(async (tx) => {
    const unit = await getUnitInScope(tx, ctx, unitId);
    if (unit.name === name) return { id: unit.id, name };
    if (unit.parentId && !unit.archivedAt) await assertSiblingNamesFree(tx, ctx.accountId, unit.parentId, [name], unit.id);
    await tx.orgUnit.update({ where: { id: unit.id }, data: { name } });
    if (!unit.parentId) await tx.account.update({ where: { id: ctx.accountId }, data: { name } });
    await audit(tx, ctx, "org.rename", "org_unit", unit.id, { before: { name: unit.name }, after: { name } });
    return { id: unit.id, name };
  });
}

export type UnitImpact = {
  descendantUnits: number;
  activeMembers: number;
  assignmentRecords: number;
  sessions: number;
  attendanceRecords: number;
  users: number;
  monthlyReports: number;
  hasData: boolean;
};

async function computeImpact(tx: Tx, ctx: ScopeCtx, unitId: string): Promise<{ ids: string[]; impact: UnitImpact }> {
  const ids = await scopeUnitIds(tx, ctx, unitId);
  const inIds = { in: ids };
  const [activeMembers, assignmentRecords, sessions, attendanceRecords, users, monthlyReports] = await Promise.all([
    tx.member.count({
      where: { accountId: ctx.accountId, status: "ACTIVE", assignments: { some: { orgUnitId: inIds, effectiveTo: null } } },
    }),
    tx.memberAssignment.count({ where: { orgUnitId: inIds } }),
    tx.programmeSession.count({ where: { accountId: ctx.accountId, orgUnitId: inIds } }),
    tx.attendance.count({ where: { orgUnitIdSnapshot: inIds } }),
    tx.user.count({ where: { accountId: ctx.accountId, scopeOrgUnitId: inIds } }),
    tx.monthlyReport.count({ where: { accountId: ctx.accountId, orgUnitId: inIds } }),
  ]);
  const impact = {
    descendantUnits: ids.length - 1,
    activeMembers,
    assignmentRecords,
    sessions,
    attendanceRecords,
    users,
    monthlyReports,
    hasData: assignmentRecords + sessions + attendanceRecords + users + monthlyReports > 0,
  };
  return { ids, impact };
}

export async function getUnitImpact(ctx: ScopeCtx, unitId: string): Promise<UnitImpact> {
  return db.$transaction(async (tx) => {
    await getUnitInScope(tx, ctx, unitId);
    return (await computeImpact(tx, ctx, unitId)).impact;
  });
}

function assertNotScopeRoot(ctx: ScopeCtx, unitId: string, parentId: string | null) {
  if (unitId === ctx.scopeOrgUnitId || parentId === null) {
    throw new AppError("FORBIDDEN", "মূল সাংগঠনিক ইউনিট আর্কাইভ বা মুছে ফেলা যায় না");
  }
}

/**
 * Permanently deletes a unit and its sub-units. Only allowed when nothing in the
 * subtree is referenced by members, attendance, sessions, reports or users —
 * otherwise the caller must archive instead, so history is never lost.
 */
export async function deleteUnit(ctx: ScopeCtx, unitId: string) {
  return db.$transaction(async (tx) => {
    const unit = await getUnitInScope(tx, ctx, unitId);
    assertNotScopeRoot(ctx, unit.id, unit.parentId);
    const { ids, impact } = await computeImpact(tx, ctx, unit.id);
    if (impact.hasData) {
      throw new AppError(
        "CONFLICT",
        "এই ইউনিটে বা এর অধীনস্থ ইউনিটে জনশক্তি/উপস্থিতির তথ্য আছে। ইতিহাস রক্ষার জন্য মুছে না ফেলে আর্কাইভ করুন।",
        { impact },
      );
    }
    // Delete deepest first (parent FK is RESTRICT).
    const depths = await tx.orgUnitClosure.findMany({
      where: { ancestorId: unit.id },
      select: { descendantId: true, depth: true },
      orderBy: { depth: "desc" },
    });
    for (const d of depths) await tx.orgUnit.delete({ where: { id: d.descendantId } });
    await audit(tx, ctx, "org.delete", "org_unit", unit.id, {
      before: { name: unit.name, level: unit.level, parentId: unit.parentId, subtreeSize: ids.length },
    });
    return { deleted: ids.length };
  });
}

/** Archives a unit and its whole subtree. No data is removed. */
export async function archiveUnit(ctx: ScopeCtx, unitId: string) {
  return db.$transaction(async (tx) => {
    const unit = await getUnitInScope(tx, ctx, unitId);
    assertNotScopeRoot(ctx, unit.id, unit.parentId);
    if (unit.archivedAt) return { archived: 0 };
    const { ids, impact } = await computeImpact(tx, ctx, unit.id);
    const now = new Date();
    const r = await tx.orgUnit.updateMany({ where: { id: { in: ids }, archivedAt: null }, data: { archivedAt: now } });
    // Users scoped to an archived unit can no longer sign in (sessions are rejected too).
    await audit(tx, ctx, "org.archive", "org_unit", unit.id, { after: { name: unit.name, archived: r.count, impact } });
    return { archived: r.count };
  });
}

/** Restores a unit and its subtree. The parent must be active and the name free. */
export async function restoreUnit(ctx: ScopeCtx, unitId: string) {
  return db.$transaction(async (tx) => {
    const unit = await getUnitInScope(tx, ctx, unitId);
    if (!unit.archivedAt) return { restored: 0 };
    if (unit.parentId) {
      const parent = await tx.orgUnit.findUniqueOrThrow({ where: { id: unit.parentId } });
      if (parent.archivedAt) throw new AppError("CONFLICT", "আগে উপরের স্তরের ইউনিটটি পুনরুদ্ধার করুন");
      await assertSiblingNamesFree(tx, ctx.accountId, unit.parentId, [unit.name]);
    }
    const ids = await scopeUnitIds(tx, ctx, unit.id);
    // Only bring back sub-units archived together with (or after) this one;
    // sub-units archived separately earlier stay archived.
    let r;
    try {
      r = await tx.orgUnit.updateMany({
        where: { id: { in: ids }, archivedAt: { gte: unit.archivedAt } },
        data: { archivedAt: null },
      });
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") {
        throw new AppError("CONFLICT", "পুনরুদ্ধার করা যাচ্ছে না: অধীনস্থ কোনো ইউনিটের নাম বর্তমান একটি ইউনিটের সাথে মিলে যায়");
      }
      throw e;
    }
    await audit(tx, ctx, "org.restore", "org_unit", unit.id, { after: { name: unit.name, restored: r.count } });
    return { restored: r.count };
  });
}
