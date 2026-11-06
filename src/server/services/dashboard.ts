import { db } from "../db";
import type { AuthContext } from "../auth/session";

const ACTION_LABEL: Record<string, string> = {
  "account.create": "অ্যাকাউন্ট তৈরি হয়েছে",
  "auth.login": "লগইন",
  "auth.login_failed": "ব্যর্থ লগইন চেষ্টা",
  "auth.lockout": "অ্যাকাউন্ট সাময়িক বন্ধ",
  "org.add": "নতুন ইউনিট যুক্ত",
  "org.rename": "ইউনিটের নাম পরিবর্তন",
  "org.archive": "ইউনিট আর্কাইভ",
  "org.restore": "ইউনিট পুনরুদ্ধার",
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
  "import.confirm": "Excel Import সম্পন্ন",
};

export async function getDashboard(ctx: AuthContext) {
  const inScope = { accountId: ctx.accountId, ancestorLinks: { some: { ancestorId: ctx.scopeOrgUnitId } } };
  const [byLevel, byLedger, logs] = await Promise.all([
    db.orgUnit.groupBy({ by: ["level"], where: { ...inScope, archivedAt: null }, _count: true }),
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
        action: { notIn: ["auth.login", "member.export", "import.preview"] },
        ...(ctx.role === "ACCOUNT_OWNER" ? {} : { userId: ctx.userId }),
      },
      orderBy: { createdAt: "desc" },
      take: 8,
    }),
  ]);
  return {
    units: Object.fromEntries(byLevel.map((r) => [r.level, r._count])) as Record<string, number>,
    workforce: Object.fromEntries(byLedger.map((r) => [r.ledgerType, r._count])) as Record<string, number>,
    activity: logs.map((l) => ({
      id: String(l.id),
      label: ACTION_LABEL[l.action] ?? l.action,
      detail: describe(l.action, l.after, l.before),
      at: l.createdAt.toISOString(),
    })),
  };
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
  if (action === "import.confirm" && a) return `নতুন ${String(a.created)}, সংশোধন ${String(a.updated)}`;
  return null;
}
