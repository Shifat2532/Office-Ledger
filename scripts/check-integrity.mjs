#!/usr/bin/env node
// Office Ledger — read-only data-integrity check.
//
//   docker compose exec app node scripts/check-integrity.mjs            # human-readable
//   docker compose exec app node scripts/check-integrity.mjs --json     # machine-readable
//
// Runs only SELECT statements inside a READ ONLY transaction, so it can never
// change data. Exit code 0 = no violations, 1 = violations found, 2 = error.
// It also prints a fingerprint of every locked (past) month so operators can
// prove history is unchanged across deployments: run before and after, compare.

import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

/** Each check returns rows that VIOLATE the rule (empty = OK). */
const CHECKS = [
  {
    id: "closure.complete",
    rule: "org_unit_closure equals the transitive closure of org_units (no missing / extra rows)",
    sql: `
      WITH RECURSIVE t(ancestor, descendant, depth) AS (
        SELECT id, id, 0 FROM org_units
        UNION ALL
        SELECT t.ancestor, u.id, t.depth + 1 FROM t JOIN org_units u ON u."parentId" = t.descendant
      )
      (SELECT 'missing' AS problem, ancestor::text, descendant::text, depth FROM t
        EXCEPT SELECT 'missing', "ancestorId"::text, "descendantId"::text, depth FROM org_unit_closure)
      UNION ALL
      (SELECT 'extra', "ancestorId"::text, "descendantId"::text, depth FROM org_unit_closure
        EXCEPT SELECT 'extra', ancestor::text, descendant::text, depth FROM t)`,
  },
  {
    id: "org.hierarchy",
    rule: "child level is exactly one below its parent, in the same account",
    sql: `
      SELECT c.id::text, c.level::text AS child_level, p.level::text AS parent_level
      FROM org_units c JOIN org_units p ON p.id = c."parentId"
      WHERE c."accountId" <> p."accountId" OR org_level_rank(c.level) <> org_level_rank(p.level) + 1`,
  },
  {
    id: "org.one_root",
    rule: "every account has exactly one root unit",
    sql: `SELECT a.id::text, count(u.id) AS roots FROM accounts a LEFT JOIN org_units u ON u."accountId" = a.id AND u."parentId" IS NULL
          GROUP BY a.id HAVING count(u.id) <> 1`,
  },
  {
    id: "users.scope",
    rule: "a user's scope unit belongs to the user's account",
    sql: `SELECT u.id::text FROM users u JOIN org_units o ON o.id = u."scopeOrgUnitId" WHERE o."accountId" <> u."accountId"`,
  },
  {
    id: "members.status",
    rule: "ACTIVE ⇔ no leftDate; leftDate ≥ joiningDate; same account as person",
    sql: `SELECT m.id::text FROM members m JOIN persons p ON p.id = m."personId"
          WHERE (m.status = 'ACTIVE') <> (m."leftDate" IS NULL) OR m."leftDate" < m."joiningDate" OR p."accountId" <> m."accountId"`,
  },
  {
    id: "members.one_active_per_person",
    rule: "a person has at most one ACTIVE membership",
    sql: `SELECT "personId"::text, count(*) FROM members WHERE status = 'ACTIVE' GROUP BY "personId" HAVING count(*) > 1`,
  },
  {
    id: "members.no_overlap",
    rule: "a person's membership periods never overlap",
    sql: `SELECT a.id::text AS a, b.id::text AS b FROM members a JOIN members b ON a."personId" = b."personId" AND a.id < b.id
          WHERE daterange(a."joiningDate", COALESCE(a."leftDate", 'infinity'), '[]') && daterange(b."joiningDate", COALESCE(b."leftDate", 'infinity'), '[]')`,
  },
  {
    id: "assignments.timeline",
    rule: "each membership's assignments start on its joining date, are contiguous without gaps or overlaps, and end on its leftDate (open while ACTIVE)",
    sql: `
      WITH a AS (
        SELECT ma.*, m."joiningDate", m."leftDate", m.status,
               lag(ma."effectiveTo") OVER (PARTITION BY ma."memberId" ORDER BY ma."effectiveFrom") AS prev_to,
               row_number() OVER (PARTITION BY ma."memberId" ORDER BY ma."effectiveFrom") AS rn,
               count(*) OVER (PARTITION BY ma."memberId") AS n
        FROM member_assignments ma JOIN members m ON m.id = ma."memberId"
      )
      SELECT "memberId"::text, id::text AS assignment, CASE
        WHEN rn = 1 AND "effectiveFrom" <> "joiningDate" THEN 'first assignment does not start on joining date'
        WHEN rn > 1 AND (prev_to IS NULL OR "effectiveFrom" <> prev_to + 1) THEN 'gap or overlap with previous assignment'
        WHEN rn = n AND status = 'ACTIVE' AND "effectiveTo" IS NOT NULL THEN 'active member has no open assignment'
        WHEN rn = n AND status <> 'ACTIVE' AND "effectiveTo" IS DISTINCT FROM "leftDate" THEN 'last assignment does not end on leftDate'
        WHEN rn < n AND "effectiveTo" IS NULL THEN 'open assignment is not the last one'
      END AS problem
      FROM a
      WHERE (rn = 1 AND "effectiveFrom" <> "joiningDate")
         OR (rn > 1 AND (prev_to IS NULL OR "effectiveFrom" <> prev_to + 1))
         OR (rn = n AND status = 'ACTIVE' AND "effectiveTo" IS NOT NULL)
         OR (rn = n AND status <> 'ACTIVE' AND "effectiveTo" IS DISTINCT FROM "leftDate")
         OR (rn < n AND "effectiveTo" IS NULL)
      UNION ALL
      SELECT m.id::text, NULL, 'membership has no assignment' FROM members m
      WHERE NOT EXISTS (SELECT 1 FROM member_assignments x WHERE x."memberId" = m.id)`,
  },
  {
    id: "attendance.consistency",
    rule: "attendance matches session account+ledger, member is active on the session date, unit snapshot = assignment on that date, no marks on future sessions",
    sql: `
      SELECT at.id::text, CASE
        WHEN m."accountId" <> s."accountId" THEN 'cross-account'
        WHEN m."ledgerType" <> s."ledgerType" THEN 'ledger mismatch'
        WHEN s."heldOn" < m."joiningDate" OR (m."leftDate" IS NOT NULL AND s."heldOn" > m."leftDate") THEN 'member not active on session date'
        WHEN s."heldOn" > (now() AT TIME ZONE 'Asia/Dhaka')::date THEN 'attendance on a future session'
        ELSE 'unit snapshot differs from assignment on session date' END AS problem
      FROM attendance at JOIN members m ON m.id = at."memberId" JOIN programme_sessions s ON s.id = at."sessionId"
      WHERE m."accountId" <> s."accountId" OR m."ledgerType" <> s."ledgerType"
         OR s."heldOn" < m."joiningDate" OR (m."leftDate" IS NOT NULL AND s."heldOn" > m."leftDate")
         OR s."heldOn" > (now() AT TIME ZONE 'Asia/Dhaka')::date
         OR NOT EXISTS (SELECT 1 FROM member_assignments a WHERE a."memberId" = at."memberId" AND a."orgUnitId" = at."orgUnitIdSnapshot"
                          AND a."effectiveFrom" <= s."heldOn" AND (a."effectiveTo" IS NULL OR a."effectiveTo" >= s."heldOn"))`,
  },
  {
    id: "attendance.history_matches",
    rule: "the latest attendance_events entry of every cell equals the cell's current status (or 'cleared' when no row exists)",
    sql: `
      WITH last AS (
        SELECT DISTINCT ON ("sessionId", "memberId") "sessionId", "memberId", "toStatus"
        FROM attendance_events ORDER BY "sessionId", "memberId", id DESC
      )
      SELECT COALESCE(a."sessionId", l."sessionId")::text AS session, COALESCE(a."memberId", l."memberId")::text AS member,
             a.status::text AS current, l."toStatus"::text AS last_event
      FROM attendance a FULL JOIN last l ON l."sessionId" = a."sessionId" AND l."memberId" = a."memberId"
      WHERE a.status IS DISTINCT FROM l."toStatus"`,
  },
  {
    id: "sessions.programme",
    rule: "a session's programme belongs to the same account and ledger; unit in same account",
    sql: `SELECT s.id::text FROM programme_sessions s JOIN programmes p ON p.id = s."programmeId" JOIN org_units u ON u.id = s."orgUnitId"
          WHERE p."accountId" <> s."accountId" OR p."ledgerType" <> s."ledgerType" OR u."accountId" <> s."accountId"`,
  },
  {
    id: "programmes.archive_flag",
    rule: "status ARCHIVED ⇔ archivedAt set",
    sql: `SELECT id::text FROM programmes WHERE (status = 'ARCHIVED') <> ("archivedAt" IS NOT NULL)`,
  },
  {
    id: "notes.parent",
    rule: "a note belongs to exactly one session or monthly report",
    sql: `SELECT id::text FROM notes WHERE ("sessionId" IS NULL) = ("monthlyReportId" IS NULL)`,
  },
];

/** Fingerprint of each locked month: sessions + attendance (incl. version) + events. */
const FINGERPRINT_SQL = `
  SELECT s."accountId"::text AS account, to_char(s."heldOn", 'YYYY-MM') AS month,
         s.id::text AS session, s."programmeId"::text AS programme, s."orgUnitId"::text AS unit, s."heldOn"::text AS held_on,
         COALESCE(string_agg(a."memberId"::text || ':' || a.status::text || ':' || a.version::text || ':' || a."orgUnitIdSnapshot"::text, ',' ORDER BY a."memberId"), '') AS cells,
         (SELECT count(*) FROM attendance_events e WHERE e."sessionId" = s.id) AS events
  FROM programme_sessions s LEFT JOIN attendance a ON a."sessionId" = s.id
  WHERE s."heldOn" < date_trunc('month', (now() AT TIME ZONE 'Asia/Dhaka'))::date
  GROUP BY s.id ORDER BY account, month, s."heldOn", s.id`;

export async function runIntegrityChecks(prisma, { sampleSize = 5 } = {}) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    const results = [];
    for (const c of CHECKS) {
      const rows = await tx.$queryRawUnsafe(c.sql);
      results.push({ id: c.id, rule: c.rule, violations: rows.length, samples: rows.slice(0, sampleSize).map(plain) });
    }
    const fp = await tx.$queryRawUnsafe(FINGERPRINT_SQL);
    const months = new Map();
    for (const r of fp) {
      const key = `${r.account}:${r.month}`;
      const h = months.get(key) ?? createHash("sha256");
      h.update(JSON.stringify(plain(r)));
      months.set(key, h);
    }
    const lockedMonths = Object.fromEntries([...months].map(([k, h]) => [k, h.digest("hex").slice(0, 16)]));
    const counts = plain(
      (
        await tx.$queryRawUnsafe(`SELECT (SELECT count(*) FROM accounts) accounts, (SELECT count(*) FROM org_units) units,
          (SELECT count(*) FROM persons) persons, (SELECT count(*) FROM members) memberships, (SELECT count(*) FROM member_assignments) assignments,
          (SELECT count(*) FROM programme_sessions) sessions, (SELECT count(*) FROM attendance) attendance, (SELECT count(*) FROM attendance_events) attendance_events`)
      )[0],
    );
    return { ok: results.every((r) => r.violations === 0), checks: results, lockedMonths, counts };
  }, { timeout: 120_000 });
}

function plain(row) {
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v instanceof Date ? v.toISOString() : v]));
}

async function main() {
  const json = process.argv.includes("--json");
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL সেট করা নেই।");
    process.exit(2);
  }
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();
  try {
    const r = await runIntegrityChecks(prisma);
    if (json) console.log(JSON.stringify(r, null, 2));
    else {
      console.log(`Office Ledger integrity check — ${new Date().toISOString()}`);
      console.log(Object.entries(r.counts).map(([k, v]) => `${k}=${v}`).join("  "));
      for (const c of r.checks) console.log(`${c.violations === 0 ? "✔" : "✘"} ${c.id.padEnd(30)} ${c.violations === 0 ? "OK" : `${c.violations} violation(s) e.g. ${JSON.stringify(c.samples[0])}`}`);
      console.log(`Locked-month fingerprints: ${Object.keys(r.lockedMonths).length} month(s)`);
      for (const [k, v] of Object.entries(r.lockedMonths)) console.log(`  ${k}  ${v}`);
      console.log(r.ok ? "RESULT: OK" : "RESULT: VIOLATIONS FOUND");
    }
    process.exitCode = r.ok ? 0 : 1;
  } catch (e) {
    console.error(e);
    process.exitCode = 2;
  } finally {
    await prisma.$disconnect();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
