import type { LedgerType } from "@prisma/client";
import { z } from "zod";
import { db } from "../db";
import { AppError } from "../errors";
import { audit } from "../audit";
import { parse } from "../validate";
import { assertLedgerAllowed, type LedgerCtx } from "./scope";
import { loadUnitTree } from "./unit-tree";
import { isLockedDate } from "./history-policy";
import { getProgrammeFor } from "./programmes";
import { applyChanges, byManualOrder, getSheet, loadMemberships, parseChanges, unitOn, unitsDTO, type SheetRow } from "./attendance";
import { isValidISODate, toDate, todayISO } from "@/lib/dates";

/*
 * The "উপস্থিতি নিন" page: pick a programme and a date, mark everyone, save.
 * A session (programme + date, for the whole ledger = the caller's root unit) is
 * created on the first save, so opening the page never leaves empty sessions behind.
 * Picking a programme + date that already has a session opens that session instead.
 */

const pickSchema = z.object({
  programmeId: z.string().uuid("প্রোগ্রাম নির্বাচন করুন"),
  date: z.string().refine(isValidISODate, "সঠিক তারিখ দিন"),
});

export type TakeSheet = {
  sessionId: string | null;
  programme: { id: string; name: string };
  date: string;
  /** Why the sheet cannot be changed: a past (locked) month or a future date. */
  readOnly: "LOCKED" | "FUTURE" | null;
  units: ReturnType<typeof unitsDTO>;
  rows: SheetRow[];
};

function readOnlyReason(date: string): TakeSheet["readOnly"] {
  if (isLockedDate(date)) return "LOCKED";
  if (date > todayISO()) return "FUTURE";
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
  const { p } = await getProgrammeFor(db, ctx, programmeId, "use");
  if (p.ledgerType !== ledger) throw new AppError("NOT_FOUND", "প্রোগ্রাম পাওয়া যায়নি");
  const existing = await findSession(ctx, p.id, date);
  if (existing) {
    const sheet = await getSheet(ctx, existing.id);
    return { sessionId: existing.id, programme: { id: p.id, name: p.name }, date, readOnly: readOnlyReason(date), units: sheet.units, rows: sheet.rows };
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
  return { sessionId: null, programme: { id: p.id, name: p.name }, date, readOnly: readOnlyReason(date), units: unitsDTO(tree), rows };
}

const takeSchema = z.object({
  programmeId: z.string().uuid("প্রোগ্রাম নির্বাচন করুন"),
  heldOn: z.string().refine(isValidISODate, "সঠিক তারিখ দিন"),
  changes: z.unknown(),
});

/**
 * Saves the marks of one programme on one date. Creates the session on first save
 * (inside the same transaction, so a failed save leaves nothing behind). The usual
 * rules apply: no future dates, locked past months are read-only, concurrent edits
 * of the same person are reported as conflicts instead of being overwritten.
 */
export async function takeAttendance(ctx: LedgerCtx, ledger: LedgerType, input: unknown) {
  assertLedgerAllowed(ctx, ledger);
  const { programmeId, heldOn, changes: rawChanges } = parse(takeSchema, input);
  const changes = parseChanges({ changes: rawChanges });
  if (heldOn > todayISO()) throw new AppError("CONFLICT", "আগামী তারিখের উপস্থিতি এখনো নেওয়া যায় না");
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
        const r = await applyChanges(tx, ctx, session.id, changes);
        return { sessionId: session.id, created, ...r };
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

