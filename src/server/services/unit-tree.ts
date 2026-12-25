import type { LedgerType, OrgLevel } from "@prisma/client";
import type { Tx } from "../db";
import type { ScopeCtx } from "./scope";
import { cleanName } from "@/lib/validation";

export const PATH_SEP = " / ";

export type TreeUnit = {
  id: string;
  parentId: string | null;
  level: OrgLevel;
  name: string;
  /** The ledger this unit belongs to; null = root or a shared (older) unit. */
  ledgerType: LedgerType | null;
  archived: boolean;
  /** Names from the scope root down, root excluded (root's path is its own name). */
  path: string;
  depth: number;
};

export type UnitTree = {
  rootId: string;
  /** Units in depth-first display order. */
  ordered: TreeUnit[];
  byId: Map<string, TreeUnit>;
  /** Lower-cased path → unit (active units only). */
  byPath: Map<string, TreeUnit>;
  /** Unit id → ids of itself and all descendants (active + archived). */
  subtree(id: string): string[];
};

export function pathKey(path: string): string {
  return path
    .split("/")
    .map((s) => cleanName(s).toLowerCase())
    .filter(Boolean)
    .join("/");
}

/** Loads the caller's scope subtree with display paths and DFS ordering. */
/**
 * With `ledger`, units of the other ledgers are left out (shared units and the root
 * stay), so lists, imports and reports of one ledger only see that ledger's units.
 */
export async function loadUnitTree(tx: Tx, ctx: ScopeCtx, ledger?: LedgerType): Promise<UnitTree> {
  const units = await tx.orgUnit.findMany({
    where: {
      accountId: ctx.accountId,
      ancestorLinks: { some: { ancestorId: ctx.scopeOrgUnitId } },
      ...(ledger ? { OR: [{ ledgerType: null }, { ledgerType: ledger }] } : {}),
    },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: { id: true, parentId: true, level: true, name: true, ledgerType: true, archivedAt: true },
  });
  const kids = new Map<string | null, typeof units>();
  for (const u of units) {
    const p = u.id === ctx.scopeOrgUnitId ? null : u.parentId;
    const list = kids.get(p) ?? [];
    list.push(u);
    kids.set(p, list);
  }
  const ordered: TreeUnit[] = [];
  const byId = new Map<string, TreeUnit>();
  const byPath = new Map<string, TreeUnit>();
  const walk = (parentId: string | null, prefix: string[], depth: number) => {
    for (const u of kids.get(parentId) ?? []) {
      const segs = depth === 0 ? [] : [...prefix, u.name];
      const t: TreeUnit = {
        id: u.id,
        parentId: depth === 0 ? null : u.parentId,
        level: u.level,
        name: u.name,
        ledgerType: u.ledgerType,
        archived: !!u.archivedAt,
        path: depth === 0 ? u.name : segs.join(PATH_SEP),
        depth,
      };
      ordered.push(t);
      byId.set(t.id, t);
      if (!t.archived) byPath.set(pathKey(t.path), t);
      walk(u.id, segs, depth + 1);
    }
  };
  walk(null, [], 0);
  const childIds = new Map<string, string[]>();
  for (const t of ordered) if (t.parentId) childIds.set(t.parentId, [...(childIds.get(t.parentId) ?? []), t.id]);
  return {
    rootId: ctx.scopeOrgUnitId,
    ordered,
    byId,
    byPath,
    subtree(id) {
      const out: string[] = [];
      const stack = [id];
      while (stack.length) {
        const x = stack.pop()!;
        if (!byId.has(x)) continue;
        out.push(x);
        stack.push(...(childIds.get(x) ?? []));
      }
      return out;
    },
  };
}
