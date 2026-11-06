import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { signup } from "@/server/services/account";
import type { ScopeCtx } from "@/server/services/scope";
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
  const ctx: ScopeCtx = { userId: r.userId, accountId: r.accountId, scopeOrgUnitId: r.rootUnitId };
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

/** Inserts a member assigned to a unit directly (Phase-2 services will replace this). */
export async function insertMember(accountId: string, orgUnitId: string, name = "পরীক্ষা সদস্য") {
  return db.member.create({
    data: {
      accountId,
      ledgerType: "SATHI",
      name,
      nameNormalized: name.toLowerCase(),
      joiningDate: new Date("2026-01-01"),
      assignments: { create: { orgUnitId, effectiveFrom: new Date("2026-01-01") } },
    },
  });
}
