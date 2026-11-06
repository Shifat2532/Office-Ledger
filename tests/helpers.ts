import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { signup } from "@/server/services/account";
import type { LedgerCtx } from "@/server/services/scope";
import type { SignupInput } from "@/lib/validation";

export const PASSWORD = "secret123";

export const shakhaTree: SignupInput = {
  level: "SHAKHA",
  rootName: "রেডিয়্যান্ট একাডেমি",
  username: "radiant",
  password: PASSWORD,
  confirmPassword: PASSWORD,
  children: [
    {
      name: "উত্তর থানা",
      children: [
        { name: "ওয়ার্ড ১", children: [{ name: "উপশাখা ক" }, { name: "উপশাখা খ" }] },
        { name: "ওয়ার্ড ২" },
      ],
    },
    { name: "দক্ষিণ থানা", children: [{ name: "ওয়ার্ড ৩" }] },
  ],
};

export async function makeAccount(overrides: Partial<SignupInput> = {}) {
  const r = await signup({ ...shakhaTree, ...overrides });
  const ctx: LedgerCtx = {
    userId: r.userId,
    accountId: r.accountId,
    scopeOrgUnitId: r.rootUnitId,
    scopeLevel: overrides.level ?? shakhaTree.level,
  };
  return { ...r, ctx };
}

export async function unitByName(accountId: string, name: string) {
  return db.orgUnit.findFirstOrThrow({ where: { accountId, name } });
}

export function jsonRequest(url: string, body: unknown, opts: { method?: string; origin?: string | null; cookie?: string } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", host: "localhost:3000" };
  if (opts.origin !== null) headers.origin = opts.origin ?? "http://localhost:3000";
  if (opts.cookie) headers.cookie = opts.cookie;
  return new NextRequest(`http://localhost:3000${url}`, {
    method: opts.method ?? "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export const noParams = { params: Promise.resolve({}) };
export const withParams = <P>(p: P) => ({ params: Promise.resolve(p) });

/** Inserts a person + SATHI membership directly in the DB (bypasses services). */
export async function insertMember(accountId: string, orgUnitId: string, name = "পরীক্ষা সদস্য", joiningDate = "2026-01-01") {
  const acc = await db.account.update({ where: { id: accountId }, data: { personSeq: { increment: 1 } } });
  const person = await db.person.create({
    data: {
      accountId,
      seq: acc.personSeq,
      code: `M-${String(acc.personSeq).padStart(5, "0")}`,
      name,
      nameNormalized: name.toLowerCase(),
    },
  });
  return db.member.create({
    data: {
      accountId,
      personId: person.id,
      ledgerType: "SATHI",
      joiningDate: new Date(joiningDate),
      assignments: { create: { orgUnitId, effectiveFrom: new Date(joiningDate) } },
    },
  });
}

/** Creates a programme + session directly (Phase 3/4 services will replace this). */
export async function insertSession(accountId: string, orgUnitId: string, heldOn: string, ledgerType: "SATHI" | "KORMI" | "SODOSSO" = "SATHI") {
  const name = `প্রোগ্রাম-${heldOn}-${Math.random().toString(36).slice(2, 7)}`;
  const p = await db.programme.create({ data: { accountId, ledgerType, name, orgUnitId } });
  return db.programmeSession.create({ data: { accountId, programmeId: p.id, programmeName: name, ledgerType, orgUnitId, heldOn: new Date(heldOn) } });
}

export async function insertAttendance(sessionId: string, memberId: string, orgUnitId: string, status: "PRESENT" | "LATE" | "LEAVE" | "ABSENT" = "PRESENT") {
  return db.attendance.create({ data: { sessionId, memberId, status, orgUnitIdSnapshot: orgUnitId } });
}

/**
 * Privileged connection as the database OWNER, for test fixtures that deliberately
 * bypass the application (TRUNCATE, injecting corruption, migration bookkeeping).
 * Identical to the app connection unless TEST_AS_APP_ROLE=1.
 */
export const ownerDb = new PrismaClient({ datasourceUrl: process.env.TEST_DATABASE_URL });
