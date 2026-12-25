import { readFileSync } from "node:fs";
import { obedienceRate } from "@/lib/obedience";
import path from "node:path";
import type { Cell, Matrix } from "../services/reports";
import type { NotesByKind } from "../services/reports";
import { BN_MONTHS, toBnDigits } from "@/lib/bn";
import { commentText } from "@/lib/report-comments";
import { LEDGER_LABEL, LEDGER_TITLE, LEVEL_LABEL, LEVEL_LABEL_POSSESSIVE, type OrgLevelKey } from "@/lib/org-levels";

/*
 * Printable report (A4 portrait; landscape when it has more than 12 programme columns)
 * modelled on the paper "কার্য বিবরণী":
 * title, branch / month / total lines, a table grouped by unit with a group
 * cell "নাম (n)", programme columns with a "প্রোগ্রামের তারিখঃ" and
 * "মোট উপস্থিতিঃ" row, and কর্মসূচি / পরামর্শসমূহ / সিদ্ধান্তসমূহ.
 * The same HTML is used for the in-app preview and for the PDF, so what you
 * preview is exactly what you download. All user text is HTML-escaped.
 */

const FONT_DIR = path.join(process.cwd(), "assets", "fonts");
let fontCss: string | null = null;
/**
 * Bangla: Kalpurush, embedded unmodified (SIL OFL 1.1, Reserved Font Name "Kalpurush"),
 * only for Bengali code points. English: Times New Roman where installed, otherwise the
 * metric-compatible Liberation Serif / Tinos (Times New Roman itself cannot be shipped).
 */
export function fonts(): string {
  if (fontCss) return fontCss;
  const BN = "U+0951-0952,U+0964-0965,U+0980-09FE,U+200C-200D,U+25CC";
  const data = readFileSync(path.join(FONT_DIR, "Kalpurush.ttf")).toString("base64");
  fontCss = `@font-face{font-family:"Kalpurush";font-weight:400 700;font-style:normal;src:url(data:font/ttf;base64,${data}) format("truetype");size-adjust:110%;unicode-range:${BN};}`;
  return fontCss;
}

export const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Status cells are drawn with CSS (no font needed): ✓ উপস্থিত, ✓• লেট, ◐ ছুটি, ⊖ অনুপস্থিত. */
export const CELL_TEXT: Record<string, string> = { PRESENT: "", LATE: "", LEAVE: "", ABSENT: "", U: "·", F: "", NA: "—" };
/** Accessible names for the signs (title attribute, also read by the preview tests). */
const CELL_TITLE: Record<string, string> = { PRESENT: "উপস্থিত", LATE: "লেট", LEAVE: "ছুটি", ABSENT: "অনুপস্থিত" };
const CELL_CLASS: Record<string, string> = { PRESENT: "p", LATE: "l", LEAVE: "v", ABSENT: "a", U: "u", F: "f", NA: "na" };
const cellKey = (c: Cell) => (c === null ? "NA" : c);

/** Per-person totals after the programme columns ("মোট প্রোগ্রাম" = programmes that applied to the person). */
export const TOTAL_HEADS = ["মোট প্রোগ্রাম", "উপস্থিত", "লেট", "ছুটি", "অনুপস্থিত", "আনুগত্যের হার"];

const rateText = (t: { present: number; leave: number; absent: number }) => {
  const r = obedienceRate(t);
  return r === null ? "—" : `${toBnDigits(r)}%`;
};

export type GroupLevel = OrgLevelKey | "" | "ALL";

export function groupRows(m: Matrix, level: GroupLevel) {
  const byId = new Map(m.units.map((u) => [u.id, u]));
  const order = new Map(m.units.map((u, i) => [u.id, i]));
  const keyOf = (unitId: string) => {
    if (level === "ALL") return "ALL";
    if (!level) return unitId;
    let cur = byId.get(unitId);
    while (cur) {
      if (cur.level === level) return cur.id;
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return unitId;
  };
  const groups = new Map<string, Matrix["rows"]>();
  for (const r of m.rows) {
    const k = keyOf(r.unitId);
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (order.get(a) ?? -1) - (order.get(b) ?? -1))
    .map(([k, rows]) => ({ key: k, label: k === "ALL" ? "সকল" : (byId.get(k)?.name ?? "—"), rows }));
}

export function monthsLabel(m: Matrix) {
  return m.periods.map((p) => `${BN_MONTHS[p.month - 1]}${m.periods.some((q) => q.year !== p.year) ? ` ${toBnDigits(p.year)}` : ""}`).join(", ");
}

export function yearsLabel(m: Matrix) {
  return [...new Set(m.periods.map((p) => p.year))].map((y) => toBnDigits(y)).join("–");
}

const dm = (iso: string) => toBnDigits(`${iso.slice(8)}/${iso.slice(5, 7)}`);

/**
 * Programme columns per printed table on A4 portrait; wider reports are split into
 * consecutive tables. The last table also carries the totals and মন্তব্য, so it
 * holds fewer programme columns.
 */
export const COLS_PER_TABLE = 12;
export const COLS_IN_LAST_TABLE = 5;
/** On A4 landscape (reports with more than COLS_PER_TABLE programme columns). */
export const COLS_PER_TABLE_LANDSCAPE = 20;
export const COLS_IN_LAST_TABLE_LANDSCAPE = 13;

/** Large reports (more than 12 programme columns) are printed on A4 landscape. */
export const isLandscape = (programmeColumns: number) => programmeColumns > COLS_PER_TABLE;

/** Splits n programme columns into tables (sizes ≤ per-table limit; the last, with the totals, smaller). */
export function columnChunks(n: number): number[][] {
  const per = isLandscape(n) ? COLS_PER_TABLE_LANDSCAPE : COLS_PER_TABLE;
  const lastMax = isLandscape(n) ? COLS_IN_LAST_TABLE_LANDSCAPE : COLS_IN_LAST_TABLE;
  if (n <= lastMax) return [Array.from({ length: n }, (_, i) => i)];
  const k = 1 + Math.ceil((n - lastMax) / per);
  const last = Math.max(Math.min(lastMax, Math.ceil(n / k)), n - (k - 1) * per);
  const rest = n - last;
  const sizes = Array.from({ length: k - 1 }, (_, i) => Math.floor(rest / (k - 1)) + (i < rest % (k - 1) ? 1 : 0));
  sizes.push(last);
  const out: number[][] = [];
  let at = 0;
  for (const size of sizes) {
    out.push(Array.from({ length: size }, (_, i) => at + i));
    at += size;
  }
  return out;
}

export function renderReportHtml(
  m: Matrix,
  // কর্মসূচি / পরামর্শ / সিদ্ধান্ত are not printed (only the attendance table); kept for callers.
  _notes: { year: number; month: number; notes: NotesByKind }[],
  opts: { groupLevel: GroupLevel; generatedAt: Date; kind: "monthly" | "multi" },
): string {
  const ledger = LEDGER_LABEL[m.ledger];
  const multi = m.periods.length > 1;
  const groups = groupRows(m, opts.groupLevel);
  const groupHeader = opts.groupLevel === "ALL" ? "" : opts.groupLevel ? LEVEL_LABEL[opts.groupLevel] : "ইউনিট";
  const hasGroupCol = opts.groupLevel !== "ALL";
  const chunks = columnChunks(m.sessions.length);

  const table = (cols: number[], isLast: boolean) => {
    const sessionCols = cols.map((i) => m.sessions[i]!);
    // A thick black line where a new month starts (multi-month reports).
    const ms = (k: number) => (k > 0 && (sessionCols[k]!.month !== sessionCols[k - 1]!.month || sessionCols[k]!.year !== sessionCols[k - 1]!.year) ? " ms" : "");
    // Month header row (multi-month): consecutive sessions of the same month share a cell.
    const monthCells: string[] = [];
    if (multi) {
      let j = 0;
      while (j < sessionCols.length) {
        const s = sessionCols[j]!;
        let n = 1;
        while (j + n < sessionCols.length && sessionCols[j + n]!.month === s.month && sessionCols[j + n]!.year === s.year) n++;
        monthCells.push(`<th colspan="${n}" class="month${ms(j)}">${BN_MONTHS[s.month - 1]} ${toBnDigits(s.year)}</th>`);
        j += n;
      }
    }
    const rs = multi ? 2 : 1;
    const totalsHead = isLast ? TOTAL_HEADS.map((h) => `<th rowspan="${rs}" class="tot">${h}</th>`).join("") + `<th rowspan="${rs}" class="cmt">মন্তব্য</th>` : "";
    const lead = `${hasGroupCol ? `<th rowspan="${multi ? 2 : 1}" class="grp">${esc(groupHeader)}</th>` : ""}<th rowspan="${multi ? 2 : 1}" class="name">${esc(ledger)}দের নাম</th>`;
    const head =
      (multi ? `<tr>${lead}${monthCells.join("")}${totalsHead}</tr><tr>` : `<tr>${lead}`) +
      sessionCols.map((s, k) => `<th class="prog${ms(k)}">${esc(s.programmeName)}${s.title ? `<div class="sub">${esc(s.title)}</div>` : ""}</th>`).join("") +
      (multi ? "" : totalsHead) +
      `</tr>`;
    const span = hasGroupCol ? 2 : 1;
    const totPad = isLast ? `<td colspan="${TOTAL_HEADS.length + 1}" class="blank"></td>` : "";
    const dateRow = `<tr class="meta-row"><td colspan="${span}" class="lbl">প্রোগ্রামের তারিখঃ</td>${sessionCols.map((s, k) => `<td class="c${ms(k)}">${dm(s.heldOn)}</td>`).join("")}${totPad}</tr>`;
    const totalRow = `<tr class="meta-row"><td colspan="${span}" class="lbl">মোট উপস্থিতিঃ</td>${cols
      .map((i, k) => (m.sessions[i]!.future ? `<td class="c${ms(k)}">—</td>` : `<td class="c${ms(k)}"><b>${toBnDigits(m.sessionTotals[i]!.present)}</b>/${toBnDigits(m.sessionTotals[i]!.total)}</td>`))
      .join("")}${totPad}</tr>`;
    let serial = 0;
    const body = groups
      .map((g) =>
        g.rows
          .map((r, k) => {
            serial++;
            const grp = hasGroupCol && k === 0 ? `<td rowspan="${g.rows.length}" class="grp">${esc(g.label)}<br><span class="cnt">(${toBnDigits(g.rows.length)})</span></td>` : "";
            const cells = cols.map((i, k) => {
              const key = cellKey(r.cells[i]!);
              return CELL_TITLE[key] ? `<td class="c ${CELL_CLASS[key]}${ms(k)}" title="${CELL_TITLE[key]}"></td>` : `<td class="c ${CELL_CLASS[key]}${ms(k)}">${CELL_TEXT[key]}</td>`;
            });
            const tots = isLast
              ? `<td class="c">${toBnDigits(r.totals.total)}</td><td class="c b">${toBnDigits(r.totals.present)}</td><td class="c">${toBnDigits(r.totals.late)}</td><td class="c">${toBnDigits(r.totals.leave)}</td><td class="c">${toBnDigits(r.totals.absent)}</td><td class="c b">${rateText(r.totals)}</td><td class="cmt">${esc(commentText(m.sessions, r.comments))}</td>`
              : "";
            return `<tr>${grp}<td class="name"><span class="sn">${toBnDigits(serial)}.</span> ${esc(r.name)}</td>${cells.join("")}${tots}</tr>`;
          })
          .join(""),
      )
      .join("");
    return `<table class="grid"><thead>${head}${dateRow}${totalRow}</thead><tbody>${body || `<tr><td colspan="99" class="c">কোনো ${esc(ledger)} নেই</td></tr>`}</tbody></table>`;
  };

  // Several months: no per-programme columns, only each person's totals for the period.
  const summaryTable = () => {
    let serial = 0;
    const body = groups
      .map((g) =>
        g.rows
          .map((r, k) => {
            serial++;
            const grp = hasGroupCol && k === 0 ? `<td rowspan="${g.rows.length}" class="grp">${esc(g.label)}<br><span class="cnt">(${toBnDigits(g.rows.length)})</span></td>` : "";
            return `<tr>${grp}<td class="name"><span class="sn">${toBnDigits(serial)}.</span> ${esc(r.name)}</td><td class="c">${toBnDigits(r.totals.total)}</td><td class="c b">${toBnDigits(r.totals.present)}</td><td class="c">${toBnDigits(r.totals.late)}</td><td class="c">${toBnDigits(r.totals.leave)}</td><td class="c">${toBnDigits(r.totals.absent)}</td><td class="c b">${rateText(r.totals)}</td></tr>`;
          })
          .join(""),
      )
      .join("");
    const head = `<tr>${hasGroupCol ? `<th class="grp">${esc(groupHeader)}</th>` : ""}<th class="name">${esc(ledger)}দের নাম</th>${TOTAL_HEADS.map((h) => `<th class="tot">${h}</th>`).join("")}</tr>`;
    return `<table class="grid totals-only" data-layout="summary"><thead>${head}</thead><tbody>${body || `<tr><td colspan="99" class="c">কোনো ${esc(ledger)} নেই</td></tr>`}</tbody></table>`;
  };

  const s = m.summary;
  const levelPos = LEVEL_LABEL_POSSESSIVE[m.scopeLevel];
  const filters = [m.programmeFilter ? `প্রোগ্রাম: ${esc(m.programmeFilter.name)}` : "", m.unitFilter ? `ইউনিট: ${esc(m.unitFilter.path)}` : ""].filter(Boolean).join(" · ");
  const stamp = new Intl.DateTimeFormat("bn-BD", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Dhaka" }).format(opts.generatedAt);

  return `<!doctype html><html lang="bn"><head><meta charset="utf-8"><title>${esc(LEDGER_TITLE[m.ledger])} কার্য বিবরণী</title>
<style>
${fonts()}
@page { size: A4 ${!multi && isLandscape(m.sessions.length) ? "landscape" : "portrait"}; margin: 10mm 9mm 12mm; }
* { box-sizing: border-box; }
html, body { margin: 0; font-family: "Times New Roman", "Liberation Serif", Tinos, "Kalpurush", serif; color: #111; font-size: 9.5pt; line-height: 1.35; }
body { padding: 6mm; background: #fff; }
@media print { body { padding: 0; } }
h1 { text-align: center; font-size: 17pt; margin: 0 0 6px; font-weight: 700; }
.meta { margin: 0 0 8px 1.2cm; font-size: 11pt; }
.meta p { margin: 1px 0; }
.filters { margin: 0 0 6px 1.2cm; font-size: 9pt; color: #444; }
table.grid { border-collapse: collapse; width: 100%; margin-bottom: 8px; page-break-inside: auto; }
.grid th, .grid td { border: 0.6pt solid #333; padding: 2px 4px; vertical-align: middle; }
.grid thead { display: table-header-group; }
/* rows are single-line; no per-row break rules (costly on thousands of rows) */
.grid th { font-weight: 600; font-size: 8.5pt; text-align: center; }
.grid th.prog { min-width: 36px; max-width: 70px; }
.grid th.tot { font-size: 8pt; min-width: 34px; max-width: 52px; }
.grid th.month { background: #f1f5f9; }
.grid th.ms, .grid td.ms { border-left: 2pt solid #000; }
.grid .sub { font-weight: 400; font-size: 7pt; color: #555; }
.grid td.name { white-space: nowrap; }
.grid th.name { min-width: 140px; }
.grid .grp { text-align: center; font-weight: 600; width: 80px; }
.grid .cnt { font-weight: 400; }
.grid .c { text-align: center; }
.grid .b { font-weight: 700; }
.grid .lbl { text-align: right; font-size: 8.5pt; }
.grid th.cmt { min-width: 90px; }
.grid td.cmt { font-size: 8pt; max-width: 200px; white-space: normal; overflow-wrap: anywhere; }
.grid .meta-row td { font-size: 8.5pt; }
.grid .blank { border-top: none; border-bottom: none; }
.sn { color: #555; }
.grid td.p::before, .grid td.l::before, .legend i.p { content: ""; display: inline-block; width: 4px; height: 8px; border: solid #047857; border-width: 0 2px 2px 0; transform: translateY(-1px) rotate(45deg); vertical-align: middle; }
.grid td.l::after, .legend i.dot { content: ""; display: inline-block; width: 4px; height: 4px; border-radius: 50%; background: #d97706; margin-left: 4px; vertical-align: middle; }
.grid td.a::before, .grid td.v::before, .legend i.a, .legend i.v { content: ""; display: inline-block; box-sizing: border-box; width: 10px; height: 10px; border-radius: 50%; vertical-align: middle; }
.grid td.a::before, .legend i.a { border: 1.5px solid #be123c; background: linear-gradient(#be123c, #be123c) center / 5px 1.5px no-repeat; }
.grid td.v::before, .legend i.v { border: 1.5px solid #0369a1; background: linear-gradient(90deg, transparent 50%, #0369a1 50%); }
.legend i { margin: 0 3px 0 2px; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.u { color: #94a3b8; } .na { color: #cbd5e1; } .f { color: #cbd5e1; }
.summary { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 9pt; margin: 6px 0; break-inside: avoid; }
.legend { font-size: 8.5pt; color: #333; margin: 4px 0; break-inside: avoid; }
.legend span { margin-right: 12px; }
.foot { font-size: 7.5pt; color: #777; margin-top: 6px; }
</style></head><body>
<h1>${esc(LEDGER_TITLE[m.ledger])} কার্য বিবরণী- ${yearsLabel(m)}</h1>
<div class="meta">
<p>${esc(levelPos)} নামঃ ${esc(m.accountName)}</p>
<p>মাসের নামঃ ${esc(monthsLabel(m))}</p>
<p>মোট ${esc(ledger)} সংখ্যাঃ ${toBnDigits(s.workforce)} জন</p>
</div>
${filters ? `<div class="filters">${filters}</div>` : ""}
<div class="tables">${multi ? summaryTable() : chunks.map((c, i) => table(c, i === chunks.length - 1)).join("")}</div>
<div class="summary">
<span>মোট প্রোগ্রাম: <b>${toBnDigits(s.sessions)}</b></span>
<span>উপস্থিত (লেটসহ): <b>${toBnDigits(s.present)}</b></span>
<span>লেট: <b>${toBnDigits(s.late)}</b></span>
<span>ছুটি: <b>${toBnDigits(s.leave)}</b></span>
<span>ছুটি ছাড়া অনুপস্থিত: <b>${toBnDigits(s.absent)}</b></span>
<span>এখনো নেওয়া হয়নি: <b>${toBnDigits(s.unmarked)}</b></span>
<span>মোট প্রযোজ্য: <b>${toBnDigits(s.total)}</b></span>
<span>প্রযোজ্য নয়: <b>${toBnDigits(s.notApplicable)}</b></span>
</div>
<div class="legend"><b>সংকেত:</b> <span><i class="p"></i> উপস্থিত</span><span><i class="p"></i><i class="dot"></i> দেরিতে উপস্থিত (উপস্থিতের মধ্যে গণ্য)</span><span><i class="v"></i> ছুটিতে</span><span><i class="a"></i> ছুটি ছাড়া অনুপস্থিত</span><span>· = এখনো নেওয়া হয়নি</span><span>— = প্রযোজ্য নয় (শপথের আগে/অন্য ইউনিটে)</span></div>
<div class="foot">প্রস্তুত: ${esc(stamp)} · অফিস লেজার</div>
</body></html>`;
}
