import type { LedgerType, ProgrammeStatus } from "@prisma/client";
import { z } from "zod";
import { db, type Tx } from "../db";
import { AppError } from "../errors";
import { audit } from "../audit";
import { parse } from "../validate";
import { assertLedgerAllowed, scopeUnitIds, type LedgerCtx } from "./scope";
import { cleanName } from "@/lib/validation";
import { toISODate } from "@/lib/dates";

// ---------------------------------------------------------------------------
// Visibility: a user can USE programmes owned by any ancestor-or-self of their
// scope root or by any unit inside their scope, and can MANAGE only the latter.
// ---------------------------------------------------------------------------

export async function programmeVisibility(tx: Tx, ctx: LedgerCtx) {
  const [subtree, ancestors] = await Promise.all([
    scopeUnitIds(tx, ctx),
    tx.orgUnitClosure.findMany({ where: { descendantId: ctx.scopeOrgUnitId, descendant: { accountId: ctx.accountId } }, select: { ancestorId: true } }),
  ]);
  const manage = new Set(subtree);
  const use = new Set([...subtree, ...ancestors.map((a) => a.ancestorId)]);
  return { manage, use };
}

const nameSchema = z
  .string({ required_error: "প্রোগ্রামের নাম আবশ্যক" })
  .transform(cleanName)
  .pipe(z.string().min(1, "প্রোগ্রামের নাম আবশ্যক").max(100, "নাম সর্বোচ্চ ১০০ অক্ষরের হতে পারে"));
const descSchema = z
  .string()
  .max(500, "বিবরণ সর্বোচ্চ ৫০০ অক্ষরের হতে পারে")
  .nullish()
  .transform((s) => (s == null ? null : s.trim() || null));

const createSchema = z.object({ name: nameSchema, description: descSchema });
const updateSchema = z.object({
  name: nameSchema.optional(),
  description: descSchema.optional(),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
});
const listSchema = z.object({ status: z.enum(["CURRENT", "ACTIVE", "INACTIVE", "ARCHIVED", "ALL"]).optional().default("CURRENT") });
const reorderSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) });

export type ProgrammeDTO = {
  id: string;
  ledgerType: LedgerType;
  name: string;
  description: string | null;
  status: ProgrammeStatus;
  sortOrder: number;
  ownerUnitId: string;
  ownerUnitName: string;
  canManage: boolean;
  sessionCount: number;
  attendanceCount: number;
  lastHeldOn: string | null;
  archivedAt: string | null;
};

async function toDTOs(tx: Tx, ids: string[], manage: Set<string>): Promise<ProgrammeDTO[]> {
  if (!ids.length) return [];
  const rows = await tx.programme.findMany({
    where: { id: { in: ids } },
    include: { orgUnit: { select: { name: true } }, _count: { select: { sessions: true } } },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
  const [att, last] = await Promise.all([
    tx.$queryRaw<{ programmeId: string; n: bigint }[]>`
      SELECT s."programmeId", count(a.id) AS n FROM "programme_sessions" s
      JOIN "attendance" a ON a."sessionId" = s.id
      WHERE s."programmeId" = ANY(${ids}::uuid[]) GROUP BY s."programmeId"`,
    tx.programmeSession.groupBy({ by: ["programmeId"], where: { programmeId: { in: ids } }, _max: { heldOn: true } }),
  ]);
  const attBy = new Map(att.map((r) => [r.programmeId, Number(r.n)]));
  const lastBy = new Map(last.map((r) => [r.programmeId, r._max.heldOn]));
  return rows.map((p) => ({
    id: p.id,
    ledgerType: p.ledgerType,
    name: p.name,
    description: p.description,
    status: p.status,
    sortOrder: p.sortOrder,
    ownerUnitId: p.orgUnitId,
    ownerUnitName: p.orgUnit.name,
    canManage: manage.has(p.orgUnitId),
    sessionCount: p._count.sessions,
    attendanceCount: attBy.get(p.id) ?? 0,
    lastHeldOn: lastBy.get(p.id) ? toISODate(lastBy.get(p.id)!) : null,
    archivedAt: p.archivedAt?.toISOString() ?? null,
  }));
}

export async function listProgrammes(ctx: LedgerCtx, ledger: LedgerType, query: unknown = {}) {
  assertLedgerAllowed(ctx, ledger);
  const { status } = parse(listSchema, query);
  const vis = await programmeVisibility(db, ctx);
  const statusWhere =
    status === "ALL" ? {} : status === "CURRENT" ? { status: { in: ["ACTIVE", "INACTIVE"] as ProgrammeStatus[] } } : { status: status as ProgrammeStatus };
  const rows = await db.programme.findMany({
    where: { accountId: ctx.accountId, ledgerType: ledger, orgUnitId: { in: [...vis.use] }, ...statusWhere },
    select: { id: true },
  });
  return toDTOs(db, rows.map((r) => r.id), vis.manage);
}

/** Loads a programme the caller may see; with `manage`, one the caller may change. */
export async function getProgrammeFor(tx: Tx, ctx: LedgerCtx, id: string, mode: "use" | "manage") {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError("NOT_FOUND", "প্রোগ্রাম পাওয়া যায়নি");
  const p = await tx.programme.findFirst({ where: { id, accountId: ctx.accountId } });
  const vis = await programmeVisibility(tx, ctx);
  if (!p || !vis.use.has(p.orgUnitId)) throw new AppError("NOT_FOUND", "প্রোগ্রাম পাওয়া যায়নি");
  assertLedgerAllowed(ctx, p.ledgerType);
  if (mode === "manage" && !vis.manage.has(p.orgUnitId)) {
    throw new AppError("FORBIDDEN", "এই প্রোগ্রামটি উপরের স্তরের; আপনি এটি ব্যবহার করতে পারেন কিন্তু পরিবর্তন করতে পারবেন না");
  }
  return { p, vis };
}

async function assertNameFree(tx: Tx, accountId: string, ledger: LedgerType, name: string, exceptId?: string) {
  const clash = await tx.programme.findFirst({
    where: { accountId, ledgerType: ledger, name: { equals: name, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) },
  });
  if (clash) {
    throw new AppError(
      "CONFLICT",
      clash.status === "ARCHIVED"
        ? `"${clash.name}" নামে একটি আর্কাইভ করা প্রোগ্রাম আছে। নতুন তৈরি না করে সেটি পুনরুদ্ধার করুন।`
        : `"${clash.name}" নামে প্রোগ্রাম ইতোমধ্যে আছে`,
      { existingId: clash.id, existingStatus: clash.status },
    );
  }
}

const uniqueGuard = async <T>(fn: () => Promise<T>) => {
  try {
    return await fn();
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") throw new AppError("CONFLICT", "একই নামে প্রোগ্রাম ইতোমধ্যে আছে");
    throw e;
  }
};

export async function createProgramme(ctx: LedgerCtx, ledger: LedgerType, input: unknown) {
  assertLedgerAllowed(ctx, ledger);
  const data = parse(createSchema, input);
  return uniqueGuard(() =>
    db.$transaction(async (tx) => {
      await assertNameFree(tx, ctx.accountId, ledger, data.name);
      const max = await tx.programme.aggregate({ where: { accountId: ctx.accountId, ledgerType: ledger }, _max: { sortOrder: true } });
      const p = await tx.programme.create({
        data: {
          accountId: ctx.accountId,
          ledgerType: ledger,
          orgUnitId: ctx.scopeOrgUnitId,
          name: data.name,
          description: data.description,
          sortOrder: (max._max.sortOrder ?? -1) + 1,
        },
      });
      await audit(tx, ctx, "programme.create", "programme", p.id, { after: { ledger, name: p.name, description: p.description } });
      const vis = await programmeVisibility(tx, ctx);
      return (await toDTOs(tx, [p.id], vis.manage))[0]!;
    }),
  );
}

/**
 * Edits name/description/active flag. Renaming is safe for history: sessions and
 * attendance reference the programme by id and keep the name they were created under.
 */
export async function updateProgramme(ctx: LedgerCtx, id: string, input: unknown) {
  const data = parse(updateSchema, input);
  return uniqueGuard(() =>
    db.$transaction(async (tx) => {
      const { p, vis } = await getProgrammeFor(tx, ctx, id, "manage");
      if (p.status === "ARCHIVED") throw new AppError("CONFLICT", "আর্কাইভ করা প্রোগ্রাম সম্পাদনা করা যায় না; আগে পুনরুদ্ধার করুন");
      if (data.name && data.name !== p.name) await assertNameFree(tx, ctx.accountId, p.ledgerType, data.name, p.id);
      const next = await tx.programme.update({
        where: { id: p.id },
        data: {
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.description !== undefined ? { description: data.description } : {}),
          ...(data.status ? { status: data.status } : {}),
        },
      });
      await audit(tx, ctx, "programme.update", "programme", p.id, {
        before: { name: p.name, description: p.description, status: p.status },
        after: { name: next.name, description: next.description, status: next.status },
      });
      return (await toDTOs(tx, [p.id], vis.manage))[0]!;
    }),
  );
}

export async function archiveProgramme(ctx: LedgerCtx, id: string) {
  return db.$transaction(async (tx) => {
    const { p, vis } = await getProgrammeFor(tx, ctx, id, "manage");
    if (p.status !== "ARCHIVED") {
      await tx.programme.update({ where: { id: p.id }, data: { status: "ARCHIVED", archivedAt: new Date() } });
      await audit(tx, ctx, "programme.archive", "programme", p.id, { before: { status: p.status }, after: { name: p.name, status: "ARCHIVED" } });
    }
    return (await toDTOs(tx, [p.id], vis.manage))[0]!;
  });
}

export async function restoreProgramme(ctx: LedgerCtx, id: string) {
  return db.$transaction(async (tx) => {
    const { p, vis } = await getProgrammeFor(tx, ctx, id, "manage");
    if (p.status === "ARCHIVED") {
      await tx.programme.update({ where: { id: p.id }, data: { status: "ACTIVE", archivedAt: null } });
      await audit(tx, ctx, "programme.restore", "programme", p.id, { after: { name: p.name, status: "ACTIVE" } });
    }
    return (await toDTOs(tx, [p.id], vis.manage))[0]!;
  });
}

/** Permanent delete — only for programmes that were never used by a session. */
export async function deleteProgramme(ctx: LedgerCtx, id: string) {
  return db.$transaction(async (tx) => {
    const { p } = await getProgrammeFor(tx, ctx, id, "manage");
    const sessions = await tx.programmeSession.count({ where: { programmeId: p.id } });
    if (sessions > 0) {
      throw new AppError("CONFLICT", `এই প্রোগ্রামের ${sessions}টি সেশন আছে। ইতিহাস রক্ষার জন্য মুছে না ফেলে আর্কাইভ করুন।`, { sessions });
    }
    await tx.programme.delete({ where: { id: p.id } });
    await audit(tx, ctx, "programme.delete", "programme", p.id, { before: { name: p.name, ledger: p.ledgerType, description: p.description } });
    return { deleted: true };
  });
}

export async function reorderProgrammes(ctx: LedgerCtx, ledger: LedgerType, input: unknown) {
  assertLedgerAllowed(ctx, ledger);
  const { ids } = parse(reorderSchema, input);
  return db.$transaction(async (tx) => {
    const vis = await programmeVisibility(tx, ctx);
    const rows = await tx.programme.findMany({ where: { id: { in: ids }, accountId: ctx.accountId, ledgerType: ledger } });
    if (rows.length !== new Set(ids).size || rows.some((r) => !vis.manage.has(r.orgUnitId))) {
      throw new AppError("NOT_FOUND", "প্রোগ্রাম পাওয়া যায়নি");
    }
    for (let i = 0; i < ids.length; i++) await tx.programme.update({ where: { id: ids[i]! }, data: { sortOrder: i } });
    await audit(tx, ctx, "programme.reorder", "programme", null, { after: { ledger, ids } });
    return { ok: true };
  });
}
