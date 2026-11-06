import type { Prisma } from "@prisma/client";
import type { Tx } from "./db";

export type AuditActor = { accountId: string | null; userId: string | null; ip?: string | null };

export async function audit(
  tx: Tx,
  actor: AuditActor,
  action: string,
  entity: string,
  entityId: string | null,
  data: { before?: unknown; after?: unknown } = {},
) {
  await tx.auditLog.create({
    data: {
      accountId: actor.accountId,
      userId: actor.userId,
      ip: actor.ip ?? null,
      action,
      entity,
      entityId,
      before: (data.before ?? undefined) as Prisma.InputJsonValue | undefined,
      after: (data.after ?? undefined) as Prisma.InputJsonValue | undefined,
    },
  });
}
