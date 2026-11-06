import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import ExcelJS from "exceljs";
import { POST as loginPOST } from "@/app/api/auth/login/route";
import { GET as listGET, POST as createPOST } from "@/app/api/ledgers/[ledger]/members/route";
import { GET as exportGET } from "@/app/api/ledgers/[ledger]/export/route";
import { GET as templateGET } from "@/app/api/ledgers/[ledger]/template/route";
import { POST as importPOST } from "@/app/api/ledgers/[ledger]/import/route";
import { POST as confirmPOST } from "@/app/api/imports/[id]/confirm/route";
import { GET as memberGET } from "@/app/api/members/[id]/route";
import { POST as bulkUpdatePOST } from "@/app/api/members/bulk/update/route";
import { jsonRequest, makeAccount, noParams, PASSWORD, unitByName, withParams } from "./helpers";

async function login(username = "radiant") {
  const res = await loginPOST(jsonRequest("/api/auth/login", { username, password: PASSWORD }), noParams);
  return (res.headers.get("set-cookie") ?? "").split(";")[0]!;
}
const get = (url: string, cookie?: string) =>
  new NextRequest(`http://localhost:3000${url}`, { headers: { host: "localhost:3000", ...(cookie ? { cookie } : {}) } });

describe("member & Excel HTTP endpoints", () => {
  it("require auth, validate the ledger slug and enforce ledger access", async () => {
    const a = await makeAccount();
    expect((await listGET(get("/api/ledgers/sathi/members"), withParams({ ledger: "sathi" }))).status).toBe(401);
    const cookie = await login();
    expect((await listGET(get("/api/ledgers/nope/members", cookie), withParams({ ledger: "nope" }))).status).toBe(404);
    const w = await makeAccount({ username: "ward", level: "WARD", rootName: "ওয়ার্ড অ্যাকাউন্ট", children: [] });
    const wc = await login("ward");
    expect((await listGET(get("/api/ledgers/sathi/members", wc), withParams({ ledger: "sathi" }))).status).toBe(403);
    expect((await listGET(get("/api/ledgers/kormi/members", wc), withParams({ ledger: "kormi" }))).status).toBe(200);
    expect(a && w).toBeTruthy();
  });

  it("create → list (query params) → get, with duplicate 409 and cross-origin rejection", async () => {
    const a = await makeAccount();
    const w1 = await unitByName(a.accountId, "ওয়ার্ড ১");
    const cookie = await login();
    const body = { orgUnitId: w1.id, name: "নতুন সাথী", joiningDate: "2026-01-10" };
    const c = await createPOST(jsonRequest("/api/ledgers/sathi/members", body, { cookie }), withParams({ ledger: "sathi" }));
    expect(c.status).toBe(201);
    const created = await c.json();
    const dup = await createPOST(jsonRequest("/api/ledgers/sathi/members", body, { cookie }), withParams({ ledger: "sathi" }));
    expect(dup.status).toBe(409);
    expect((await dup.json()).error.code).toBe("DUPLICATE");
    const evil = await createPOST(jsonRequest("/api/ledgers/sathi/members", body, { cookie, origin: "https://evil.example" }), withParams({ ledger: "sathi" }));
    expect(evil.status).toBe(403);
    const list = await (await listGET(get(`/api/ledgers/sathi/members?unitId=${w1.id}&q=নতুন&page=1&pageSize=10`, cookie), withParams({ ledger: "sathi" }))).json();
    expect(list.total).toBe(1);
    const one = await memberGET(get(`/api/members/${created.id}`, cookie), withParams({ id: created.id }));
    expect((await one.json()).code).toBe("M-00001");
    const bu = await bulkUpdatePOST(jsonRequest("/api/members/bulk/update", { memberIds: [created.id], set: { series: "২১" } }, { cookie }), noParams);
    expect(bu.status).toBe(200);
  });

  it("downloads template/export as xlsx and imports via multipart upload", async () => {
    const a = await makeAccount();
    const cookie = await login();
    const t = await templateGET(get("/api/ledgers/sathi/template", cookie), withParams({ ledger: "sathi" }));
    expect(t.headers.get("content-type")).toContain("spreadsheetml");
    expect(t.headers.get("content-disposition")).toContain("attachment");

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await t.arrayBuffer()) as unknown as ExcelJS.Buffer);
    wb.getWorksheet("জনশক্তি")!.addRow([null, "আপলোড সাথী", "উত্তর থানা / ওয়ার্ড ২", null, null, null, "2026-02-01"]);
    const file = new File([new Uint8Array(await wb.xlsx.writeBuffer())], "upload.xlsx");
    const form = new FormData();
    form.set("file", file);
    const up = await importPOST(
      new NextRequest("http://localhost:3000/api/ledgers/sathi/import", {
        method: "POST",
        headers: { host: "localhost:3000", origin: "http://localhost:3000", cookie },
        body: form,
      }),
      withParams({ ledger: "sathi" }),
    );
    expect(up.status).toBe(200);
    const preview = await up.json();
    expect(preview.summary.new).toBe(1);
    const conf = await confirmPOST(jsonRequest(`/api/imports/${preview.batchId}/confirm`, {}, { cookie }), withParams({ id: preview.batchId }));
    expect(await conf.json()).toMatchObject({ created: 1 });

    const ex = await exportGET(get("/api/ledgers/sathi/export", cookie), withParams({ ledger: "sathi" }));
    const wb2 = new ExcelJS.Workbook();
    await wb2.xlsx.load((await ex.arrayBuffer()) as unknown as ExcelJS.Buffer);
    expect(wb2.getWorksheet("জনশক্তি")!.getRow(2).getCell(2).value).toBe("আপলোড সাথী");
    expect(a).toBeTruthy();
  });
});
