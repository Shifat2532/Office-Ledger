import { NextResponse } from "next/server";
import { authedRoute, ledgerParam } from "@/server/http";
import { AppError } from "@/server/errors";
import { createImportPreview, MAX_IMPORT_BYTES } from "@/server/services/excel";

export const POST = authedRoute<{ ledger: string }>(async (req, { auth, params }) => {
  const ledger = ledgerParam(params.ledger);
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_IMPORT_BYTES + 64 * 1024) throw new AppError("VALIDATION", "ফাইলের আকার ৫ MB-এর বেশি হতে পারবে না");
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw new AppError("VALIDATION", "ফাইল আপলোড করা যায়নি");
  }
  const file = form.get("file");
  if (!file || typeof file === "string") throw new AppError("VALIDATION", "একটি Excel ফাইল নির্বাচন করুন");
  const buf = Buffer.from(await file.arrayBuffer());
  return NextResponse.json(await createImportPreview(auth, ledger, buf, file.name || "upload.xlsx"));
});
