import { db } from "../db";
import type { AuthContext } from "../auth/session";
import { ledgersForLevel } from "@/lib/org-levels";
import { toDate, todayISO } from "@/lib/dates";
import { monthRange } from "./sessions";

const ACTION_LABEL: Record<string, string> = {
  "account.create": "অ্যাকাউন্ট তৈরি হয়েছে",
  "auth.login": "লগইন",
  "auth.login_failed": "ব্যর্থ লগইন চেষ্টা",
  "auth.lockout": "অ্যাকাউন্ট সাময়িক বন্ধ",
  "org.add": "নতুন ইউনিট যুক্ত",
  "org.rename": "ইউনিটের নাম পরিবর্তন",
  "org.archive": "ইউনিট আর্কাইভ",
  "org.restore": "ইউনিট পুনরুদ্ধার",
  "org.reorder": "ইউনিটের ক্রম পরিবর্তন",
  "org.delete": "ইউনিট মুছে ফেলা",
  "member.create": "নতুন জনশক্তি যুক্ত",
  "member.bulk_create": "একসাথে জনশক্তি যুক্ত",
  "member.update": "জনশক্তির তথ্য সংশোধন",
  "member.transfer": "ইউনিট পরিবর্তন",
  "member.bulk_transfer": "একসাথে ইউনিট পরিবর্তন",
  "member.bulk_update": "একসাথে তথ্য সংশোধন",
  "member.deactivate": "নিষ্ক্রিয় করা হয়েছে",
  "member.bulk_deactivate": "একসাথে নিষ্ক্রিয়",
  "member.reactivate": "পুনরায় সক্রিয়",
  "member.promote": "পদোন্নতি",
  "member.change_ledger": "স্তর পরিবর্তন",
  "member.reorder": "তালিকার ক্রম পরিবর্তন",
  "import.confirm": "Excel Import সম্পন্ন",
  "programme.create": "নতুন প্রোগ্রাম",
  "programme.update": "প্রোগ্রাম সংশোধন",
  "programme.archive": "প্রোগ্রাম আর্কাইভ",
  "programme.restore": "প্রোগ্রাম পুনরুদ্ধার",
  "programme.delete": "প্রোগ্রাম মুছে ফেলা",
  "session.create": "নতুন সেশন",
  "session.update": "সেশন সংশোধন",
  "session.delete": "সেশন মুছে ফেলা",
  "attendance.save": "উপস্থিতি গ্রহণ",
  "note.create": "রিপোর্টে নোট যুক্ত",
  "auth.password_change": "পাসওয়ার্ড পরিবর্তন",
  "auth.password_change_failed": "পাসওয়ার্ড পরিবর্তনের ব্যর্থ চেষ্টা",
  "auth.password_reset_by_operator": "সার্ভার অপারেটর পাসওয়ার্ড রিসেট করেছেন",
  "import.cancel": "Excel Import বাতিল",
  "note.update": "রিপোর্টের নোট সংশোধন",
  "note.delete": "রিপোর্টের নোট মুছে ফেলা",
};

/** The parts of the session the dashboard needs (lets tests pass a scoped context). */
type DashboardCtx = Pick<AuthContext, "accountId" | "userId" | "role" | "scopeOrgUnitId" | "scopeLevel">;

export async function getDashboard(ctx: DashboardCtx) {
  const inScope = { accountId: ctx.accountId, ancestorLinks: { some: { ancestorId: ctx.scopeOrgUnitId } } };
  const [byLevel, byLedger, logs] = await Promise.all([
    db.orgUnit.groupBy({ by: ["level", "ledgerType"], where: { ...inScope, archivedAt: null }, _count: true }),
    db.member.groupBy({
      by: ["ledgerType"],
      where: {
        accountId: ctx.accountId,
        status: "ACTIVE",
        assignments: { some: { effectiveTo: null, orgUnit: inScope } },
      },
      _count: true,
    }),
    db.auditLog.findMany({
      where: {
        accountId: ctx.accountId,
        action: { notIn: ["auth.login", "member.export", "import.preview", "programme.reorder", "report.export", "auth.logout"] },
        ...(ctx.role === "ACCOUNT_OWNER" ? {} : { userId: ctx.userId }),
      },
      orderBy: { createdAt: "desc" },
      take: 8,
    }),
  ]);
  return {
    attendance: await monthAttendance(ctx, inScope),
    units: byLevel.reduce<Record<string, number>>((o, r) => ({ ...o, [r.level]: (o[r.level] ?? 0) + r._count }), {}),
    /** Active units of each ledger (সদস্য / সাথী / কর্মী). */
    ledgerUnits: byLevel.reduce<Record<string, number>>((o, r) => (r.ledgerType ? { ...o, [r.ledgerType]: (o[r.ledgerType] ?? 0) + r._count } : o), {}),
    workforce: Object.fromEntries(byLedger.map((r) => [r.ledgerType, r._count])) as Record<string, number>,
    activity: logs.map((l) => ({
      id: String(l.id),
      label: ACTION_LABEL[l.action] ?? l.action,
      detail: describe(l.action, l.after, l.before),
      at: l.createdAt.toISOString(),
    })),
  };
}

export type MonthAttendance = { sessions: number; present: number; late: number; leave: number; absent: number };

/**
 * Current-month attendance per ledger, read-only. Uses the same visibility as the
 * session list (sessions of the caller's subtree and of the units above it) and the
 * same counting rule as the sheet and reports: লেট is part of উপস্থিত and also shown
 * on its own. Only people inside the caller's scope are counted (attendance unit snapshot).
 */
async function monthAttendance(ctx: DashboardCtx, inScope: object): Promise<Record<string, MonthAttendance>> {
  const [y, m] = todayISO().split("-").map(Number) as [number, number];
  const { from, to } = monthRange(y, m);
  const ancestors = (await db.orgUnitClosure.findMany({ where: { descendantId: ctx.scopeOrgUnitId, depth: { gt: 0 } }, select: { ancestorId: true } })).map((a) => a.ancestorId);
  const out: Record<string, MonthAttendance> = {};
  await Promise.all(
    ledgersForLevel(ctx.scopeLevel).map(async (ledger) => {
      const sessionWhere = {
        accountId: ctx.accountId,
        ledgerType: ledger,
        heldOn: { gte: toDate(from), lte: toDate(to) },
        OR: [{ orgUnit: inScope }, { orgUnitId: { in: ancestors } }],
      };
      const [sessions, byStatus] = await Promise.all([
        db.programmeSession.count({ where: sessionWhere }),
        db.attendance.groupBy({ by: ["status"], where: { session: sessionWhere, orgUnit: inScope }, _count: true }),
      ]);
      const n = (s: string) => byStatus.find((r) => r.status === s)?._count ?? 0;
      out[ledger] = { sessions, present: n("PRESENT") + n("LATE"), late: n("LATE"), leave: n("LEAVE"), absent: n("ABSENT") };
    }),
  );
  return out;
}

function describe(action: string, after: unknown, before: unknown): string | null {
  const a = after as Record<string, unknown> | null;
  const b = before as Record<string, unknown> | null;
  if (action === "org.add" && Array.isArray(after)) return (after as { name: string }[]).map((x) => x.name).join(", ");
  if (action === "org.rename" && a && b) return `${String(b.name)} → ${String(a.name)}`;
  if ((action === "org.archive" || action === "org.restore") && a) return String(a.name ?? "");
  if (action === "org.delete" && b) return String(b.name ?? "");
  if (action === "account.create" && a) return String(a.name ?? "");
  if (action === "member.create" && a) return `${String(a.name ?? "")} (${String(a.code ?? "")})`;
  if (action === "member.update" && a) return String(a.name ?? "");
  if (action === "member.transfer" && a && b) return `${String(b.unitPath ?? "")} → ${String(a.unitPath ?? "")}`;
  if (action === "member.bulk_create" && a) return `${String(a.count ?? "")} জন`;
  if ((action === "programme.create" || action === "programme.archive" || action === "programme.restore") && a) return String(a.name ?? "");
  if (action === "programme.update" && a && b) return b.name !== a.name ? `${String(b.name)} → ${String(a.name)}` : String(a.name ?? "");
  if (action === "programme.delete" && b) return String(b.name ?? "");
  if (action === "session.create" && a) return `${String(a.programme ?? "")} · ${String(a.heldOn ?? "")}`;
  if (action === "attendance.save" && a) return `${String(a.programme ?? "")} · ${String(a.heldOn ?? "")} · ${String(a.changed ?? "")}টি পরিবর্তন`;
  if (action === "import.confirm" && a) return `নতুন ${String(a.created)}, সংশোধন ${String(a.updated)}`;
  return null;
}
