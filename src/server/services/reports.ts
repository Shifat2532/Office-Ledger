import { toBnDigits } from "@/lib/bn";
import type { AttendanceStatus, LedgerType, NoteKind } from "@prisma/client";
import { z } from "zod";
import { db } from "../db";
import { AppError } from "../errors";
import { parse } from "../validate";
import { assertLedgerAllowed, type LedgerCtx } from "./scope";
import { loadUnitTree } from "./unit-tree";
import { isLockedDate } from "./history-policy";
import { programmeVisibility } from "./programmes";
import { monthRange } from "./sessions";
import { byManualOrder, countStatuses, loadMemberships, unitOn, unitsDTO, type Counts } from "./attendance";
import { toDate, toISODate, todayISO } from "@/lib/dates";

/*
 * Report engine. Everything is computed on read from the live tables
 * (sessions, memberships, assignments, attendance) — reports never write.
 *
 * Cell values:
 *   PRESENT | LATE | LEAVE | ABSENT  recorded status
 *   "U"   unmarked: on the session's roster but no status recorded
 *   "F"   future session (not counted)
 *   null  not applicable: not a member yet / no longer / in another unit on that date
 */
export type Cell = AttendanceStatus | "U" | "F" | null;

export type Period = { year: number; month: number; from: string; to: string };

export type MatrixSession = {
  id: string;
  programmeId: string;
  programmeName: string;
  heldOn: string;
  year: number;
  month: number;
  title: string | null;
  unitName: string;
  future: boolean;
};

/** comments: the মন্তব্য written with this person's marks, by session index (in session order). */
export type MatrixRow = { personId: string; memberIds: string[]; code: string; name: string; unitId: string; cells: Cell[]; totals: Counts; comments: { i: number; note: string }[] };

export type Matrix = {
  accountName: string;
  scopeLevel: LedgerCtx["scopeLevel"];
  ledger: LedgerType;
  periods: Period[];
  locked: boolean;
  unitFilter: { id: string; name: string; path: string } | null;
  programmeFilter: { id: string; name: string } | null;
  units: ReturnType<typeof unitsDTO>;
  sessions: MatrixSession[];
  rows: MatrixRow[];
  sessionTotals: Counts[];
  summary: Counts & { workforce: number; sessions: number; notApplicable: number };
};

const MAX_MONTHS = 12;

export function makePeriod(year: number, month: number): Period {
  return { year, month, ...monthRange(year, month) };
}

export async function buildMatrix(
  ctx: LedgerCtx,
  ledger: LedgerType,
  opts: { periods: Period[]; programmeId?: string; unitId?: string },
): Promise<Matrix> {
  assertLedgerAllowed(ctx, ledger);
  const periods = [...opts.periods].sort((a, b) => a.from.localeCompare(b.from));
  if (!periods.length) throw new AppError("VALIDATION", "অন্তত একটি মাস নির্বাচন করুন");
  if (periods.length > MAX_MONTHS) throw new AppError("VALIDATION", `একসাথে সর্বোচ্চ ${MAX_MONTHS} মাস নির্বাচন করা যায়`);
  const today = todayISO();
  const tree = await loadUnitTree(db, ctx, ledger);
  const scopeIds = tree.ordered.map((u) => u.id);
  const scopeSet = new Set(scopeIds);

  let rowUnits = scopeSet;
  let unitFilter: Matrix["unitFilter"] = null;
  if (opts.unitId) {
    const u = tree.byId.get(opts.unitId);
    if (!u) throw new AppError("NOT_FOUND", "সাংগঠনিক ইউনিট পাওয়া যায়নি");
    rowUnits = new Set(tree.subtree(u.id));
    unitFilter = { id: u.id, name: u.name, path: u.path };
  }
  let programmeFilter: Matrix["programmeFilter"] = null;
  if (opts.programmeId) {
    const p = await db.programme.findFirst({ where: { id: opts.programmeId, accountId: ctx.accountId, ledgerType: ledger } });
    // Only programmes the caller may use (own subtree or ancestors) can be filtered on.
    if (!p || !(await programmeVisibility(db, ctx)).use.has(p.orgUnitId)) throw new AppError("NOT_FOUND", "প্রোগ্রাম পাওয়া যায়নি");
    programmeFilter = { id: p.id, name: p.name };
  }

  const ancestors = (await db.orgUnitClosure.findMany({ where: { descendantId: ctx.scopeOrgUnitId, depth: { gt: 0 } }, select: { ancestorId: true } })).map((a) => a.ancestorId);
  const sessions = await db.programmeSession.findMany({
    where: {
      accountId: ctx.accountId,
      ledgerType: ledger,
      OR: periods.map((p) => ({ heldOn: { gte: toDate(p.from), lte: toDate(p.to) } })),
      orgUnitId: { in: [...scopeIds, ...ancestors] },
      ...(opts.programmeId ? { programmeId: opts.programmeId } : {}),
    },
    include: { programme: { select: { name: true, sortOrder: true } }, orgUnit: { select: { name: true } } },
    orderBy: [{ heldOn: "asc" }, { programme: { sortOrder: "asc" } }, { createdAt: "asc" }],
  });
  const allowedBySession = sessions.map((s) => new Set(tree.byId.has(s.orgUnitId) ? tree.subtree(s.orgUnitId) : scopeIds));

  const first = periods[0]!.from;
  const last = periods[periods.length - 1]!.to;
  const memberships = (await loadMemberships(db, ctx, ledger, first, last, scopeIds)).filter((m) =>
    // active on at least one day inside a selected month
    periods.some((p) => m.joiningDate <= p.to && (!m.leftDate || m.leftDate >= p.from) && m.assignments.some((a) => a.from <= p.to && (!a.to || a.to >= p.from))),
  );
  // Attendance as one compact row per member: "<sessionIndex><statusCode>,…".
  // (Much cheaper than materialising one object per attendance row — a 12-month
  // report has ~400k of them.)
  const sessionIds = sessions.map((s) => s.id);
  const sessionDates = sessions.map((s) => toISODate(s.heldOn));
  const statusByMember = new Map<string, (AttendanceStatus | undefined)[]>();
  if (sessions.length) {
    // The session list is joined via unnest() so the uuid[] cast happens once per
    // execution. (With array_position($1::uuid[], …) PostgreSQL's generic plan —
    // used after 5 executions of a prepared statement — re-casts the text
    // parameter for every row: 4–6 s instead of ~0.15 s on 350k rows.)
    const packed = await db.$queryRaw<{ memberId: string; cells: string }[]>`
      WITH s(id, idx) AS (SELECT * FROM unnest(${sessionIds}::uuid[]) WITH ORDINALITY)
      SELECT a."memberId"::text AS "memberId",
             string_agg((s.idx - 1)::text || substr(a.status::text, 1, 2), ',') AS cells
      FROM "attendance" a JOIN s ON s.id = a."sessionId"
      GROUP BY a."memberId"`;
    const CODE: Record<string, AttendanceStatus> = { PR: "PRESENT", LA: "LATE", LE: "LEAVE", AB: "ABSENT" };
    for (const r of packed) {
      const arr: (AttendanceStatus | undefined)[] = new Array(sessions.length);
      for (const c of r.cells.split(",")) arr[Number(c.slice(0, -2))] = CODE[c.slice(-2)];
      statusByMember.set(r.memberId, arr);
    }
  }
  // মন্তব্য (comments) are few; fetched separately so the status query above stays compact.
  const notesByMember = new Map<string, Map<number, string>>();
  if (sessions.length) {
    const noted = await db.$queryRaw<{ memberId: string; idx: number; note: string }[]>`
      WITH s(id, idx) AS (SELECT * FROM unnest(${sessionIds}::uuid[]) WITH ORDINALITY)
      SELECT a."memberId"::text AS "memberId", (s.idx - 1)::int AS idx, a.note
      FROM "attendance" a JOIN s ON s.id = a."sessionId"
      WHERE a.note IS NOT NULL`;
    for (const n of noted) {
      const mm = notesByMember.get(n.memberId) ?? new Map<number, string>();
      mm.set(n.idx, n.note);
      notesByMember.set(n.memberId, mm);
    }
  }

  type Row = Omit<MatrixRow, "totals"> & { nameKey: string; sortOrder: number; lastSeen: string };
  const rows = new Map<string, Row>();
  for (const m of memberships) {
    // Group under the unit held on the last active day inside the selected months.
    const activePeriods = periods.filter((p) => m.joiningDate <= p.to && (!m.leftDate || m.leftDate >= p.from));
    const lp = activePeriods[activePeriods.length - 1] ?? periods[periods.length - 1]!;
    const lastDay = m.leftDate && m.leftDate < lp.to ? m.leftDate : lp.to;
    const unit =
      unitOn(m, lastDay, scopeSet) ??
      m.assignments.filter((a) => scopeSet.has(a.unitId) && a.from <= lastDay).sort((a, b) => b.from.localeCompare(a.from))[0]?.unitId;
    if (!unit) continue;
    const existing = rows.get(m.personId);
    const row: Row = existing ?? { personId: m.personId, memberIds: [], code: m.code, name: m.name, nameKey: m.nameKey, sortOrder: m.sortOrder, unitId: unit, cells: sessions.map(() => null), comments: [], lastSeen: "" };
    if (lastDay >= row.lastSeen) {
      // Unit and position follow the person's latest membership in the range.
      row.unitId = unit;
      row.sortOrder = m.sortOrder;
      row.lastSeen = lastDay;
    }
    row.memberIds.push(m.id);
    const own = statusByMember.get(m.id);
    const ownNotes = notesByMember.get(m.id);
    for (let i = 0; i < sessionDates.length; i++) {
      const d = sessionDates[i]!;
      if (!unitOn(m, d, allowedBySession[i]!)) continue;
      row.cells[i] = own?.[i] ?? (d > today ? "F" : "U");
      const note = ownNotes?.get(i);
      if (note) row.comments.push({ i, note });
    }
    rows.set(m.personId, row);
  }
  const order = new Map(tree.ordered.map((u, i) => [u.id, i]));
  // Attendance may be taken ahead (up to the end of next month): a later session counts once marked.
  const markedAhead = new Set<number>();
  for (const arr of statusByMember.values()) arr.forEach((st, i) => st && markedAhead.add(i));
  for (const r of rows.values()) r.cells = r.cells.map((c, i) => (c === "F" && markedAhead.has(i) ? "U" : c));
  const list = [...rows.values()]
    .filter((r) => rowUnits.has(r.unitId))
    .sort((a, b) => order.get(a.unitId)! - order.get(b.unitId)! || byManualOrder(a, b));

  const asStatus = (c: Cell): AttendanceStatus | null => (c === "U" ? null : (c as AttendanceStatus));
  const applicable = (c: Cell) => c !== null && c !== "F";
  const sessionTotals = sessions.map((_, i) => countStatuses(list.map((r) => r.cells[i]!).filter(applicable).map(asStatus)));
  const overall = countStatuses(list.flatMap((r) => r.cells.filter(applicable).map(asStatus)));
  const notApplicable = list.reduce((n, r) => n + r.cells.filter((c) => c === null).length, 0);
  const account = await db.account.findUniqueOrThrow({ where: { id: ctx.accountId }, select: { name: true } });

  return {
    accountName: unitFilter ? unitFilter.name : (tree.byId.get(ctx.scopeOrgUnitId)?.name ?? account.name),
    scopeLevel: (tree.byId.get(unitFilter?.id ?? ctx.scopeOrgUnitId)?.level ?? ctx.scopeLevel) as LedgerCtx["scopeLevel"],
    ledger,
    periods,
    locked: periods.every((p) => isLockedDate(p.to)),
    unitFilter,
    programmeFilter,
    units: unitsDTO(tree),
    sessions: sessions.map((s, si) => {
      const d = toISODate(s.heldOn);
      return {
        id: s.id,
        programmeId: s.programmeId,
        programmeName: s.programme.name,
        heldOn: d,
        year: Number(d.slice(0, 4)),
        month: Number(d.slice(5, 7)),
        title: s.title,
        unitName: s.orgUnit.name,
        future: d > today && !markedAhead.has(si),
      };
    }),
    rows: list.map((r) => ({
      personId: r.personId,
      memberIds: r.memberIds,
      code: r.code,
      name: r.name,
      unitId: r.unitId,
      cells: r.cells,
      totals: countStatuses(r.cells.filter(applicable).map(asStatus)),
      comments: r.comments.sort((a, b) => a.i - b.i),
    })),
    sessionTotals,
    summary: { workforce: list.length, sessions: sessions.length, notApplicable, ...overall },
  };
}

// ---------------------------------------------------------------------------
// Query parsing for monthly / multi-month reports
// ---------------------------------------------------------------------------

const common = { programmeId: z.string().uuid().optional(), unitId: z.string().uuid().optional() };
const monthlySchema = z.object({ year: z.coerce.number().int().min(2000).max(2100), month: z.coerce.number().int().min(1).max(12), ...common });
const multiSchema = z.object({
  months: z
    .string({ required_error: "মাস নির্বাচন করুন" })
    .transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean))
    .pipe(z.array(z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "মাসের ফরম্যাট YYYY-MM")).min(1, "অন্তত একটি মাস নির্বাচন করুন").max(MAX_MONTHS, `সর্বোচ্চ ${MAX_MONTHS} মাস`)),
  ...common,
});

export async function getMonthlyMatrix(ctx: LedgerCtx, ledger: LedgerType, query: unknown) {
  const q = parse(monthlySchema, query);
  const m = await buildMatrix(ctx, ledger, { periods: [makePeriod(q.year, q.month)], programmeId: q.programmeId, unitId: q.unitId });
  return { year: q.year, month: q.month, ...m };
}

export function parseReportQuery(kind: "monthly" | "multi", query: unknown) {
  if (kind === "monthly") {
    const q = parse(monthlySchema, query);
    return { periods: [makePeriod(q.year, q.month)], programmeId: q.programmeId, unitId: q.unitId };
  }
  const q = parse(multiSchema, query);
  const uniq = [...new Set(q.months)].sort();
  return { periods: uniq.map((s) => makePeriod(Number(s.slice(0, 4)), Number(s.slice(5, 7)))), programmeId: q.programmeId, unitId: q.unitId };
}

// ---------------------------------------------------------------------------
// Report notes (কর্মসূচি / পরামর্শ / সিদ্ধান্ত) per ledger + caller's scope unit + month
// ---------------------------------------------------------------------------

export const NOTE_KINDS = ["KORMOSUCHI", "PORAMORSHO", "SIDDHANTO"] as const;
/** source: "০৭/১২ সাধারণ সভা" for a programme's own note; absent for an (older) month-wide note. */
export type NotesByKind = Record<NoteKind, { id: string; content: string; sortOrder: number; source?: string }[]>;

/**
 * Notes of each period: month-wide notes written earlier (kept as they were), then the
 * কর্মসূচি / পরামর্শ / সিদ্ধান্ত written with each programme of the report, in the
 * report's programme order.
 */
export async function loadNotes(ctx: LedgerCtx, ledger: LedgerType, periods: { year: number; month: number }[], sessions: MatrixSession[] = []) {
  const reports = await db.monthlyReport.findMany({
    where: { accountId: ctx.accountId, ledgerType: ledger, orgUnitId: ctx.scopeOrgUnitId, OR: periods.map((p) => ({ year: p.year, month: p.month })) },
    include: { notes: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] } },
  });
  const sessionNotes = sessions.length
    ? await db.note.findMany({ where: { sessionId: { in: sessions.map((x) => x.id) } }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] })
    : [];
  return periods.map((p) => {
    const r = reports.find((x) => x.year === p.year && x.month === p.month);
    const by: NotesByKind = { KORMOSUCHI: [], PORAMORSHO: [], SIDDHANTO: [] };
    for (const n of r?.notes ?? []) by[n.kind].push({ id: n.id, content: n.content, sortOrder: n.sortOrder });
    for (const s of sessions) {
      if (s.year !== p.year || s.month !== p.month) continue;
      const source = `${toBnDigits(`${s.heldOn.slice(8)}/${s.heldOn.slice(5, 7)}`)} ${s.programmeName}`;
      for (const n of sessionNotes) if (n.sessionId === s.id) by[n.kind].push({ id: n.id, content: n.content, sortOrder: n.sortOrder, source });
    }
    return { year: p.year, month: p.month, notes: by };
  });
}
