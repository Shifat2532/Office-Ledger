import type { LedgerType, NoteKind, Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "../db";
import { AppError } from "../errors";
import { audit } from "../audit";
import { parse } from "../validate";
import { assertLedgerAllowed, type LedgerCtx } from "./scope";
import { loadUnitTree } from "./unit-tree";
import { isLockedDate, isTooFarAhead } from "./history-policy";
import { getProgrammeFor } from "./programmes";
import { applyChanges, byManualOrder, getSheet, loadMemberships, parseChanges, unitOn, unitsDTO, type SheetRow } from "./attendance";
import { isValidISODate, toDate } from "@/lib/dates";

/*
 * The "উপস্থিতি নিন" page: pick a programme and a date, mark everyone, save.
 * A session (programme + date, for the whole ledger = the caller's root unit) is
 * created on the first save, so opening the page never leaves empty sessions behind.
 * Picking a programme + date that already has a session opens that session instead.
 */

const pickSchema = z.object({
  programmeId: z.string().uuid("প্রোগ্রাম নির্বাচন করুন").optional(),
  date: z.string().refine(isValidISODate, "সঠিক তারিখ দিন"),
});

export type TakeSheet = {
  sessionId: string | null;
  /** null: no programme picked yet — the list of people only, nothing can be marked. */
  programme: { id: string; name: string } | null;
  date: string;
  /** Why the sheet cannot be changed: a locked date (none at present) or a date beyond the end of next month. */
  readOnly: "LOCKED" | "FUTURE" | null;
  units: ReturnType<typeof unitsDTO>;
  rows: SheetRow[];
  /** কর্মসূচি / পরামর্শসমূহ / সিদ্ধান্তসমূহ of this programme, one item per line. */
  notes: SessionNotes;
};

export const SESSION_NOTE_KINDS = ["KORMOSUCHI", "PORAMORSHO", "SIDDHANTO"] as const satisfies readonly NoteKind[];
export type SessionNotes = Record<NoteKind, string[]>;
const MAX_NOTE_LINES = 50;
const MAX_NOTE_LINE = 1000;
const emptyNotes = (): SessionNotes => ({ KORMOSUCHI: [], PORAMORSHO: [], SIDDHANTO: [] });

/** Text of one box → its non-empty lines (trimmed, NFC), validated. */
const noteLines = z
  .string()
  .max(60_000, "লেখা অনেক বড়")
  .transform((t) =>
    t
      .normalize("NFC")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean),
  )
  .refine((a) => a.length <= MAX_NOTE_LINES, `প্রতিটি অংশে সর্বোচ্চ ${MAX_NOTE_LINES}টি লাইন লেখা যায়`)
  .refine((a) => a.every((l) => l.length <= MAX_NOTE_LINE), `প্রতিটি লাইন সর্বোচ্চ ${MAX_NOTE_LINE} অক্ষরের হতে পারে`);
const notesSchema = z.object({ KORMOSUCHI: noteLines, PORAMORSHO: noteLines, SIDDHANTO: noteLines }).partial().strict();

async function loadSessionNotes(sessionId: string): Promise<SessionNotes> {
  const out = emptyNotes();
  const rows = await db.note.findMany({ where: { sessionId }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }], select: { kind: true, content: true } });
  for (const n of rows) out[n.kind].push(n.content);
  return out;
}

/** Replaces the lines of each given kind (only kinds whose text actually changed); audit-logged. */
async function saveSessionNotes(tx: Prisma.TransactionClient, ctx: LedgerCtx, sessionId: string, notes: Partial<SessionNotes>) {
  let changed = false;
  for (const kind of SESSION_NOTE_KINDS) {
    const next = notes[kind];
    if (!next) continue;
    const cur = await tx.note.findMany({ where: { sessionId, kind }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }], select: { content: true } });
    const before = cur.map((n) => n.content);
    if (before.length === next.length && before.every((c, i) => c === next[i])) continue;
    await tx.note.deleteMany({ where: { sessionId, kind } });
    if (next.length) await tx.note.createMany({ data: next.map((content, i) => ({ sessionId, kind, content, sortOrder: i })) });
    await audit(tx, ctx, "session.notes", "session", sessionId, { before: { kind, lines: before }, after: { kind, lines: next } });
    changed = true;
  }
  return changed;
}

function readOnlyReason(date: string): TakeSheet["readOnly"] {
  if (isLockedDate(date)) return "LOCKED";
  if (isTooFarAhead(date)) return "FUTURE";
  return null;
}

async function findSession(ctx: LedgerCtx, programmeId: string, date: string) {
  return db.programmeSession.findFirst({
    where: { accountId: ctx.accountId, programmeId, orgUnitId: ctx.scopeOrgUnitId, heldOn: toDate(date) },
    select: { id: true },
  });
}

/** Everyone to mark for a programme on a date: the saved session, or a fresh roster. */
export async function getTakeSheet(ctx: LedgerCtx, ledger: LedgerType, query: unknown): Promise<TakeSheet> {
  assertLedgerAllowed(ctx, ledger);
  const { programmeId, date } = parse(pickSchema, query);
  const p = programmeId ? (await getProgrammeFor(db, ctx, programmeId, "use")).p : null;
  if (p && p.ledgerType !== ledger) throw new AppError("NOT_FOUND", "প্রোগ্রাম পাওয়া যায়নি");
  const existing = p ? await findSession(ctx, p.id, date) : null;
  if (p && existing) {
    const sheet = await getSheet(ctx, existing.id);
    return { sessionId: existing.id, programme: { id: p.id, name: p.name }, date, readOnly: readOnlyReason(date), units: sheet.units, rows: sheet.rows, notes: await loadSessionNotes(existing.id) };
  }
  const tree = await loadUnitTree(db, ctx, ledger);
  const allowed = new Set(tree.ordered.map((u) => u.id));
  const memberships = await loadMemberships(db, ctx, ledger, date, date, [...allowed]);
  const order = new Map(tree.ordered.map((u, i) => [u.id, i]));
  const byId = new Map(memberships.map((m) => [m.id, m]));
  const rows: SheetRow[] = [];
  for (const m of memberships) {
    const unitId = unitOn(m, date, allowed);
    if (unitId) rows.push({ memberId: m.id, code: m.code, name: m.name, unitId, status: null, note: null, version: null });
  }
  rows.sort((a, b) => order.get(a.unitId)! - order.get(b.unitId)! || byManualOrder(byId.get(a.memberId)!, byId.get(b.memberId)!));
  return { sessionId: null, programme: p && { id: p.id, name: p.name }, date, readOnly: readOnlyReason(date), units: unitsDTO(tree), rows, notes: emptyNotes() };
}

const takeSchema = z.object({
  programmeId: z.string().uuid("প্রোগ্রাম নির্বাচন করুন"),
  heldOn: z.string().refine(isValidISODate, "সঠিক তারিখ দিন"),
  changes: z.unknown().optional(),
  notes: z.unknown().optional(),
});

/**
 * Saves the marks of one programme on one date. Creates the session on first save
 * (inside the same transaction, so a failed save leaves nothing behind). The usual
 * rules apply: up to the end of next month, every earlier month is open, concurrent edits
 * of the same person are reported as conflicts instead of being overwritten.
 */
export async function takeAttendance(ctx: LedgerCtx, ledger: LedgerType, input: unknown) {
  assertLedgerAllowed(ctx, ledger);
  const { programmeId, heldOn, changes: rawChanges, notes: rawNotes } = parse(takeSchema, input);
  const notes = rawNotes === undefined ? undefined : parse(notesSchema, rawNotes);
  const hasNotes = !!notes && Object.keys(notes).length > 0;
  // A save may change only the কর্মসূচি / পরামর্শ / সিদ্ধান্ত; then no marks are needed.
  const onlyNotes = hasNotes && (rawChanges === undefined || (Array.isArray(rawChanges) && rawChanges.length === 0));
  const changes = onlyNotes ? [] : parseChanges({ changes: rawChanges });
  if (isTooFarAhead(heldOn)) throw new AppError("CONFLICT", "এই তারিখের উপস্থিতি এখনো নেওয়া যায় না — পরের মাসের শেষ দিন পর্যন্ত আগাম নেওয়া যায়");
  if (isLockedDate(heldOn)) throw new AppError("FORBIDDEN", "পুরোনো মাসের উপস্থিতি পরিবর্তন করা যায় না (ইতিহাস লক)");
  const run = () =>
    db.$transaction(
      async (tx) => {
        const { p } = await getProgrammeFor(tx, ctx, programmeId, "use");
        if (p.ledgerType !== ledger) throw new AppError("NOT_FOUND", "প্রোগ্রাম পাওয়া যায়নি");
        let session = await tx.programmeSession.findFirst({
          where: { accountId: ctx.accountId, programmeId: p.id, orgUnitId: ctx.scopeOrgUnitId, heldOn: toDate(heldOn) },
          select: { id: true },
        });
        let created = false;
        if (!session) {
          if (p.status !== "ACTIVE") throw new AppError("CONFLICT", "নিষ্ক্রিয় বা আর্কাইভ করা প্রোগ্রামের নতুন উপস্থিতি নেওয়া যায় না");
          session = await tx.programmeSession.create({
            data: { accountId: ctx.accountId, programmeId: p.id, programmeName: p.name, ledgerType: ledger, orgUnitId: ctx.scopeOrgUnitId, heldOn: toDate(heldOn), createdById: ctx.userId },
            select: { id: true },
          });
          created = true;
          await audit(tx, ctx, "session.create", "session", session.id, { after: { ledger, programme: p.name, heldOn } });
        }
        const r = changes.length ? await applyChanges(tx, ctx, session.id, changes) : { applied: [], conflicts: [] };
        const notesChanged = hasNotes ? await saveSessionNotes(tx, ctx, session.id, notes!) : false;
        return { sessionId: session.id, created, notesChanged, ...r };
      },
      { timeout: 60_000 },
    );
  try {
    return await run();
  } catch (e) {
    // Two people saving the first marks of the same programme + date at once: the
    // second one meets the new session's unique key; retry once and it is reused.
    if ((e as { code?: string }).code === "P2002") return run();
    throw e;
  }
}

