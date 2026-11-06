import { NextResponse } from "next/server";
import { authedRoute } from "@/server/http";

export const GET = authedRoute(async (_req, { auth }) =>
  NextResponse.json({
    user: { id: auth.userId, username: auth.username, role: auth.role },
    account: { id: auth.accountId, name: auth.accountName, rootLevel: auth.rootLevel },
    scope: { unitId: auth.scopeOrgUnitId, level: auth.scopeLevel },
  }),
);
