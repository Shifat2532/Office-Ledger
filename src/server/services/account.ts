import { randomUUID } from "node:crypto";
import type { OrgLevel } from "@prisma/client";
import { db } from "../db";
import { AppError } from "../errors";
import { audit } from "../audit";
import { hashPassword } from "../auth/password";
import { parse } from "../validate";
import { MAX_SIGNUP_UNITS, signupSchema, type UnitNodeInput } from "@/lib/validation";
import { childLevel, LEVEL_LABEL, type OrgLevelKey } from "@/lib/org-levels";

type FlatUnit = { id: string; parentId: string | null; level: OrgLevel; name: string; sortOrder: number; depth: number };

/**
 * Flattens and validates the sign-up tree: levels must follow the hierarchy,
 * sibling names must be unique, and the total size is bounded.
 */
export function flattenTree(level: OrgLevelKey, rootName: string, children: UnitNodeInput[]): FlatUnit[] {
  const out: FlatUnit[] = [];
  const rootId = randomUUID();
  out.push({ id: rootId, parentId: null, level, name: rootName, sortOrder: 0, depth: 0 });

  const walk = (parentId: string, parentLevel: OrgLevelKey, nodes: UnitNodeInput[], path: string, depth: number) => {
    if (nodes.length === 0) return;
    const lvl = childLevel(parentLevel);
    if (!lvl) {
      throw new AppError("VALIDATION", `${LEVEL_LABEL[parentLevel]}-এর অধীনে কোনো ইউনিট যুক্ত করা যায় না`, {
        fields: { [path || "children"]: "অবৈধ স্তর" },
      });
    }
    const seen = new Set<string>();
    nodes.forEach((n, i) => {
      const key = n.name.toLowerCase();
      if (seen.has(key)) {
        throw new AppError("VALIDATION", `একই স্তরে "${n.name}" নামটি একাধিকবার দেওয়া হয়েছে`, {
          fields: { [`${path}children.${i}.name`]: "নামটি পুনরাবৃত্ত" },
        });
      }
      seen.add(key);
      const id = randomUUID();
      out.push({ id, parentId, level: lvl, name: n.name, sortOrder: i, depth });
      if (out.length > MAX_SIGNUP_UNITS) {
        throw new AppError("VALIDATION", `একসাথে সর্বোচ্চ ${MAX_SIGNUP_UNITS}টি ইউনিট যুক্ত করা যায়`);
      }
      walk(id, lvl, n.children ?? [], `${path}children.${i}.`, depth + 1);
    });
  };
  walk(rootId, level, children, "", 1);
  return out;
}

export async function signup(input: unknown, ip?: string | null) {
  const data = parse(signupSchema, input);
  const units = flattenTree(data.level, data.rootName, data.children);

  const existing = await db.user.findUnique({ where: { username: data.username }, select: { id: true } });
  if (existing) {
    throw new AppError("CONFLICT", "এই ইউজারনেমটি ইতোমধ্যে ব্যবহৃত হচ্ছে", { fields: { username: "ইউজারনেম ব্যবহৃত" } });
  }
  const passwordHash = await hashPassword(data.password);

  try {
    return await db.$transaction(
      async (tx) => {
        const account = await tx.account.create({ data: { name: data.rootName, rootLevel: data.level } });
        // Insert level by level so each parent exists (closure trigger needs it).
        const maxDepth = Math.max(...units.map((u) => u.depth));
        for (let d = 0; d <= maxDepth; d++) {
          const batch = units.filter((u) => u.depth === d);
          await tx.orgUnit.createMany({
            data: batch.map((u) => ({ id: u.id, parentId: u.parentId, level: u.level, name: u.name, sortOrder: u.sortOrder, accountId: account.id })),
          });
        }
        const root = units[0]!;
        const user = await tx.user.create({
          data: {
            accountId: account.id,
            username: data.username,
            passwordHash,
            role: "ACCOUNT_OWNER",
            scopeOrgUnitId: root.id,
          },
        });
        await audit(tx, { accountId: account.id, userId: user.id, ip }, "account.create", "account", account.id, {
          after: { name: account.name, level: data.level, units: units.length, username: user.username },
        });
        return { accountId: account.id, userId: user.id, rootUnitId: root.id, unitCount: units.length };
      },
      { timeout: 60_000 },
    );
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") {
      throw new AppError("CONFLICT", "এই ইউজারনেমটি ইতোমধ্যে ব্যবহৃত হচ্ছে", { fields: { username: "ইউজারনেম ব্যবহৃত" } });
    }
    throw e;
  }
}
