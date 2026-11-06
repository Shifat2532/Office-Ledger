import { NextResponse } from "next/server";
import { attachment, authedRoute, ledgerParam, xlsxResponse } from "@/server/http";
import { AppError } from "@/server/errors";
import { generateReport, type ReportFormat } from "@/server/reports/generate";

export const runtime = "nodejs";
export const maxDuration = 60;

export const GET = authedRoute<{ ledger: string; kind: string }>(async (req, { auth, params }) => {
  const ledger = ledgerParam(params.ledger);
  if (params.kind !== "monthly" && params.kind !== "multi") throw new AppError("NOT_FOUND", "রিপোর্ট পাওয়া যায়নি");
  const q = Object.fromEntries(req.nextUrl.searchParams);
  const format = (q.format ?? "json") as ReportFormat;
  if (!["json", "html", "pdf", "xlsx"].includes(format)) throw new AppError("VALIDATION", "অবৈধ ফরম্যাট");
  const r = await generateReport(auth, ledger, params.kind, format, q);
  if (r.type === "json") return NextResponse.json(r.body, { headers: { "cache-control": "no-store" } });
  if (r.type === "html") {
    return new Response(r.body as string, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        // Preview document: no scripts, no external loads, framable only by this app.
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; frame-ancestors 'self'",
        "x-frame-options": "SAMEORIGIN",
      },
    });
  }
  if (r.type === "xlsx") return xlsxResponse(r.body as Buffer, r.fileName!);
  return new Response(new Uint8Array(r.body as Buffer), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": attachment(r.fileName!, q.inline === "1"),
      "cache-control": "no-store",
    },
  });
});
