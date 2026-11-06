import { authedRoute, ledgerParam, xlsxResponse } from "@/server/http";
import { buildExport } from "@/server/services/excel";
import { LEDGER_LABEL } from "@/lib/org-levels";
import { todayISO } from "@/lib/dates";

export const GET = authedRoute<{ ledger: string }>(async (req, { auth, params }) => {
  const ledger = ledgerParam(params.ledger);
  const buf = await buildExport(auth, ledger, Object.fromEntries(req.nextUrl.searchParams));
  return xlsxResponse(buf, `${LEDGER_LABEL[ledger]}-তালিকা-${todayISO()}.xlsx`);
});
