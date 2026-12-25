import { Prisma, type LedgerType, type MemberStatus } from "@prisma/client";
import { db, type Tx } from "../db";
import { AppError } from "../errors";
import { audit } from "../audit";
import { parse } from "../validate";
import { assertLedgerAllowed, type LedgerCtx } from "./scope";
import { loadUnitTree, type UnitTree } from "./unit-tree";
import { assertNoHistoryImpact, assertNotFuture } from "./history-guard";
import { byManualOrder } from "./attendance";
import {
  bulkCreateSchema,
  bulkDeactivateSchema,
  bulkTransferSchema,
  bulkUpdateSchema,
  changeLedgerSchema,
  createMemberSchema,
  deactivateSchema,
  listQuerySchema,
  reactivateSchema,
  reorderSchema,
  transferSchema,
  updateMemberSchema,
} from "@/lib/member-validation";
import { normalizeMobile, normalizeName } from "@/lib/normalize";
import { addDaysISO, toDate, toISODate } from "@/lib/dates";
import { LEDGER_LABEL, duplicateLedgerGroup, ledgersForLevel } from "@/lib/org-levels";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type MemberDTO = {
  id: string;
  personId: string;
  code: string;
  name: string;
  mobile: string | null;
  department: string | null;
  series: string | null;
  ledgerType: LedgerType;
  joiningDate: string;
  leftDate: string | null;
  status: MemberStatus;
  statusReason: string | null;
  unitId: string;
  unitName: string;
  unitPath: string;
  unitLevel: string;
};

export type DuplicateCandidate = {
  personId: string;
  memberId: string | null;
  code: string;
  name: string;
  mobile: string | null;
  ledgerType: LedgerType | null;
  status: MemberStatus | null;
  unitPath: string | null;
  reasons: ("MOBILE" | "NAME_UNIT")[];
};

const memberInclude = {
  person: true,
  assignments: { orderBy: { effectiveFrom: "desc" as const } },
} satisfies Prisma.MemberInclude;
type MemberRow = Prisma.MemberGetPayload<{ include: typeof memberInclude }>;

function toDTO(m: MemberRow, tree: UnitTree): MemberDTO {
  const cur = m.assignments[0]!;
  const unit = tree.byId.get(cur.orgUnitId);
  return {
    id: m.id,
    personId: m.personId,
    code: m.person.code,
    name: m.person.name,
    mobile: m.person.mobile,
    department: m.person.department,
    series: m.person.series,
    ledgerType: m.ledgerType,
    joiningDate: toISODate(m.joiningDate),
    leftDate: m.leftDate ? toISODate(m.leftDate) : null,
    status: m.status,
    statusReason: m.statusReason,
    unitId: cur.orgUnitId,
    unitName: unit?.name ?? "—",
    unitPath: unit?.path ?? "—",
    unitLevel: unit?.level ?? "",
  };
}

// ---------------------------------------------------------------------------
// Scope helpers
// ---------------------------------------------------------------------------

/** Active, in-scope unit for placing a member. */
function requireActiveUnit(tree: UnitTree, unitId: string, ledger: LedgerType) {
  const u = tree.byId.get(unitId);
  if (!u) throw new AppError("NOT_FOUND", "সাংগঠনিক ইউনিট পাওয়া যায়নি");
  if (u.archived) throw new AppError("CONFLICT", "আর্কাইভ করা ইউনিটে জনশক্তি যুক্ত বা স্থানান্তর করা যায় না");
  if (u.ledgerType && u.ledgerType !== ledger) throw new AppError("VALIDATION", `"${u.name}" ইউনিটটি ${LEDGER_LABEL[u.ledgerType]} খাতার, ${LEDGER_LABEL[ledger]}দের জন্য নয়`);
  return u;
}

/**
 * Loads a membership only if it belongs to the caller's account, to an allowed
 * ledger, and its current (latest) unit is inside the caller's scope.
 */
async function getMemberInScope(tx: Tx, ctx: LedgerCtx, tree: UnitTree, memberId: string, lock = false): Promise<MemberRow> {
  if (!/^[0-9a-f-]{36}$/i.test(memberId)) throw new AppError("NOT_FOUND", "জনশক্তি পাওয়া যায়নি");
  if (lock) await tx.$queryRaw`SELECT id FROM "members" WHERE id = ${memberId}::uuid FOR UPDATE`;
  const m = await tx.member.findFirst({ where: { id: memberId, accountId: ctx.accountId }, include: memberInclude });
  if (!m || !m.assignments[0] || !tree.byId.has(m.assignments[0].orgUnitId) || !ledgersForLevel(ctx.scopeLevel).includes(m.ledgerType)) {
    throw new AppError("NOT_FOUND", "জনশক্তি পাওয়া যায়নি");
  }
  return m;
}

async function allocateCodes(tx: Tx, accountId: string, n: number): Promise<{ seq: number; code: string }[]> {
  const rows = await tx.$queryRaw<{ personSeq: number }[]>`
    UPDATE "accounts" SET "personSeq" = "personSeq" + ${n} WHERE id = ${accountId}::uuid RETURNING "personSeq"`;
  const last = rows[0]!.personSeq;
  return Array.from({ length: n }, (_, i) => {
    const seq = last - n + 1 + i;
    return { seq, code: `M-${String(seq).padStart(5, "0")}` };
  });
}

/** Position for a newly added membership: after everyone already in the ledger. */
async function nextSortOrder(tx: Tx, accountId: string, ledger: LedgerType): Promise<number> {
  const r = await tx.member.aggregate({ where: { accountId, ledgerType: ledger }, _max: { sortOrder: true } });
  return (r._max.sortOrder ?? 0) + 1;
}

// ---------------------------------------------------------------------------
// Duplicate detection
// ---------------------------------------------------------------------------

type DupProbe = { nameNormalized: string; mobileNormalized: string | null; unitId: string };

/**
 * Finds existing people that look like the probe: same mobile number, or the
 * same name in the same org unit. Searches the whole account (all ledgers,
 * active or not) so re-entries and promotions are noticed too.
 */
export async function findDuplicates(
  tx: Tx,
  accountId: string,
  tree: UnitTree,
  ledger: LedgerType,
  probes: DupProbe[],
  excludePersonIds: string[] = [],
): Promise<DuplicateCandidate[][]> {
  const group = duplicateLedgerGroup(ledger);
  const names = [...new Set(probes.map((p) => p.nameNormalized))];
  const mobiles = [...new Set(probes.map((p) => p.mobileNormalized).filter((m): m is string => !!m))];
  if (!names.length && !mobiles.length) return probes.map(() => []);
  const persons = await tx.person.findMany({
    where: {
      accountId,
      id: { notIn: excludePersonIds },
      memberships: { some: { ledgerType: { in: group } } },
      OR: [{ nameNormalized: { in: names } }, ...(mobiles.length ? [{ mobileNormalized: { in: mobiles } }] : [])],
    },
    include: {
      memberships: {
        where: { ledgerType: { in: group } },
        orderBy: { joiningDate: "desc" },
        take: 1,
        include: { assignments: { orderBy: { effectiveFrom: "desc" }, take: 1 } },
      },
    },
    take: 500,
  });
  return probes.map((p) => {
    const out: DuplicateCandidate[] = [];
    for (const person of persons) {
      const latest = person.memberships[0];
      const unitId = latest?.assignments[0]?.orgUnitId ?? null;
      const reasons: DuplicateCandidate["reasons"] = [];
      if (p.mobileNormalized && person.mobileNormalized === p.mobileNormalized) reasons.push("MOBILE");
      if (person.nameNormalized === p.nameNormalized && unitId === p.unitId) reasons.push("NAME_UNIT");
      if (!reasons.length) continue;
      const inScope = !!unitId && tree.byId.has(unitId);
      if (!inScope) {
        // The match is outside the caller's organisational scope: warn without
        // revealing that person's identity or contact details.
        out.push({
          personId: `outside-${out.length}`,
          memberId: null,
          code: "—",
          name: "আপনার সীমার বাইরের একজন",
          mobile: null,
          ledgerType: null,
          status: null,
          unitPath: "(আপনার সীমার বাইরে)",
          reasons,
        });
        continue;
      }
      out.push({
        personId: person.id,
        memberId: latest?.id ?? null,
        code: person.code,
        name: person.name,
        mobile: person.mobile,
        ledgerType: latest?.ledgerType ?? null,
        status: latest?.status ?? null,
        unitPath: tree.byId.get(unitId)!.path,
        reasons,
      });
    }
    return out;
  });
}

export async function checkDuplicates(ctx: LedgerCtx, ledger: LedgerType, input: { name: string; mobile?: string | null; orgUnitId: string; excludePersonId?: string }) {
  const tree = await loadUnitTree(db, ctx);
  const [c] = await findDuplicates(
    db,
    ctx.accountId,
    tree,
    ledger,
    [{ nameNormalized: normalizeName(input.name), mobileNormalized: normalizeMobile(input.mobile), unitId: input.orgUnitId }],
    input.excludePersonId ? [input.excludePersonId] : [],
  );
  return c ?? [];
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export async function listMembers(ctx: LedgerCtx, ledger: LedgerType, rawQuery: unknown) {
  return searchMembers(ctx, ledger, rawQuery, false);
}

/** All matching members (no pagination) — used for Excel export. */
export async function listAllMembers(ctx: LedgerCtx, ledger: LedgerType, rawQuery: unknown) {
  return (await searchMembers(ctx, ledger, { ...(rawQuery as object), page: 1, pageSize: 1 }, true)).items;
}

async function searchMembers(ctx: LedgerCtx, ledger: LedgerType, rawQuery: unknown, all: boolean) {
  assertLedgerAllowed(ctx, ledger);
  const q = parse(listQuerySchema, rawQuery);
  const tree = await loadUnitTree(db, ctx, ledger);

  let unitIds: string[];
  if (q.unitId) {
    if (!tree.byId.has(q.unitId)) throw new AppError("NOT_FOUND", "সাংগঠনিক ইউনিট পাওয়া যায়নি");
    unitIds = q.direct === "1" ? [q.unitId] : tree.subtree(q.unitId);
  } else if (q.level) {
    unitIds = tree.ordered.filter((u) => u.level === q.level).map((u) => u.id);
  } else {
    unitIds = tree.ordered.map((u) => u.id);
  }
  if (!unitIds.length) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };

  const order = tree.ordered.map((u) => u.id);
  const search = q.q ? normalizeName(q.q).replace(/[\\%_]/g, (c) => `\\${c}`) : "";
  const mobileSearch = q.q ? (normalizeMobile(q.q) ?? "") : "";
  const statusFilter = q.status === "ALL" ? Prisma.empty : Prisma.sql`AND m."status" = ${q.status}::"MemberStatus"`;
  const searchFilter = search
    ? Prisma.sql`AND (p."nameNormalized" LIKE ${"%" + search + "%"} OR lower(p."code") LIKE ${"%" + search + "%"}
        ${mobileSearch.length >= 3 ? Prisma.sql`OR p."mobileNormalized" LIKE ${"%" + mobileSearch + "%"}` : Prisma.empty})`
    : Prisma.empty;
  const orderBy =
    q.sort === "name"
      ? Prisma.sql`p."nameNormalized", p.seq`
      : q.sort === "code"
        ? Prisma.sql`p.seq`
        : q.sort === "joiningDate"
          ? Prisma.sql`m."joiningDate", p."nameNormalized"`
          : Prisma.sql`u.pos, m."sortOrder", p."nameNormalized", p.seq`;

  // Unit filter + tree order come in as one array joined via unnest(), so the
  // uuid[] cast runs once (a per-row cast made PostgreSQL's generic plan — used
  // after 5 executions — ~6x slower).
  const wanted = new Set(unitIds);
  const ordered = order.filter((id) => wanted.has(id));
  const rows = await db.$queryRaw<{ id: string; total: bigint }[]>`
    WITH u(id, pos) AS (SELECT * FROM unnest(${ordered}::uuid[]) WITH ORDINALITY)
    SELECT m.id, count(*) OVER () AS total
    FROM "members" m
    JOIN "persons" p ON p.id = m."personId"
    JOIN LATERAL (
      SELECT a."orgUnitId" FROM "member_assignments" a
      WHERE a."memberId" = m.id ORDER BY a."effectiveFrom" DESC LIMIT 1
    ) cur ON true
    JOIN u ON u.id = cur."orgUnitId"
    WHERE m."accountId" = ${ctx.accountId}::uuid
      AND m."ledgerType" = ${ledger}::"LedgerType"

      ${statusFilter}
      ${searchFilter}
    ORDER BY ${orderBy}
    ${all ? Prisma.sql`LIMIT 100000` : Prisma.sql`LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`}`;

  const total = rows[0] ? Number(rows[0].total) : 0;
  const ids = rows.map((r) => r.id);
  const members = await db.member.findMany({ where: { id: { in: ids } }, include: memberInclude });
  const byId = new Map(members.map((m) => [m.id, m]));
  return {
    items: ids.map((id) => toDTO(byId.get(id)!, tree)),
    total,
    page: q.page,
    pageSize: q.pageSize,
  };
}

/** Active member counts per unit (direct) for one ledger — for the level-wise view. */
export async function unitCounts(ctx: LedgerCtx, ledger: LedgerType) {
  assertLedgerAllowed(ctx, ledger);
  const tree = await loadUnitTree(db, ctx, ledger);
  const rows = await db.memberAssignment.groupBy({
    by: ["orgUnitId"],
    where: {
      effectiveTo: null,
      orgUnitId: { in: tree.ordered.map((u) => u.id) },
      member: { accountId: ctx.accountId, ledgerType: ledger, status: "ACTIVE" },
    },
    _count: true,
  });
  const counts = new Map(rows.map((r) => [r.orgUnitId, r._count]));
  return tree.ordered
    .filter((u) => !u.archived)
    .map((u) => ({ id: u.id, parentId: u.parentId, level: u.level, name: u.name, ledgerType: u.ledgerType, path: u.path, depth: u.depth, count: counts.get(u.id) ?? 0 }));
}

export async function getMember(ctx: LedgerCtx, memberId: string) {
  const tree = await loadUnitTree(db, ctx);
  const m = await getMemberInScope(db, ctx, tree, memberId);
  return toDTO(m, tree);
}

/** The person's complete timeline across ledgers and units. */
export async function getMemberHistory(ctx: LedgerCtx, memberId: string) {
  const tree = await loadUnitTree(db, ctx);
  const m = await getMemberInScope(db, ctx, tree, memberId);
  const memberships = await db.member.findMany({
    where: { personId: m.personId, accountId: ctx.accountId },
    orderBy: { joiningDate: "asc" },
    include: { assignments: { orderBy: { effectiveFrom: "asc" } }, _count: { select: { attendance: true } } },
  });
  return {
    person: {
      id: m.person.id,
      code: m.person.code,
      name: m.person.name,
      mobile: m.person.mobile,
      department: m.person.department,
      series: m.person.series,
    },
    current: toDTO(m, tree),
    memberships: memberships.map((ms) => ({
      id: ms.id,
      ledgerType: ms.ledgerType,
      joiningDate: toISODate(ms.joiningDate),
      leftDate: ms.leftDate ? toISODate(ms.leftDate) : null,
      status: ms.status,
      statusReason: ms.statusReason,
      attendanceCount: ms._count.attendance,
      assignments: ms.assignments.map((a) => ({
        id: a.id,
        unitId: a.orgUnitId,
        unitPath: tree.byId.get(a.orgUnitId)?.path ?? "(আপনার সীমার বাইরে)",
        from: toISODate(a.effectiveFrom),
        to: a.effectiveTo ? toISODate(a.effectiveTo) : null,
      })),
    })),
  };
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export type CleanCreate = {
  orgUnitId: string;
  name: string;
  mobile: string | null;
  department: string | null;
  series: string | null;
  joiningDate: string;
};

export async function insertMembers(tx: Tx, ctx: LedgerCtx, ledger: LedgerType, rows: CleanCreate[]) {
  const codes = await allocateCodes(tx, ctx.accountId, rows.length);
  const firstPos = await nextSortOrder(tx, ctx.accountId, ledger);
  const created: { id: string; code: string; name: string }[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    const person = await tx.person.create({
      data: {
        accountId: ctx.accountId,
        seq: codes[i]!.seq,
        code: codes[i]!.code,
        name: r.name,
        nameNormalized: normalizeName(r.name),
        mobile: r.mobile,
        mobileNormalized: normalizeMobile(r.mobile),
        department: r.department,
        series: r.series,
      },
    });
    const member = await tx.member.create({
      data: {
        accountId: ctx.accountId,
        personId: person.id,
        ledgerType: ledger,
        joiningDate: toDate(r.joiningDate),
        sortOrder: firstPos + i,
        assignments: { create: { orgUnitId: r.orgUnitId, effectiveFrom: toDate(r.joiningDate) } },
      },
    });
    created.push({ id: member.id, code: person.code, name: person.name });
  }
  return created;
}

function duplicateError(candidates: DuplicateCandidate[]) {
  return new AppError("DUPLICATE", "একই নাম/ইউনিট অথবা মোবাইল নম্বরে জনশক্তি আগে থেকেই আছে। নিশ্চিত হলে তবুও যুক্ত করতে পারেন।", {
    candidates,
  });
}

export async function createMember(ctx: LedgerCtx, ledger: LedgerType, input: unknown) {
  assertLedgerAllowed(ctx, ledger);
  const data = parse(createMemberSchema, input);
  assertNotFuture(data.joiningDate, "শপথের তারিখ");
  return db.$transaction(async (tx) => {
    const tree = await loadUnitTree(tx, ctx, ledger);
    requireActiveUnit(tree, data.orgUnitId, ledger);
    await assertNoHistoryImpact(tx, { accountId: ctx.accountId, ledgerType: ledger, unitIds: [data.orgUnitId], from: data.joiningDate, to: null });
    if (!data.allowDuplicate) {
      const [dups] = await findDuplicates(tx, ctx.accountId, tree, ledger, [
        { nameNormalized: normalizeName(data.name), mobileNormalized: normalizeMobile(data.mobile), unitId: data.orgUnitId },
      ]);
      if (dups!.length) throw duplicateError(dups!);
    }
    const [created] = await insertMembers(tx, ctx, ledger, [data]);
    await audit(tx, ctx, "member.create", "member", created!.id, {
      after: { ...data, ledger, code: created!.code, allowDuplicate: data.allowDuplicate || undefined },
    });
    return getMemberTx(tx, ctx, tree, created!.id);
  });
}

export async function getMemberTx(tx: Tx, ctx: LedgerCtx, tree: UnitTree, id: string) {
  return toDTO(await getMemberInScope(tx, ctx, tree, id), tree);
}

export type RowError = { row: number; field: string; message: string };

/**
 * Validates rows for a bulk insert. Returns per-row/field errors and per-row
 * duplicate candidates (against the database and within the batch).
 */
export async function validateNewRows(
  tx: Tx,
  ctx: LedgerCtx,
  ledger: LedgerType,
  tree: UnitTree,
  rows: { row: number; input: unknown }[],
) {
  const errors: RowError[] = [];
  const valid: { row: number; data: CleanCreate }[] = [];
  for (const { row, input } of rows) {
    const r = createMemberSchema.safeParse(input);
    if (!r.success) {
      for (const issue of r.error.issues) errors.push({ row, field: String(issue.path[0] ?? "_"), message: issue.message });
      continue;
    }
    const u = tree.byId.get(r.data.orgUnitId);
    if (!u) {
      errors.push({ row, field: "orgUnitId", message: "সাংগঠনিক ইউনিট পাওয়া যায়নি" });
      continue;
    }
    if (u.archived) {
      errors.push({ row, field: "orgUnitId", message: "আর্কাইভ করা ইউনিট" });
      continue;
    }
    if (u.ledgerType && u.ledgerType !== ledger) {
      errors.push({ row, field: "orgUnitId", message: `ইউনিটটি ${LEDGER_LABEL[u.ledgerType]} খাতার` });
      continue;
    }
    try {
      assertNotFuture(r.data.joiningDate, "শপথের তারিখ");
      await assertNoHistoryImpact(tx, { accountId: ctx.accountId, ledgerType: ledger, unitIds: [u.id], from: r.data.joiningDate, to: null });
    } catch (e) {
      errors.push({ row, field: "joiningDate", message: (e as Error).message });
      continue;
    }
    valid.push({ row, data: r.data });
  }
  const probes = valid.map((v) => ({
    nameNormalized: normalizeName(v.data.name),
    mobileNormalized: normalizeMobile(v.data.mobile),
    unitId: v.data.orgUnitId,
  }));
  const dbDups = await findDuplicates(tx, ctx.accountId, tree, ledger, probes);
  const duplicates = new Map<number, { existing: DuplicateCandidate[]; inBatch: number[] }>();
  valid.forEach((v, i) => {
    const p = probes[i]!;
    const inBatch = valid
      .filter((o, j) => j !== i && ((p.mobileNormalized && probes[j]!.mobileNormalized === p.mobileNormalized) || (probes[j]!.nameNormalized === p.nameNormalized && probes[j]!.unitId === p.unitId)))
      .map((o) => o.row);
    if (dbDups[i]!.length || inBatch.length) duplicates.set(v.row, { existing: dbDups[i]!, inBatch });
  });
  return { errors, valid, duplicates };
}

export async function bulkCreateMembers(ctx: LedgerCtx, ledger: LedgerType, input: unknown) {
  assertLedgerAllowed(ctx, ledger);
  const { rows, allowDuplicateRows } = parse(bulkCreateSchema, input);
  return db.$transaction(
    async (tx) => {
      const tree = await loadUnitTree(tx, ctx, ledger);
      const { errors, valid, duplicates } = await validateNewRows(tx, ctx, ledger, tree, rows.map((input, i) => ({ row: i + 1, input })));
      if (errors.length) throw new AppError("VALIDATION", `${errors.length}টি ভুল পাওয়া গেছে`, { rowErrors: errors });
      const blocked = [...duplicates.keys()].filter((r) => !allowDuplicateRows.includes(r));
      if (blocked.length) {
        throw new AppError("DUPLICATE", "কিছু সারিতে সম্ভাব্য ডুপ্লিকেট পাওয়া গেছে", {
          rowDuplicates: blocked.map((row) => ({ row, ...duplicates.get(row)! })),
        });
      }
      const created = await insertMembers(tx, ctx, ledger, valid.map((v) => v.data));
      await audit(tx, ctx, "member.bulk_create", "member", null, {
        after: { ledger, count: created.length, codes: created.map((c) => c.code), allowDuplicateRows },
      });
      return { created: created.length, items: created };
    },
    { timeout: 60_000 },
  );
}

// ---------------------------------------------------------------------------
// Update person details / joining date
// ---------------------------------------------------------------------------

export async function updateMember(ctx: LedgerCtx, memberId: string, input: unknown) {
  const data = parse(updateMemberSchema, input);
  return db.$transaction(async (tx) => {
    const tree = await loadUnitTree(tx, ctx);
    const m = await getMemberInScope(tx, ctx, tree, memberId, true);
    const before = toDTO(m, tree);
    const nameNormalized = normalizeName(data.name);
    const mobileNormalized = normalizeMobile(data.mobile);

    if (!data.allowDuplicate && (nameNormalized !== m.person.nameNormalized || mobileNormalized !== m.person.mobileNormalized)) {
      const [dups] = await findDuplicates(tx, ctx.accountId, tree, m.ledgerType, [{ nameNormalized, mobileNormalized, unitId: before.unitId }], [m.personId]);
      if (dups!.length) throw duplicateError(dups!);
    }

    if (data.joiningDate && data.joiningDate !== before.joiningDate) {
      await changeJoiningDate(tx, ctx, m, data.joiningDate);
    }

    await tx.person.update({
      where: { id: m.personId },
      data: { name: data.name, nameNormalized, mobile: data.mobile, mobileNormalized, department: data.department, series: data.series },
    });
    const after = await getMemberTx(tx, ctx, tree, m.id);
    await audit(tx, ctx, "member.update", "member", m.id, { before, after });
    return after;
  });
}

type JoiningDateTarget = Pick<MemberRow, "id" | "personId" | "status" | "joiningDate" | "promotedFromId" | "ledgerType"> & {
  /** All assignments, newest first. */
  assignments: Pick<MemberRow["assignments"][number], "id" | "orgUnitId" | "effectiveTo">[];
};

/** Updates a membership's oath date after the checks below (used by the edit form and by Excel import). */
export async function changeJoiningDate(tx: Tx, ctx: LedgerCtx, m: JoiningDateTarget, next: string) {
  await checkJoiningDateChange(tx, ctx, m, next);
  const prev = toISODate(m.joiningDate);
  const first = m.assignments[m.assignments.length - 1]!;
  // Update the membership and its first assignment together (deferred-free order).
  if (next < prev) {
    await tx.member.update({ where: { id: m.id }, data: { joiningDate: toDate(next) } });
    await tx.memberAssignment.update({ where: { id: first.id }, data: { effectiveFrom: toDate(next) } });
  } else {
    await tx.memberAssignment.update({ where: { id: first.id }, data: { effectiveFrom: toDate(next) } });
    await tx.member.update({ where: { id: m.id }, data: { joiningDate: toDate(next) } });
  }
}

/**
 * Throws if the oath date cannot move to `next` without changing recorded history.
 * Read-only, so the Excel import preview can show the reason per row.
 */
export async function checkJoiningDateChange(tx: Tx, ctx: LedgerCtx, m: JoiningDateTarget, next: string) {
  if (m.status !== "ACTIVE") throw new AppError("CONFLICT", "নিষ্ক্রিয় রেকর্ডের শপথের তারিখ পরিবর্তন করা যায় না");
  assertNotFuture(next, "শপথের তারিখ");
  const prev = toISODate(m.joiningDate);
  const first = m.assignments[m.assignments.length - 1]!;
  if (first.effectiveTo && next > toISODate(first.effectiveTo)) {
    throw new AppError("CONFLICT", "শপথের তারিখ প্রথম ইউনিট পরিবর্তনের তারিখের পরে হতে পারে না");
  }
  if (m.promotedFromId) {
    throw new AppError("CONFLICT", "স্তর পরিবর্তনের মাধ্যমে তৈরি রেকর্ডের শপথের তারিখ পরিবর্তন করা যায় না");
  }
  const prevMembership = await tx.member.findFirst({
    where: { personId: m.personId, id: { not: m.id }, leftDate: { gte: toDate(next) } },
  });
  if (prevMembership) throw new AppError("CONFLICT", "এই তারিখে ব্যক্তির আগের একটি রেকর্ড চালু ছিল");
  const unitIds = [...new Set(m.assignments.map((a) => a.orgUnitId))];
  const [from, to] = next < prev ? [next, addDaysISO(prev, -1)] : [prev, addDaysISO(next, -1)];
  await assertNoHistoryImpact(tx, {
    accountId: ctx.accountId,
    ledgerType: m.ledgerType,
    unitIds,
    from,
    to,
    memberId: next > prev ? m.id : undefined,
  });
}

// ---------------------------------------------------------------------------
// Transfer (organisation change with effective date)
// ---------------------------------------------------------------------------

export async function transferOne(tx: Tx, ctx: LedgerCtx, tree: UnitTree, memberId: string, orgUnitId: string, effectiveDate: string) {
  const m = await getMemberInScope(tx, ctx, tree, memberId, true);
  if (m.status !== "ACTIVE") throw new AppError("CONFLICT", `${m.person.name}: নিষ্ক্রিয় জনশক্তির ইউনিট পরিবর্তন করা যায় না`);
  requireActiveUnit(tree, orgUnitId, m.ledgerType);
  const cur = m.assignments[0]!;
  if (cur.orgUnitId === orgUnitId) return { changed: false, from: cur.orgUnitId };
  const curFrom = toISODate(cur.effectiveFrom);
  if (effectiveDate < curFrom) {
    throw new AppError("VALIDATION", `${m.person.name}: কার্যকর তারিখ বর্তমান ইউনিটে যুক্ত হওয়ার তারিখের (${curFrom}) আগে হতে পারে না`);
  }
  await assertNoHistoryImpact(tx, {
    accountId: ctx.accountId,
    ledgerType: m.ledgerType,
    unitIds: [cur.orgUnitId, orgUnitId],
    from: effectiveDate,
    to: null,
    memberId: m.id,
  });
  if (effectiveDate === curFrom) {
    // Same-day correction: no history existed in the old unit for this period.
    await tx.memberAssignment.update({ where: { id: cur.id }, data: { orgUnitId } });
  } else {
    await tx.memberAssignment.update({ where: { id: cur.id }, data: { effectiveTo: toDate(addDaysISO(effectiveDate, -1)) } });
    await tx.memberAssignment.create({ data: { memberId: m.id, orgUnitId, effectiveFrom: toDate(effectiveDate) } });
  }
  return { changed: true, from: cur.orgUnitId };
}

export async function transferMember(ctx: LedgerCtx, memberId: string, input: unknown) {
  const { orgUnitId, effectiveDate } = parse(transferSchema, input);
  assertNotFuture(effectiveDate, "কার্যকর তারিখ");
  return db.$transaction(async (tx) => {
    const tree = await loadUnitTree(tx, ctx);
    const r = await transferOne(tx, ctx, tree, memberId, orgUnitId, effectiveDate);
    if (r.changed) {
      await audit(tx, ctx, "member.transfer", "member", memberId, {
        before: { unitId: r.from, unitPath: tree.byId.get(r.from)?.path },
        after: { unitId: orgUnitId, unitPath: tree.byId.get(orgUnitId)?.path, effectiveDate },
      });
    }
    return getMemberTx(tx, ctx, tree, memberId);
  });
}

export async function bulkTransfer(ctx: LedgerCtx, input: unknown) {
  const { memberIds, orgUnitId, effectiveDate } = parse(bulkTransferSchema, input);
  assertNotFuture(effectiveDate, "কার্যকর তারিখ");
  return db.$transaction(
    async (tx) => {
      const tree = await loadUnitTree(tx, ctx);
      let changed = 0;
      for (const id of [...new Set(memberIds)]) {
        const r = await transferOne(tx, ctx, tree, id, orgUnitId, effectiveDate);
        if (r.changed) changed++;
      }
      await audit(tx, ctx, "member.bulk_transfer", "member", null, {
        after: { memberIds, unitId: orgUnitId, unitPath: tree.byId.get(orgUnitId)?.path, effectiveDate, changed },
      });
      return { changed };
    },
    { timeout: 60_000 },
  );
}

// ---------------------------------------------------------------------------
// Bulk edit of person details
// ---------------------------------------------------------------------------

export async function bulkUpdate(ctx: LedgerCtx, input: unknown) {
  const { memberIds, set } = parse(bulkUpdateSchema, input);
  return db.$transaction(async (tx) => {
    const tree = await loadUnitTree(tx, ctx);
    const personIds: string[] = [];
    for (const id of [...new Set(memberIds)]) personIds.push((await getMemberInScope(tx, ctx, tree, id)).personId);
    const data: Prisma.PersonUpdateManyMutationInput = {};
    if (set.department !== undefined) data.department = set.department;
    if (set.series !== undefined) data.series = set.series;
    const r = await tx.person.updateMany({ where: { id: { in: personIds }, accountId: ctx.accountId }, data });
    await audit(tx, ctx, "member.bulk_update", "member", null, { after: { memberIds, set } });
    return { updated: r.count };
  });
}

// ---------------------------------------------------------------------------
// Deactivate / reactivate / change ledger (promotion)
// ---------------------------------------------------------------------------

/** Closes an active membership so that its last day is `effectiveDate - 1`. */
async function closeMembership(tx: Tx, ctx: LedgerCtx, m: MemberRow, effectiveDate: string, status: MemberStatus, reason: string | null) {
  if (m.status !== "ACTIVE") throw new AppError("CONFLICT", `${m.person.name}: ইতোমধ্যে নিষ্ক্রিয়`);
  const joining = toISODate(m.joiningDate);
  const cur = m.assignments[0]!;
  if (effectiveDate <= toISODate(cur.effectiveFrom) || effectiveDate <= joining) {
    throw new AppError("VALIDATION", `${m.person.name}: কার্যকর তারিখ শপথ/সর্বশেষ ইউনিট পরিবর্তনের তারিখের পরে হতে হবে`);
  }
  await assertNoHistoryImpact(tx, {
    accountId: ctx.accountId,
    ledgerType: m.ledgerType,
    unitIds: [cur.orgUnitId],
    from: effectiveDate,
    to: null,
    memberId: m.id,
  });
  const last = toDate(addDaysISO(effectiveDate, -1));
  await tx.memberAssignment.update({ where: { id: cur.id }, data: { effectiveTo: last } });
  await tx.member.update({ where: { id: m.id }, data: { status, leftDate: last, statusReason: reason } });
}

async function deactivateOne(tx: Tx, ctx: LedgerCtx, tree: UnitTree, memberId: string, effectiveDate: string, reason: string | null) {
  const m = await getMemberInScope(tx, ctx, tree, memberId, true);
  await closeMembership(tx, ctx, m, effectiveDate, "INACTIVE", reason);
}

export async function deactivateMember(ctx: LedgerCtx, memberId: string, input: unknown) {
  const { effectiveDate, reason } = parse(deactivateSchema, input);
  assertNotFuture(effectiveDate, "কার্যকর তারিখ");
  return db.$transaction(async (tx) => {
    const tree = await loadUnitTree(tx, ctx);
    await deactivateOne(tx, ctx, tree, memberId, effectiveDate, reason);
    await audit(tx, ctx, "member.deactivate", "member", memberId, { after: { effectiveDate, reason } });
    return getMemberTx(tx, ctx, tree, memberId);
  });
}

export async function bulkDeactivate(ctx: LedgerCtx, input: unknown) {
  const { memberIds, effectiveDate, reason } = parse(bulkDeactivateSchema, input);
  assertNotFuture(effectiveDate, "কার্যকর তারিখ");
  return db.$transaction(
    async (tx) => {
      const tree = await loadUnitTree(tx, ctx);
      const ids = [...new Set(memberIds)];
      for (const id of ids) await deactivateOne(tx, ctx, tree, id, effectiveDate, reason);
      await audit(tx, ctx, "member.bulk_deactivate", "member", null, { after: { memberIds: ids, effectiveDate, reason } });
      return { deactivated: ids.length };
    },
    { timeout: 60_000 },
  );
}

/** Starts a new membership in the same ledger for an inactive person. History is kept. */
export async function reactivateMember(ctx: LedgerCtx, memberId: string, input: unknown) {
  const { orgUnitId, joiningDate } = parse(reactivateSchema, input);
  assertNotFuture(joiningDate, "শপথের তারিখ");
  return db.$transaction(async (tx) => {
    const tree = await loadUnitTree(tx, ctx);
    const m = await getMemberInScope(tx, ctx, tree, memberId, true);
    if (m.status !== "INACTIVE") throw new AppError("CONFLICT", "শুধু নিষ্ক্রিয় জনশক্তিকে পুনরায় সক্রিয় করা যায়");
    const active = await tx.member.findFirst({ where: { personId: m.personId, status: "ACTIVE" } });
    if (active) throw new AppError("CONFLICT", `এই ব্যক্তি বর্তমানে ${LEDGER_LABEL[active.ledgerType]} হিসেবে সক্রিয় আছেন`);
    const latestEnd = await tx.member.findFirst({ where: { personId: m.personId }, orderBy: { leftDate: "desc" } });
    if (latestEnd?.leftDate && joiningDate <= toISODate(latestEnd.leftDate)) {
      throw new AppError("VALIDATION", "পুনরায় যোগদানের তারিখ সর্বশেষ নিষ্ক্রিয় হওয়ার তারিখের পরে হতে হবে");
    }
    requireActiveUnit(tree, orgUnitId, m.ledgerType);
    await assertNoHistoryImpact(tx, { accountId: ctx.accountId, ledgerType: m.ledgerType, unitIds: [orgUnitId], from: joiningDate, to: null });
    const next = await tx.member.create({
      data: {
        accountId: ctx.accountId,
        personId: m.personId,
        ledgerType: m.ledgerType,
        joiningDate: toDate(joiningDate),
        sortOrder: m.sortOrder, // back at the previous position in the list
        assignments: { create: { orgUnitId, effectiveFrom: toDate(joiningDate) } },
      },
    });
    await audit(tx, ctx, "member.reactivate", "member", next.id, { after: { previousMemberId: m.id, orgUnitId, joiningDate } });
    return getMemberTx(tx, ctx, tree, next.id);
  });
}

const LEDGER_RANK: Partial<Record<LedgerType, number>> = { KORMI: 1, SATHI: 2, SODOSSO: 3 };

/**
 * Moves a person to another ledger (promotion when upward). The old membership is
 * closed as PROMOTED on `effectiveDate - 1`; a new membership starts on
 * `effectiveDate`. Same person, same code; old attendance stays with the old record.
 */
export async function changeLedger(ctx: LedgerCtx, memberId: string, input: unknown) {
  const { toLedger, effectiveDate, orgUnitId, reason } = parse(changeLedgerSchema, input);
  assertNotFuture(effectiveDate, "কার্যকর তারিখ");
  assertLedgerAllowed(ctx, toLedger);
  return db.$transaction(async (tx) => {
    const tree = await loadUnitTree(tx, ctx);
    const m = await getMemberInScope(tx, ctx, tree, memberId, true);
    if (m.ledgerType === toLedger) throw new AppError("VALIDATION", "একই স্তরে পরিবর্তন করা যায় না");
    if (!LEDGER_RANK[m.ledgerType] || !LEDGER_RANK[toLedger]) {
      throw new AppError("VALIDATION", "শুধু কর্মী, সাথী ও সদস্য লেজারের মধ্যে স্তর পরিবর্তন করা যায়");
    }
    const targetUnit = orgUnitId ?? m.assignments[0]!.orgUnitId;
    requireActiveUnit(tree, targetUnit, toLedger);
    await closeMembership(tx, ctx, m, effectiveDate, "PROMOTED", reason);
    await assertNoHistoryImpact(tx, { accountId: ctx.accountId, ledgerType: toLedger, unitIds: [targetUnit], from: effectiveDate, to: null });
    const next = await tx.member.create({
      data: {
        accountId: ctx.accountId,
        personId: m.personId,
        ledgerType: toLedger,
        joiningDate: toDate(effectiveDate),
        sortOrder: await nextSortOrder(tx, ctx.accountId, toLedger),
        promotedFromId: m.id,
        assignments: { create: { orgUnitId: targetUnit, effectiveFrom: toDate(effectiveDate) } },
      },
    });
    await audit(tx, ctx, LEDGER_RANK[toLedger]! > LEDGER_RANK[m.ledgerType]! ? "member.promote" : "member.change_ledger", "member", next.id, {
      before: { memberId: m.id, ledger: m.ledgerType },
      after: { memberId: next.id, ledger: toLedger, effectiveDate, unitId: targetUnit, reason },
    });
    return getMemberTx(tx, ctx, tree, next.id);
  });
}

// ---------------------------------------------------------------------------
// Manual order (drag to reorder)
// ---------------------------------------------------------------------------

export type OrderItem = { id: string; code: string; name: string; unitId: string };

/** Active people of a ledger in the caller's scope, in display order (unit, then manual order). */
export async function getMemberOrder(ctx: LedgerCtx, ledger: LedgerType) {
  assertLedgerAllowed(ctx, ledger);
  const tree = await loadUnitTree(db, ctx, ledger);
  const rows = await db.member.findMany({
    where: { accountId: ctx.accountId, ledgerType: ledger, status: "ACTIVE" },
    select: { id: true, sortOrder: true, person: { select: { code: true, name: true, nameNormalized: true } }, assignments: { orderBy: { effectiveFrom: "desc" }, take: 1, select: { orgUnitId: true } } },
  });
  const pos = new Map(tree.ordered.map((u, i) => [u.id, i]));
  const items = rows
    .filter((m) => m.assignments[0] && pos.has(m.assignments[0].orgUnitId))
    .map((m) => ({ id: m.id, code: m.person.code, name: m.person.name, nameKey: m.person.nameNormalized, sortOrder: m.sortOrder, unitId: m.assignments[0]!.orgUnitId }))
    .sort((a, b) => pos.get(a.unitId)! - pos.get(b.unitId)! || byManualOrder(a, b));
  const used = new Set(items.map((i) => i.unitId));
  return {
    units: tree.ordered.filter((u) => used.has(u.id)).map((u) => ({ id: u.id, path: u.path })),
    items: items.map<OrderItem>(({ id, code, name, unitId }) => ({ id, code, name, unitId })),
  };
}

/**
 * Saves a new order for some of the ledger's people (the active ones the caller may
 * see). Their positions are swapped among the slots they already occupy in the whole
 * ledger, so everyone else keeps their place; then the full ledger gets explicit
 * positions 1..n. Only the display order changes: no attendance, history or dates.
 */
export async function reorderMembers(ctx: LedgerCtx, ledger: LedgerType, input: unknown) {
  assertLedgerAllowed(ctx, ledger);
  const { ids } = parse(reorderSchema, input);
  if (new Set(ids).size !== ids.length) throw new AppError("VALIDATION", "তালিকায় একই জন একাধিকবার আছে");
  return db.$transaction(async (tx) => {
    // One reorder per ledger at a time.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`member-order:${ctx.accountId}:${ledger}`}))`;
    const tree = await loadUnitTree(tx, ctx, ledger);
    const all = await tx.member.findMany({
      where: { accountId: ctx.accountId, ledgerType: ledger },
      select: { id: true, status: true, sortOrder: true, person: { select: { code: true, nameNormalized: true } }, assignments: { orderBy: { effectiveFrom: "desc" }, take: 1, select: { orgUnitId: true } } },
    });
    const allowed = new Set(
      all.filter((m) => m.status === "ACTIVE" && m.assignments[0] && tree.byId.has(m.assignments[0].orgUnitId)).map((m) => m.id),
    );
    if (ids.some((id) => !allowed.has(id))) throw new AppError("NOT_FOUND", "তালিকার কিছু জনশক্তি পাওয়া যায়নি বা আপনার আওতার বাইরে");
    const current = all
      .map((m) => ({ id: m.id, sortOrder: m.sortOrder, nameKey: m.person.nameNormalized, code: m.person.code }))
      .sort(byManualOrder);
    const want = new Set(ids);
    const next = current.map((m) => m.id);
    let k = 0;
    for (let i = 0; i < next.length; i++) if (want.has(next[i]!)) next[i] = ids[k++]!;
    const old = new Map(current.map((m) => [m.id, m.sortOrder]));
    const changed = next.map((id, i) => ({ id, pos: i + 1 })).filter((c) => old.get(c.id) !== c.pos);
    if (changed.length) {
      await tx.$executeRaw`
        UPDATE "members" m SET "sortOrder" = v.pos
        FROM unnest(${changed.map((c) => c.id)}::uuid[], ${changed.map((c) => c.pos)}::int[]) AS v(id, pos)
        WHERE m.id = v.id AND m."accountId" = ${ctx.accountId}::uuid`;
    }
    await audit(tx, ctx, "member.reorder", "ledger", ledger, { after: { ledger, arranged: ids.length, positionsWritten: changed.length } });
    return { arranged: ids.length, positionsWritten: changed.length };
  });
}
