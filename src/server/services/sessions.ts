import type { LedgerType } from "@prisma/client";
import { z } from "zod";
import { db, type Tx } from "../db";
import { AppError } from "../errors";
import { audit } from "../audit";
import { parse } from "../validate";
import { assertLedgerAllowed, type LedgerCtx } from "./scope";
import { loadUnitTree } from "./unit-tree";
import { getProgrammeFor, programmeVisibility } from "./programmes";
import { authorizeHistoricalChange, isLockedDate, lockBoundary } from "./history-policy";
import { addDaysISO, isValidISODate, toDate, toISODate, todayISO } from "@/lib/dates";
import { cleanName } from "@/lib/validation";

/** Sessions can be planned at most this far ahead. */
const MAX_FUTURE_DAYS = 366;

const isoDate = z.string({ required_error: "তারিখ দিন" }).trim().refine(isValidISODate, "সঠিক তারিখ দিন");
const title = z
  .string()
  .max(150, "শিরোনাম সর্বোচ্চ ১৫০ অক্ষরের হতে পারে")
  .nullish()
  .transform((s) => (s == null ? null : cleanName(s) || null));

const createSchema = z.object({
  programmeId: z.string({ required_error: "প্রোগ্রাম নির্বাচন করুন" }).uuid("প্রোগ্রাম নির্বাচন করুন"),
  heldOn: isoDate,
  orgUnitId: z.string().uuid().optional(),
  title,
});
const updateSchema = z.object({ heldOn: isoDate.optional(), orgUnitId: z.string().uuid().optional(), title: title.optional() });
const listSchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100),
  month: z.coerce.number().int().min(1).max(12),
  programmeId: z.string().uuid().optional(),
});

export type SessionDTO = {
  id: string;
  programmeId: string;
  programmeName: string;
  /** Name when the session was created (differs if the programme was renamed). */
  programmeNameAtCreation: string;
  programmeStatus: string;
  heldOn: string;
  orgUnitId: string;
  unitPath: string;
  title: string | null;
  counts: { present: number; late: number; leave: number; absent: number; recorded: number };
  locked: boolean;
  canManage: boolean;
  canDelete: boolean;
};

export function monthRange(year: number, month: number) {
  const from = `${year}-${String(month).padStart(2, "0")}-01`;
  const next = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  return { from, to: addDaysISO(next, -1) };
}

async function sessionVisibility(tx: Tx, ctx: LedgerCtx) {
  const tree = await loadUnitTree(tx, ctx);
  const ancestors = await tx.orgUnitClosure.findMany({ where: { descendantId: ctx.scopeOrgUnitId, depth: { gt: 0 } }, select: { ancestorId: true } });
  // Sessions of ancestor units cover this scope too (read-only for the caller).
  return { tree, manage: new Set(tree.ordered.map((u) => u.id)), ancestors: ancestors.map((a) => a.ancestorId) };
}

async function toDTOs(tx: Tx, ids: string[], manage: Set<string>, pathOf: (id: string) => string): Promise<SessionDTO[]> {
  if (!ids.length) return [];
  const rows = await tx.programmeSession.findMany({
    where: { id: { in: ids } },
    include: { programme: { select: { name: true, status: true, sortOrder: true } } },
    orderBy: [{ heldOn: "asc" }, { createdAt: "asc" }],
  });
  const counts = await tx.attendance.groupBy({ by: ["sessionId", "status"], where: { sessionId: { in: ids } }, _count: true });
  const c = new Map<string, SessionDTO["counts"]>();
  for (const r of counts) {
    const x = c.get(r.sessionId) ?? { present: 0, late: 0, leave: 0, absent: 0, recorded: 0 };
    const key = r.status === "PRESENT" ? "present" : r.status === "LATE" ? "late" : r.status === "LEAVE" ? "leave" : "absent";
    x[key] += r._count;
    x.recorded += r._count;
    c.set(r.sessionId, x);
  }
  return rows.map((s) => {
    const heldOn = toISODate(s.heldOn);
    const counts = c.get(s.id) ?? { present: 0, late: 0, leave: 0, absent: 0, recorded: 0 };
    const locked = isLockedDate(heldOn);
    const canManage = manage.has(s.orgUnitId) && !locked;
    return {
      id: s.id,
      programmeId: s.programmeId,
      programmeName: s.programme.name,
      programmeNameAtCreation: s.programmeName || s.programme.name,
      programmeStatus: s.programme.status,
      heldOn,
      orgUnitId: s.orgUnitId,
      unitPath: pathOf(s.orgUnitId),
      title: s.title,
      counts,
      locked,
      canManage,
      canDelete: canManage && counts.recorded === 0,
    };
  });
}

export async function listSessions(ctx: LedgerCtx, ledger: LedgerType, query: unknown) {
  assertLedgerAllowed(ctx, ledger);
  const q = parse(listSchema, query);
  const { from, to } = monthRange(q.year, q.month);
  const vis = await sessionVisibility(db, ctx);
  const rows = await db.programmeSession.findMany({
    where: {
      accountId: ctx.accountId,
      ledgerType: ledger,
      heldOn: { gte: toDate(from), lte: toDate(to) },
      orgUnitId: { in: [...vis.manage, ...vis.ancestors] },
      ...(q.programmeId ? { programmeId: q.programmeId } : {}),
    },
    select: { id: true },
  });
  const ancestorNames = new Map(
    (await db.orgUnit.findMany({ where: { id: { in: vis.ancestors } }, select: { id: true, name: true } })).map((u) => [u.id, `${u.name} (উপরের স্তর)`]),
  );
  return {
    year: q.year,
    month: q.month,
    locked: isLockedDate(to),
    lockBoundary: lockBoundary(),
    sessions: await toDTOs(db, rows.map((r) => r.id), vis.manage, (id) => vis.tree.byId.get(id)?.path ?? ancestorNames.get(id) ?? "—"),
  };
}

function assertDateWindow(heldOn: string) {
  if (heldOn > addDaysISO(todayISO(), MAX_FUTURE_DAYS)) throw new AppError("VALIDATION", "এক বছরের বেশি পরের তারিখে সেশন তৈরি করা যায় না");
}

/** Locked dates can only change through an approved correction (none can be supplied yet). */
async function assertUnlocked(tx: Tx, ctx: LedgerCtx, ledger: LedgerType, dates: string[]) {
  const locked = dates.filter((d) => isLockedDate(d)).sort();
  if (!locked.length) return null;
  return authorizeHistoricalChange(tx, { accountId: ctx.accountId, userId: ctx.userId, permissions: ctx.permissions }, {
    ledgerType: ledger,
    from: locked[0]!,
    to: locked[locked.length - 1]!,
    correctionId: null,
    message: "পুরোনো মাসের সেশন তৈরি, পরিবর্তন বা মুছে ফেলা যায় না (ইতিহাস লক)। শুধু চলতি মাস ও পরবর্তী তারিখে সেশন পরিচালনা করা যায়।",
    details: { lockBoundary: lockBoundary() },
  });
}

const uniqueGuard = async <T>(fn: () => Promise<T>) => {
  try {
    return await fn();
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") {
      throw new AppError("CONFLICT", "একই দিনে একই ইউনিটে এই প্রোগ্রামের সেশন ইতোমধ্যে আছে");
    }
    throw e;
  }
};

export async function createSession(ctx: LedgerCtx, ledger: LedgerType, input: unknown) {
  assertLedgerAllowed(ctx, ledger);
  const data = parse(createSchema, input);
  assertDateWindow(data.heldOn);
  return uniqueGuard(() =>
    db.$transaction(async (tx) => {
      const { p } = await getProgrammeFor(tx, ctx, data.programmeId, "use");
      if (p.ledgerType !== ledger) throw new AppError("NOT_FOUND", "প্রোগ্রাম পাওয়া যায়নি");
      if (p.status !== "ACTIVE") throw new AppError("CONFLICT", "নিষ্ক্রিয় বা আর্কাইভ করা প্রোগ্রামের নতুন সেশন তৈরি করা যায় না");
      const vis = await sessionVisibility(tx, ctx);
      const unitId = data.orgUnitId ?? ctx.scopeOrgUnitId;
      const unit = vis.tree.byId.get(unitId);
      if (!unit) throw new AppError("NOT_FOUND", "সাংগঠনিক ইউনিট পাওয়া যায়নি");
      if (unit.archived) throw new AppError("CONFLICT", "আর্কাইভ করা ইউনিটে সেশন তৈরি করা যায় না");
      if (unit.ledgerType && unit.ledgerType !== ledger) throw new AppError("VALIDATION", "ইউনিটটি অন্য খাতার");
      await assertUnlocked(tx, ctx, ledger, [data.heldOn]);
      const s = await tx.programmeSession.create({
        data: {
          accountId: ctx.accountId,
          programmeId: p.id,
          programmeName: p.name,
          ledgerType: ledger,
          orgUnitId: unitId,
          heldOn: toDate(data.heldOn),
          title: data.title,
          createdById: ctx.userId,
        },
      });
      await audit(tx, ctx, "session.create", "session", s.id, {
        after: { ledger, programme: p.name, heldOn: data.heldOn, unit: unit.path, title: data.title },
      });
      return (await toDTOs(tx, [s.id], vis.manage, (id) => vis.tree.byId.get(id)?.path ?? "—"))[0]!;
    }),
  );
}

async function getSessionFor(tx: Tx, ctx: LedgerCtx, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError("NOT_FOUND", "সেশন পাওয়া যায়নি");
  const vis = await sessionVisibility(tx, ctx);
  const s = await tx.programmeSession.findFirst({ where: { id, accountId: ctx.accountId } });
  if (!s || (!vis.manage.has(s.orgUnitId) && !vis.ancestors.includes(s.orgUnitId))) throw new AppError("NOT_FOUND", "সেশন পাওয়া যায়নি");
  assertLedgerAllowed(ctx, s.ledgerType);
  if (!vis.manage.has(s.orgUnitId)) throw new AppError("FORBIDDEN", "উপরের স্তরের সেশন পরিবর্তন করা যায় না");
  return { s, vis };
}

export async function updateSession(ctx: LedgerCtx, id: string, input: unknown) {
  const data = parse(updateSchema, input);
  if (data.heldOn) assertDateWindow(data.heldOn);
  return uniqueGuard(() =>
    db.$transaction(async (tx) => {
      const { s, vis } = await getSessionFor(tx, ctx, id);
      const cur = toISODate(s.heldOn);
      const next = data.heldOn ?? cur;
      await assertUnlocked(tx, ctx, s.ledgerType, [cur, next]);
      const unitId = data.orgUnitId ?? s.orgUnitId;
      if (unitId !== s.orgUnitId) {
        const u = vis.tree.byId.get(unitId);
        if (!u) throw new AppError("NOT_FOUND", "সাংগঠনিক ইউনিট পাওয়া যায়নি");
        if (u.archived) throw new AppError("CONFLICT", "আর্কাইভ করা ইউনিটে সেশন সরানো যায় না");
        if (u.ledgerType && u.ledgerType !== s.ledgerType) throw new AppError("VALIDATION", "ইউনিটটি অন্য খাতার");
      }
      if ((next !== cur || unitId !== s.orgUnitId) && (await tx.attendance.count({ where: { sessionId: s.id } })) > 0) {
        throw new AppError("CONFLICT", "এই সেশনে উপস্থিতি নেওয়া হয়েছে; তারিখ বা ইউনিট পরিবর্তন করা যায় না");
      }
      const updated = await tx.programmeSession.update({
        where: { id: s.id },
        data: { heldOn: toDate(next), orgUnitId: unitId, ...(data.title !== undefined ? { title: data.title } : {}) },
      });
      await audit(tx, ctx, "session.update", "session", s.id, {
        before: { heldOn: cur, orgUnitId: s.orgUnitId, title: s.title },
        after: { heldOn: next, orgUnitId: unitId, title: updated.title },
      });
      return (await toDTOs(tx, [s.id], vis.manage, (uid) => vis.tree.byId.get(uid)?.path ?? "—"))[0]!;
    }),
  );
}

export async function deleteSession(ctx: LedgerCtx, id: string) {
  return db.$transaction(async (tx) => {
    const { s } = await getSessionFor(tx, ctx, id);
    const heldOn = toISODate(s.heldOn);
    await assertUnlocked(tx, ctx, s.ledgerType, [heldOn]);
    const att = await tx.attendance.count({ where: { sessionId: s.id } });
    if (att > 0) throw new AppError("CONFLICT", `এই সেশনে ${att}টি উপস্থিতির রেকর্ড আছে; মুছে ফেলা যায় না`);
    await tx.note.deleteMany({ where: { sessionId: s.id } });
    await tx.programmeSession.delete({ where: { id: s.id } });
    await audit(tx, ctx, "session.delete", "session", s.id, { before: { programme: s.programmeName, heldOn, orgUnitId: s.orgUnitId, title: s.title } });
    return { deleted: true };
  });
}

/** Years offered by the selector: from the earliest session (or this year) to next year. */
export async function getPeriods(ctx: LedgerCtx, ledger: LedgerType) {
  assertLedgerAllowed(ctx, ledger);
  const today = todayISO();
  const year = Number(today.slice(0, 4));
  const first = await db.programmeSession.findFirst({
    where: { accountId: ctx.accountId, ledgerType: ledger },
    orderBy: { heldOn: "asc" },
    select: { heldOn: true },
  });
  const firstYear = Math.min(first ? first.heldOn.getUTCFullYear() : year, year - 1);
  const vis = await programmeVisibility(db, ctx);
  return {
    current: { year, month: Number(today.slice(5, 7)) },
    years: Array.from({ length: year + 1 - firstYear + 1 }, (_, i) => firstYear + i),
    lockBoundary: lockBoundary(),
    canManageAny: vis.manage.size > 0,
  };
}
