import { authedRoute, ledgerParam, xlsxResponse } from "@/server/http";
import { buildTemplate } from "@/server/services/excel";
import { LEDGER_LABEL } from "@/lib/org-levels";

export const GET = authedRoute<{ ledger: string }>(async (_req, { auth, params }) => {
  const ledger = ledgerParam(params.ledger);
  return xlsxResponse(await buildTemplate(auth, ledger), `${LEDGER_LABEL[ledger]}-Import-Template.xlsx`);
});
