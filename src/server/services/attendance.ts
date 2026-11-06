import { Prisma, type AttendanceStatus, type LedgerType } from "@prisma/client";
import { z } from "zod";
import { db, type Tx } from "../db";
import { AppError } from "../errors";
import { audit } from "../audit";
import { parse } from "../validate";
import { assertLedgerAllowed, type LedgerCtx } from "./scope";
import { loadUnitTree, type UnitTree } from "./unit-tree";
import { authorizeHistoricalChange, isLockedDate } from "./history-policy";
import { monthRange } from "./sessions";
import { toDate, toISODate, todayISO } from "@/lib/dates";

/*
 * Attendance model
 * ----------------
 * Roster of a session (date d, unit U), as seen by a user with scope S:
 *   memberships of the session's ledger that are active on d (joiningDate ≤ d ≤ leftDate)
 *   whose assignment on d is inside subtree(U) ∩ subtree(S).
 * A roster member without an attendance row is UNMARKED.
 * Present = PRESENT + LATE (late is also counted separately).
 * Invariant: rosterSize = present + leave + absent + unmarked.
 */

export const STATUSES = ["PRESENT", "LATE", "LEAVE", "ABSENT"] as const;

/** Bangla-aware, number-aware name ordering ("সাথী ২" before "সাথী ১০"). */
const collator = new Intl.Collator("bn", { numeric: true, sensitivity: "base" });

export type Counts = { total: number; present: number; late: number; leave: number; absent: number; unmarked: number };

export function countStatuses(statuses: (AttendanceStatus | null)[]): Counts {
  const c: Counts = { total: statuses.length, present: 0, late: 0, leave: 0, absent: 0, unmarked: 0 };
  for (const s of statuses) {
    if (s === "PRESENT") c.present++;
    else if (s === "LATE") {
      c.present++;
      c.late++;
    } else if (s === "LEAVE") c.leave++;
    else if (s === "ABSENT") c.absent++;
    else c.unmarked++;
  }
  return c;
}

// ---------------------------------------------------------------------------
// Roster engine (shared by the session sheet and the monthly matrix)
// ---------------------------------------------------------------------------

type Membership = {
  id: string;
  personId: string;
  code: string;
  name: string;
  nameKey: string;
  joiningDate: string;
  leftDate: string | null;
  assignments: { unitId: string; from: string; to: string | null }[];
};

async function loadMemberships(tx: Tx, ctx: LedgerCtx, ledger: LedgerType, from: string, to: string, unitIds: string[], memberIds?: string[]) {
  const rows = await tx.member.findMany({
    where: {
      accountId: ctx.accountId,
      ledgerType: ledger,
      joiningDate: { lte: toDate(to) },
      OR: [{ leftDate: null }, { leftDate: { gte: toDate(from) } }],
      ...(memberIds ? { id: { in: memberIds } } : {}),
      assignments: {
        some: { orgUnitId: { in: unitIds }, effectiveFrom: { lte: toDate(to) }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: toDate(from) } }] },
      },
    },
    include: {
      person: { select: { code: true, name: true, nameNormalized: true } },
      assignments: { where: { effectiveFrom: { lte: toDate(to) }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: toDate(from) } }] } },
    },
  });
  return rows.map<Membership>((m) => ({
    id: m.id,
    personId: m.personId,
    code: m.person.code,
    name: m.person.name,
    nameKey: m.person.nameNormalized,
    joiningDate: toISODate(m.joiningDate),
    leftDate: m.leftDate ? toISODate(m.leftDate) : null,
    assignments: m.assignments.map((a) => ({ unitId: a.orgUnitId, from: toISODate(a.effectiveFrom), to: a.effectiveTo ? toISODate(a.effectiveTo) : null })),
  }));
}

/** The unit a membership belongs to on date d, if it is active then and that unit is allowed. */
function unitOn(m: Membership, d: string, allowed: Set<string>): string | null {
  if (d < m.joiningDate || (m.leftDate && d > m.leftDate)) return null;
  const a = m.assignments.find((x) => x.from <= d && (x.to === null || x.to >= d));
  return a && allowed.has(a.unitId) ? a.unitId : null;
}

type SessionRow = Prisma.ProgrammeSessionGetPayload<{ include: { programme: { select: { name: true } }; orgUnit: { select: { name: true } } } }>;

/** Session visible to the caller (own subtree or an ancestor's) + the unit set it covers for the caller. */
async function getSessionScope(tx: Tx, ctx: LedgerCtx, sessionId: string): Promise<{ s: SessionRow; tree: UnitTree; allowed: Set<string>; own: boolean }> {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) throw new AppError("NOT_FOUND", "সেশন পাওয়া যায়নি");
  const s = await tx.programmeSession.findFirst({
    where: { id: sessionId, accountId: ctx.accountId },
    include: { programme: { select: { name: true } }, orgUnit: { select: { name: true } } },
  });
  if (!s) throw new AppError("NOT_FOUND", "সেশন পাওয়া যায়নি");
  const tree = await loadUnitTree(tx, ctx);
  let allowed: Set<string>;
  let own = false;
  if (tree.byId.has(s.orgUnitId)) {
    allowed = new Set(tree.subtree(s.orgUnitId));
    own = true;
  } else {
    const isAncestor = await tx.orgUnitClosure.findFirst({ where: { ancestorId: s.orgUnitId, descendantId: ctx.scopeOrgUnitId } });
    if (!isAncestor) throw new AppError("NOT_FOUND", "সেশন পাওয়া যায়নি");
    allowed = new Set(tree.ordered.map((u) => u.id)); // only the caller's own part of an ancestor's session
  }
  assertLedgerAllowed(ctx, s.ledgerType);
  return { s, tree, allowed, own };
}

function readOnlyReason(heldOn: string): "LOCKED" | "FUTURE" | null {
  if (isLockedDate(heldOn)) return "LOCKED";
  if (heldOn > todayISO()) return "FUTURE";
  return null;
}

function unitsDTO(tree: UnitTree) {
  return tree.ordered.map((u) => ({ id: u.id, parentId: u.parentId, name: u.name, level: u.level, path: u.path, depth: u.depth, archived: u.archived }));
}

// ---------------------------------------------------------------------------
// Session sheet
// ---------------------------------------------------------------------------

export type SheetRow = { memberId: string; code: string; name: string; unitId: string; status: AttendanceStatus | null; version: string | null };

export async function getSheet(ctx: LedgerCtx, sessionId: string) {
  const { s, tree, allowed, own } = await getSessionScope(db, ctx, sessionId);
  const heldOn = toISODate(s.heldOn);
  const memberships = await loadMemberships(db, ctx, s.ledgerType, heldOn, heldOn, [...allowed]);
  const att = await db.attendance.findMany({ where: { sessionId: s.id }, select: { memberId: true, status: true, version: true } });
  const byMember = new Map(att.map((a) => [a.memberId, a]));
  const order = new Map(tree.ordered.map((u, i) => [u.id, i]));
  const rows: SheetRow[] = [];
  for (const m of memberships) {
    const unitId = unitOn(m, heldOn, allowed);
    if (!unitId) continue;
    const a = byMember.get(m.id);
    rows.push({ memberId: m.id, code: m.code, name: m.name, unitId, status: a?.status ?? null, version: a ? a.version.toString() : null });
  }
  const key = new Map(memberships.map((m) => [m.id, m.nameKey]));
  rows.sort((a, b) => order.get(a.unitId)! - order.get(b.unitId)! || collator.compare(key.get(a.memberId)!, key.get(b.memberId)!) || a.code.localeCompare(b.code));
  const reason = readOnlyReason(heldOn);
  const account = await db.account.findUniqueOrThrow({ where: { id: ctx.accountId }, select: { name: true } });
  return {
    session: {
      id: s.id,
      ledgerType: s.ledgerType,
      programmeId: s.programmeId,
      programmeName: s.programme.name,
      programmeNameAtCreation: s.programmeName || s.programme.name,
      title: s.title,
      heldOn,
      unitId: s.orgUnitId,
      unitName: s.orgUnit.name,
      ownSession: own,
      accountName: account.name,
    },
    canMark: reason === null,
    readOnlyReason: reason,
    units: unitsDTO(tree),
    rows,
    summary: countStatuses(rows.map((r) => r.status)),
  };
}

// ---------------------------------------------------------------------------
// Saving with optimistic concurrency
// ---------------------------------------------------------------------------

const changeSchema = z.object({
  memberId: z.string().uuid(),
  status: z.enum(STATUSES).nullable(),
  /** Version the client last saw; null when it saw the cell unmarked. */
  expectedVersion: z.string().regex(/^\d+$/).nullable(),
});
const saveSchema = z.object({ changes: z.array(changeSchema).min(1, "কোনো পরিবর্তন নেই").max(1000, "একবারে সর্বোচ্চ ১০০০টি পরিবর্তন") });

export type CellState = { memberId: string; status: AttendanceStatus | null; version: string | null };

/**
 * Applies status changes. Each change carries the version the client saw; if the
 * cell changed meanwhile (another admin), that change is NOT applied and the
 * current value is returned as a conflict — nobody's update is silently lost.
 * Independent cells never conflict. Every applied change is recorded in
 * attendance_events by a database trigger.
 */
export async function saveAttendance(ctx: LedgerCtx, sessionId: string, input: unknown) {
  const { changes } = parse(saveSchema, input);
  const ids = changes.map((c) => c.memberId);
  if (new Set(ids).size !== ids.length) throw new AppError("VALIDATION", "একই ব্যক্তির একাধিক পরিবর্তন একসাথে পাঠানো যায় না");

  return db.$transaction(
    async (tx) => {
      const { s, allowed } = await getSessionScope(tx, ctx, sessionId);
      const heldOn = toISODate(s.heldOn);
      if (heldOn > todayISO()) throw new AppError("CONFLICT", "আগামী তারিখের সেশনে এখনো উপস্থিতি নেওয়া যায় না");
      if (isLockedDate(heldOn)) {
        await authorizeHistoricalChange(tx, { accountId: ctx.accountId, userId: ctx.userId, permissions: ctx.permissions }, {
          ledgerType: s.ledgerType,
          from: heldOn,
          to: heldOn,
          correctionId: null,
          message: "পুরোনো মাসের উপস্থিতি পরিবর্তন করা যায় না (ইতিহাস লক)",
        });
      }

      // Every member must be on this caller's roster for the session.
      const memberships = await loadMemberships(tx, ctx, s.ledgerType, heldOn, heldOn, [...allowed], ids);
      const unitOf = new Map<string, string>();
      for (const m of memberships) {
        const u = unitOn(m, heldOn, allowed);
        if (u) unitOf.set(m.id, u);
      }
      const outside = ids.filter((id) => !unitOf.has(id));
      if (outside.length) throw new AppError("NOT_FOUND", "কিছু ব্যক্তি এই সেশনের তালিকায় নেই বা আপনার সীমার বাইরে", { memberIds: outside });

      // Attribute trigger-written history to this user (transaction-local).
      await tx.$queryRaw`SELECT set_config('app.user_id', ${ctx.userId}, true)`;
      const locked = await tx.$queryRaw<{ memberId: string; status: AttendanceStatus; version: bigint }[]>`
        SELECT "memberId", status, version FROM "attendance"
        WHERE "sessionId" = ${s.id}::uuid AND "memberId" = ANY(${ids}::uuid[]) FOR UPDATE`;
      const current = new Map(locked.map((r) => [r.memberId, r]));

      const applied: CellState[] = [];
      const conflicts: CellState[] = [];
      const counts = { set: 0, cleared: 0, unchanged: 0 };
      for (const c of changes) {
        const cur = current.get(c.memberId);
        const curVersion = cur ? cur.version.toString() : null;
        if (curVersion !== c.expectedVersion) {
          conflicts.push({ memberId: c.memberId, status: cur?.status ?? null, version: curVersion });
          continue;
        }
        if (c.status === null) {
          if (cur) {
            await tx.$executeRaw`DELETE FROM "attendance" WHERE "sessionId" = ${s.id}::uuid AND "memberId" = ${c.memberId}::uuid`;
            counts.cleared++;
          } else counts.unchanged++;
          applied.push({ memberId: c.memberId, status: null, version: null });
          continue;
        }
        if (cur) {
          if (cur.status === c.status) {
            counts.unchanged++;
            applied.push({ memberId: c.memberId, status: cur.status, version: curVersion });
            continue;
          }
          const [r] = await tx.$queryRaw<{ version: bigint }[]>`
            UPDATE "attendance" SET status = ${c.status}::"AttendanceStatus", version = nextval('attendance_version_seq'),
              "updatedById" = ${ctx.userId}::uuid, "updatedAt" = now()
            WHERE "sessionId" = ${s.id}::uuid AND "memberId" = ${c.memberId}::uuid RETURNING version`;
          applied.push({ memberId: c.memberId, status: c.status, version: r!.version.toString() });
          counts.set++;
        } else {
          const r = await tx.$queryRaw<{ version: bigint }[]>`
            INSERT INTO "attendance" (id, "sessionId", "memberId", status, "orgUnitIdSnapshot", "recordedById", "updatedById", "createdAt", "updatedAt")
            VALUES (gen_random_uuid(), ${s.id}::uuid, ${c.memberId}::uuid, ${c.status}::"AttendanceStatus", ${unitOf.get(c.memberId)!}::uuid,
                    ${ctx.userId}::uuid, ${ctx.userId}::uuid, now(), now())
            ON CONFLICT ("sessionId", "memberId") DO NOTHING RETURNING version`;
          if (!r.length) {
            // Someone inserted concurrently between our read and write.
            const now = await tx.attendance.findUnique({ where: { sessionId_memberId: { sessionId: s.id, memberId: c.memberId } } });
            conflicts.push({ memberId: c.memberId, status: now?.status ?? null, version: now ? now.version.toString() : null });
            continue;
          }
          applied.push({ memberId: c.memberId, status: c.status, version: r[0]!.version.toString() });
          counts.set++;
        }
      }
      if (counts.set || counts.cleared) {
        await audit(tx, ctx, "attendance.save", "session", s.id, {
          after: { programme: s.programme.name, heldOn, changed: counts.set + counts.cleared, cleared: counts.cleared, conflicts: conflicts.length },
        });
      }
      return { applied, conflicts };
    },
    { timeout: 60_000 },
  );
}

/** Change history of one cell, newest first. */
export async function getCellHistory(ctx: LedgerCtx, sessionId: string, memberId: string) {
  const { s, allowed } = await getSessionScope(db, ctx, sessionId);
  const heldOn = toISODate(s.heldOn);
  const [m] = await loadMemberships(db, ctx, s.ledgerType, heldOn, heldOn, [...allowed], [memberId]);
  if (!m || !unitOn(m, heldOn, allowed)) throw new AppError("NOT_FOUND", "এই ব্যক্তি এই সেশনের তালিকায় নেই");
  const events = await db.attendanceEvent.findMany({
    where: { sessionId: s.id, memberId, accountId: ctx.accountId },
    orderBy: { id: "desc" },
    take: 100,
  });
  const users = await db.user.findMany({ where: { id: { in: events.map((e) => e.changedById).filter((x): x is string => !!x) } }, select: { id: true, username: true } });
  const name = new Map(users.map((u) => [u.id, u.username]));
  return events.map((e) => ({
    id: e.id.toString(),
    from: e.fromStatus,
    to: e.toStatus,
    by: e.changedById ? (name.get(e.changedById) ?? "—") : "—",
    at: e.changedAt.toISOString(),
  }));
}

// ---------------------------------------------------------------------------
// Monthly matrix
// ---------------------------------------------------------------------------

const monthlySchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100),
  month: z.coerce.number().int().min(1).max(12),
  programmeId: z.string().uuid().optional(),
});

/** Cell: a status, "U" = unmarked (on roster), "F" = future session, null = not applicable. */
export type Cell = AttendanceStatus | "U" | "F" | null;

export async function getMonthly(ctx: LedgerCtx, ledger: LedgerType, query: unknown) {
  assertLedgerAllowed(ctx, ledger);
  const q = parse(monthlySchema, query);
  const { from, to } = monthRange(q.year, q.month);
  const today = todayISO();
  const tree = await loadUnitTree(db, ctx);
  const scopeIds = tree.ordered.map((u) => u.id);
  const ancestors = (await db.orgUnitClosure.findMany({ where: { descendantId: ctx.scopeOrgUnitId, depth: { gt: 0 } }, select: { ancestorId: true } })).map(
    (a) => a.ancestorId,
  );
  const sessions = await db.programmeSession.findMany({
    where: {
      accountId: ctx.accountId,
      ledgerType: ledger,
      heldOn: { gte: toDate(from), lte: toDate(to) },
      orgUnitId: { in: [...scopeIds, ...ancestors] },
      ...(q.programmeId ? { programmeId: q.programmeId } : {}),
    },
    include: { programme: { select: { name: true, sortOrder: true } }, orgUnit: { select: { name: true } } },
    orderBy: [{ heldOn: "asc" }, { programme: { sortOrder: "asc" } }, { createdAt: "asc" }],
  });
  const allowedBySession = sessions.map((s) => new Set(tree.byId.has(s.orgUnitId) ? tree.subtree(s.orgUnitId) : scopeIds));
  const memberships = await loadMemberships(db, ctx, ledger, from, to, scopeIds);
  const att = sessions.length
    ? await db.attendance.findMany({ where: { sessionId: { in: sessions.map((s) => s.id) } }, select: { sessionId: true, memberId: true, status: true } })
    : [];
  const statusOf = new Map(att.map((a) => [`${a.sessionId}:${a.memberId}`, a.status]));

  // One row per person (a person can have two memberships in a month after reactivation).
  type Row = { personId: string; memberIds: string[]; code: string; name: string; nameKey: string; unitId: string; cells: Cell[] };
  const rows = new Map<string, Row>();
  const scopeSet = new Set(scopeIds);
  for (const m of memberships) {
    // Group under the unit held on the last active day of the month.
    const lastDay = m.leftDate && m.leftDate < to ? m.leftDate : to;
    const unit = unitOn(m, lastDay, scopeSet) ?? m.assignments.filter((a) => scopeSet.has(a.unitId)).sort((a, b) => b.from.localeCompare(a.from))[0]?.unitId;
    if (!unit) continue;
    const row: Row = rows.get(m.personId) ?? {
      personId: m.personId,
      memberIds: [],
      code: m.code,
      name: m.name,
      nameKey: m.nameKey,
      unitId: unit,
      cells: sessions.map(() => null),
    };
    row.memberIds.push(m.id);
    sessions.forEach((s, i) => {
      const d = toISODate(s.heldOn);
      if (!unitOn(m, d, allowedBySession[i]!)) return;
      row.cells[i] = d > today ? "F" : (statusOf.get(`${s.id}:${m.id}`) ?? "U");
    });
    rows.set(m.personId, row);
  }
  const order = new Map(tree.ordered.map((u, i) => [u.id, i]));
  const list = [...rows.values()].sort((a, b) => order.get(a.unitId)! - order.get(b.unitId)! || collator.compare(a.nameKey, b.nameKey) || a.code.localeCompare(b.code));

  const asStatus = (c: Cell): AttendanceStatus | null => (c === "U" ? null : (c as AttendanceStatus));
  const applicable = (c: Cell) => c !== null && c !== "F";
  const sessionTotals = sessions.map((_, i) => countStatuses(list.map((r) => r.cells[i]!).filter(applicable).map(asStatus)));
  const rowTotals = list.map((r) => countStatuses(r.cells.filter(applicable).map(asStatus)));
  const overall = countStatuses(list.flatMap((r) => r.cells.filter(applicable).map(asStatus)));
  const account = await db.account.findUniqueOrThrow({ where: { id: ctx.accountId }, select: { name: true } });

  return {
    year: q.year,
    month: q.month,
    accountName: account.name,
    locked: isLockedDate(to),
    units: unitsDTO(tree),
    sessions: sessions.map((s) => ({
      id: s.id,
      programmeId: s.programmeId,
      programmeName: s.programme.name,
      heldOn: toISODate(s.heldOn),
      title: s.title,
      unitName: s.orgUnit.name,
      future: toISODate(s.heldOn) > today,
    })),
    rows: list.map((r, i) => ({ personId: r.personId, memberIds: r.memberIds, code: r.code, name: r.name, unitId: r.unitId, cells: r.cells, totals: rowTotals[i]! })),
    sessionTotals,
    summary: { workforce: list.length, sessions: sessions.length, ...overall },
  };
}

