import type { Cell, Matrix, MatrixRow } from "../services/reports";
import { countStatuses } from "../services/attendance";
import { BN_MONTHS, toBnDigits } from "@/lib/bn";
import { formatBnDate } from "@/lib/dates";
import { obedienceRate } from "@/lib/obedience";
import { LEDGER_TITLE, LEVEL_LABEL_POSSESSIVE } from "@/lib/org-levels";
import { esc, fonts, monthsLabel, yearsLabel } from "./html";

/*
 * One person's report for the selected month(s): every programme that applied to
 * them (date, programme, mark, মন্তব্য), month-wise totals and the আনুগত্যের হার.
 * Built from the same matrix as the ledger report, so the numbers always agree.
 */

const STATUS: Record<string, { text: string; cls: string }> = {
  PRESENT: { text: "উপস্থিত", cls: "p" },
  LATE: { text: "উপস্থিত (লেট)", cls: "l" },
  LEAVE: { text: "ছুটি", cls: "v" },
  ABSENT: { text: "ছুটি ছাড়া অনুপস্থিত", cls: "a" },
  U: { text: "এখনো নেওয়া হয়নি", cls: "u" },
};

const applicable = (c: Cell) => c !== null && c !== "F";
const counts = (cells: Cell[]) => countStatuses(cells.filter(applicable).map((c) => (c === "U" ? null : (c as Exclude<Cell, "U" | "F" | null>))));
const rate = (t: { present: number; leave: number; absent: number }) => {
  const r = obedienceRate(t);
  return r === null ? "—" : `${toBnDigits(r)}%`;
};

/** Estimated A4 pages (≈ 34 programme lines per page after the header). */
export const personPdfPages = (m: Matrix, row: MatrixRow) => Math.max(1, Math.ceil(row.cells.filter(applicable).length / 34));

export function renderPersonReportHtml(m: Matrix, row: MatrixRow, opts: { oathDate: string | null; generatedAt: Date }): string {
  const unit = m.units.find((u) => u.id === row.unitId)?.name ?? "—";
  const t = row.totals;
  const notes = new Map(row.comments.map((c) => [c.i, c.note]));
  const multi = m.periods.length > 1;

  let serial = 0;
  let lastMonth = "";
  const lines = m.sessions
    .map((s, i) => {
      const c = row.cells[i]!;
      if (!applicable(c)) return "";
      const st = STATUS[c as string]!;
      const ym = `${s.year}-${s.month}`;
      const monthRow = multi && ym !== lastMonth ? `<tr class="mrow"><td colspan="5">${BN_MONTHS[s.month - 1]} ${toBnDigits(s.year)}</td></tr>` : "";
      lastMonth = ym;
      serial++;
      return `${monthRow}<tr><td class="c">${toBnDigits(serial)}</td><td class="c nw">${formatBnDate(s.heldOn)}</td><td>${esc(s.programmeName)}${s.title ? ` <span class="sub">(${esc(s.title)})</span>` : ""}</td><td class="st ${st.cls}">${st.text}</td><td class="note">${esc(notes.get(i) ?? "")}</td></tr>`;
    })
    .join("");

  const monthTable = multi
    ? `<h2>মাসভিত্তিক হিসাব</h2><table class="grid"><thead><tr><th>মাস</th><th>মোট প্রোগ্রাম</th><th>উপস্থিত</th><th>লেট</th><th>ছুটি</th><th>অনুপস্থিত</th><th>আনুগত্যের হার</th></tr></thead><tbody>${m.periods
        .map((p) => {
          const k = counts(row.cells.filter((_, i) => m.sessions[i]!.year === p.year && m.sessions[i]!.month === p.month));
          return `<tr><td>${BN_MONTHS[p.month - 1]} ${toBnDigits(p.year)}</td><td class="c">${toBnDigits(k.total)}</td><td class="c">${toBnDigits(k.present)}</td><td class="c">${toBnDigits(k.late)}</td><td class="c">${toBnDigits(k.leave)}</td><td class="c">${toBnDigits(k.absent)}</td><td class="c b">${rate(k)}</td></tr>`;
        })
        .join("")}</tbody></table>`
    : "";

  const stamp = new Intl.DateTimeFormat("bn-BD", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Dhaka" }).format(opts.generatedAt);
  return `<!doctype html><html lang="bn"><head><meta charset="utf-8"><title>${esc(row.name)} — ব্যক্তিগত রিপোর্ট</title>
<style>
${fonts()}
@page { size: A4 portrait; margin: 12mm 12mm 14mm; }
* { box-sizing: border-box; }
html, body { margin: 0; font-family: "Times New Roman", "Liberation Serif", Tinos, "Kalpurush", serif; color: #111; font-size: 10.5pt; line-height: 1.4; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { padding: 6mm; background: #fff; }
@media print { body { padding: 0; } }
h1 { text-align: center; font-size: 16pt; margin: 0 0 2px; }
.subtitle { text-align: center; font-size: 11pt; color: #333; margin: 0 0 10px; }
.meta { display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; margin: 0 0 10px; font-size: 11pt; }
.meta dt { color: #555; } .meta dd { margin: 0; font-weight: 700; }
.cards { display: flex; gap: 6px; margin: 0 0 12px; break-inside: avoid; }
.card { flex: 1; border: 0.8pt solid #999; border-radius: 4px; padding: 4px 6px; text-align: center; }
.card .k { font-size: 8.5pt; color: #555; } .card .v { font-size: 13pt; font-weight: 700; }
.card.rate { border: 1.5pt solid #047857; background: #ecfdf5; } .card.rate .v { color: #047857; font-size: 16pt; }
h2 { font-size: 11.5pt; margin: 10px 0 4px; }
table.grid { border-collapse: collapse; width: 100%; margin-bottom: 8px; }
.grid th, .grid td { border: 0.6pt solid #333; padding: 3px 5px; vertical-align: middle; }
.grid thead { display: table-header-group; }
.grid th { background: #f1f5f9; font-weight: 600; font-size: 9.5pt; }
.c { text-align: center; } .b { font-weight: 700; } .nw { white-space: nowrap; }
.sub { color: #555; font-size: 9pt; }
.note { font-size: 9pt; overflow-wrap: anywhere; }
.mrow td { background: #e2e8f0; font-weight: 700; border-top: 1.5pt solid #000; }
.st { font-weight: 600; white-space: nowrap; }
.st.p { color: #047857; } .st.l { color: #b45309; } .st.v { color: #0369a1; } .st.a { color: #be123c; } .st.u { color: #64748b; font-weight: 400; }
.rule { font-size: 8.5pt; color: #444; margin: 4px 0; }
.foot { font-size: 7.5pt; color: #777; margin-top: 8px; }
</style></head><body data-report="person">
<h1>${esc(LEDGER_TITLE[m.ledger])} — ব্যক্তিগত রিপোর্ট</h1>
<p class="subtitle">${esc(monthsLabel(m))} ${yearsLabel(m)}</p>
<dl class="meta">
<dt>নাম</dt><dd>${esc(row.name)}</dd>
<dt>ইউনিট</dt><dd>${esc(unit)}</dd>
<dt>শপথের তারিখ</dt><dd>${opts.oathDate ? formatBnDate(opts.oathDate) : "—"}</dd>
<dt>${esc(LEVEL_LABEL_POSSESSIVE[m.scopeLevel])} নাম</dt><dd>${esc(m.accountName)}</dd>
</dl>
<div class="cards">
<div class="card"><div class="k">মোট প্রোগ্রাম</div><div class="v">${toBnDigits(t.total)}</div></div>
<div class="card"><div class="k">উপস্থিত (লেটসহ)</div><div class="v">${toBnDigits(t.present)}</div></div>
<div class="card"><div class="k">লেট</div><div class="v">${toBnDigits(t.late)}</div></div>
<div class="card"><div class="k">ছুটি</div><div class="v">${toBnDigits(t.leave)}</div></div>
<div class="card"><div class="k">ছুটি ছাড়া অনুপস্থিত</div><div class="v">${toBnDigits(t.absent)}</div></div>
<div class="card rate"><div class="k">আনুগত্যের হার</div><div class="v" data-testid="person-rate">${rate(t)}</div></div>
</div>
<p class="rule">আনুগত্যের হার = (উপস্থিত + ছুটি) ÷ (উপস্থিত + ছুটি + ছুটি ছাড়া অনুপস্থিত)। শপথের আগের প্রোগ্রাম গণ্য হয়নি${t.unmarked ? `; ${toBnDigits(t.unmarked)}টি প্রোগ্রামে উপস্থিতি এখনো নেওয়া হয়নি, সেগুলো হারে ধরা হয়নি` : ""}।</p>
${monthTable}
<h2>প্রোগ্রামভিত্তিক বিবরণ</h2>
<table class="grid"><thead><tr><th>ক্রম</th><th>তারিখ</th><th>প্রোগ্রাম</th><th>উপস্থিতি</th><th>মন্তব্য</th></tr></thead>
<tbody>${lines || `<tr><td colspan="5" class="c">এই সময়ে তাঁর জন্য কোনো প্রোগ্রাম নেই</td></tr>`}</tbody></table>
<div class="foot">প্রস্তুত: ${esc(stamp)} · অফিস লেজার</div>
</body></html>`;
}
