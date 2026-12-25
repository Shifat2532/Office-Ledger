import ExcelJS from "exceljs";
import { formatDMY } from "@/lib/dates";
import { obedienceRate } from "@/lib/obedience";
import type { Matrix, NotesByKind } from "../services/reports";
import { groupRows, monthsLabel, type GroupLevel } from "./html";
import { BN_MONTHS } from "@/lib/bn";
import { commentText } from "@/lib/report-comments";
import { LEDGER_LABEL, LEDGER_TITLE, LEVEL_LABEL, LEVEL_LABEL_POSSESSIVE } from "@/lib/org-levels";

/*
 * Excel version of the report: one formatted sheet with frozen header rows and
 * an AutoFilter (filter by unit, name, any programme column or totals), plus a
 * summary sheet, the notes and a legend. Numbers stay numeric so users can sort
 * and sum in Excel.
 */

/** Signs instead of letters: ✓ উপস্থিত, ✓• লেট, ◐ ছুটি, ⊖ অনুপস্থিত (coloured by conditional formatting). */
const SIGN_COLOR: Record<string, string> = { "✓": "FF047857", "✓•": "FFB45309", "◐": "FF0369A1", "⊖": "FFBE123C", "·": "FF94A3B8" };
const TEXT: Record<string, string> = { PRESENT: "✓", LATE: "✓•", LEAVE: "◐", ABSENT: "⊖", U: "·", F: "", NA: "—" };
const thin = { style: "thin" as const, color: { argb: "FF94A3B8" } };
const border = { top: thin, left: thin, bottom: thin, right: thin };
// Bangla text in Kalpurush (the user's choice); Excel substitutes a Bangla font if it is not installed.
const FONT = "Kalpurush";

export async function renderReportXlsx(
  m: Matrix,
  notes: { year: number; month: number; notes: NotesByKind }[],
  opts: { groupLevel: GroupLevel; generatedAt: Date },
): Promise<Buffer> {
  const ledger = LEDGER_LABEL[m.ledger];
  const multi = m.periods.length > 1;
  const wb = new ExcelJS.Workbook();
  wb.creator = "Office Ledger";
  wb.created = opts.generatedAt;

  // ---------------- main sheet
  const ws = wb.addWorksheet("রিপোর্ট", { pageSetup: { orientation: "landscape", paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  const groupHeader = opts.groupLevel === "ALL" ? "ইউনিট" : opts.groupLevel ? LEVEL_LABEL[opts.groupLevel] : "ইউনিট";
  const fixed = ["ক্রম", groupHeader, `${ledger}দের নাম`];
  const tail = ["মোট প্রোগ্রাম", "উপস্থিত (লেটসহ)", "লেট", "ছুটি", "অনুপস্থিত", "আনুগত্যের হার", "মন্তব্য"];
  const nCols = fixed.length + m.sessions.length + tail.length;

  ws.addRow([`${LEDGER_TITLE[m.ledger]} কার্য বিবরণী — ${monthsLabel(m)}`]).font = { name: FONT, bold: true, size: 14 };
  ws.addRow([`${LEVEL_LABEL_POSSESSIVE[m.scopeLevel]} নামঃ ${m.accountName}`, "", "", "", `মোট ${ledger} সংখ্যাঃ ${m.summary.workforce} জন`]);
  const filt = [m.programmeFilter ? `প্রোগ্রাম: ${m.programmeFilter.name}` : "", m.unitFilter ? `ইউনিট: ${m.unitFilter.path}` : ""].filter(Boolean).join(" · ");
  ws.addRow([filt || " "]);
  ws.mergeCells(1, 1, 1, Math.max(nCols, 6));

  const headerRows: (string | null)[][] = [];
  if (multi) headerRows.push(["", "", "", "মাস", ...m.sessions.map((s) => `${BN_MONTHS[s.month - 1]} ${s.year}`), ...tail.map(() => "")]);
  headerRows.push(["", "", "", "প্রোগ্রাম", ...m.sessions.map((s) => s.programmeName + (s.title ? ` (${s.title})` : "")), ...tail.map(() => "")]);
  headerRows.push(["", "", "", "প্রোগ্রামের তারিখ", ...m.sessions.map((s) => formatDMY(s.heldOn)), ...tail.map(() => "")]);
  headerRows.push(["", "", "", "মোট উপস্থিতি", ...m.sessionTotals.map((t, i) => (m.sessions[i]!.future ? "—" : `${t.present}/${t.total}`)), ...tail.map(() => "")]);
  headerRows.push([...fixed, ...m.sessions.map((s) => `${s.programmeName} ${s.heldOn.slice(8)}/${s.heldOn.slice(5, 7)}`), ...tail]);
  const firstHeader = ws.rowCount + 1;
  for (const h of headerRows) {
    const row = ws.addRow(h);
    row.font = { name: FONT, bold: true, size: 10 };
    row.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    row.eachCell((c) => {
      c.border = border;
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } };
    });
  }
  const filterRow = ws.rowCount;
  ws.getRow(filterRow).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF047857" } };
  ws.getRow(filterRow).eachCell((c) => {
    c.font = { name: FONT, bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF047857" } };
  });
  ws.getRow(filterRow).height = 34;

  // One shared style object per cell kind (instead of new objects per cell), and
  // status colours via conditional formatting on the session block (instead of a
  // fill on each of up to ~500k cells). Same look, a fraction of the work.
  const textStyle: Partial<ExcelJS.Style> = { font: { name: FONT, size: 10 }, border };
  const centerStyle: Partial<ExcelJS.Style> = { font: { name: FONT, size: 10 }, border, alignment: { horizontal: "center" } };
  const rateStyle: Partial<ExcelJS.Style> = { font: { name: FONT, size: 10, bold: true }, border, alignment: { horizontal: "center" }, numFmt: "0%" };
  const noteStyle: Partial<ExcelJS.Style> = { font: { name: FONT, size: 10 }, border, alignment: { wrapText: true, vertical: "top" } };
  const firstDataRow = ws.rowCount + 1;
  let serial = 0;
  for (const g of groupRows(m, opts.groupLevel)) {
    for (const r of g.rows) {
      serial++;
      const cells = r.cells.map((c) => TEXT[c === null ? "NA" : c]);
      const rate = obedienceRate(r.totals);
      const row = ws.addRow([serial, g.label, r.name, ...cells, r.totals.total, r.totals.present, r.totals.late, r.totals.leave, r.totals.absent, rate === null ? "—" : rate / 100, commentText(m.sessions, r.comments)]);
      for (let col = 1; col <= nCols; col++) row.getCell(col).style = col === nCols ? noteStyle : col === nCols - 1 ? rateStyle : col > fixed.length ? centerStyle : textStyle;
    }
  }
  const lastDataRow = ws.rowCount;
  // A thick black line where a new month starts (multi-month reports).
  if (multi) {
    const sepBorder = { ...border, left: { style: "medium" as const, color: { argb: "FF000000" } } };
    m.sessions.forEach((s, i) => {
      const prev = m.sessions[i - 1];
      if (!prev || (prev.month === s.month && prev.year === s.year)) return;
      const col = fixed.length + 1 + i;
      for (let r = firstHeader; r <= lastDataRow; r++) {
        const c = ws.getRow(r).getCell(col);
        c.style = { ...c.style, border: sepBorder };
      }
    });
  }
  if (m.sessions.length && lastDataRow >= firstDataRow) {
    const from = ws.getColumn(fixed.length + 1).letter;
    const to = ws.getColumn(fixed.length + m.sessions.length).letter;
    ws.addConditionalFormatting({
      ref: `${from}${firstDataRow}:${to}${lastDataRow}`,
      rules: Object.entries(SIGN_COLOR).map(([text, argb], i) => ({
        type: "cellIs" as const,
        operator: "equal" as const,
        priority: i + 1,
        formulae: [`"${text}"`],
        style: { font: { bold: true, color: { argb } } },
      })),
    });
  }
  ws.autoFilter = { from: { row: filterRow, column: 1 }, to: { row: Math.max(filterRow, ws.rowCount), column: nCols } };
  ws.views = [{ state: "frozen", xSplit: fixed.length, ySplit: filterRow }];
  ws.getColumn(1).width = 6;
  ws.getColumn(2).width = 16;
  ws.getColumn(3).width = 28;
  for (let i = 0; i < m.sessions.length; i++) ws.getColumn(fixed.length + 1 + i).width = 11;
  for (let i = 0; i < tail.length; i++) ws.getColumn(fixed.length + m.sessions.length + 1 + i).width = 11;
  ws.getColumn(nCols).width = 40;

  // ---------------- summary sheet
  const sum = wb.addWorksheet("সারসংক্ষেপ");
  sum.columns = [
    { header: "বিষয়", key: "k", width: 30 },
    { header: "সংখ্যা", key: "v", width: 14 },
  ];
  const s = m.summary;
  const items: [string, number][] = [
    [`মোট ${ledger}`, s.workforce],
    ["মোট প্রোগ্রাম (সেশন)", s.sessions],
    ["উপস্থিত (লেটসহ)", s.present],
    ["লেট", s.late],
    ["ছুটি", s.leave],
    ["ছুটি ছাড়া অনুপস্থিত", s.absent],
    ["এখনো নেওয়া হয়নি", s.unmarked],
    ["মোট প্রযোজ্য উপস্থিতি-ঘর", s.total],
    ["প্রযোজ্য নয়", s.notApplicable],
  ];
  for (const [k, v] of items) sum.addRow({ k, v });
  sum.addRow({});
  const hdr = sum.addRow(["মাস", "প্রোগ্রাম", "তারিখ", "ইউনিট", "উপস্থিত", "লেট", "ছুটি", "অনুপস্থিত", "বাকি", "মোট"]);
  hdr.font = { bold: true };
  m.sessions.forEach((x, i) => {
    const t = m.sessionTotals[i]!;
    sum.addRow([`${BN_MONTHS[x.month - 1]} ${x.year}`, x.programmeName, formatDMY(x.heldOn), x.unitName, t.present, t.late, t.leave, t.absent, t.unmarked, t.total]);
  });
  sum.getRow(1).font = { bold: true };
  [3, 4, 5].forEach((c) => (sum.getColumn(c).width = 16));
  sum.eachRow((r) => (r.font = { name: FONT, ...(r.font ?? {}) }));

  // ---------------- notes sheet
  const ns = wb.addWorksheet("কর্মসূচি-পরামর্শ-সিদ্ধান্ত");
  ns.columns = [
    { header: "মাস", key: "m", width: 16 },
    { header: "প্রোগ্রাম", key: "p", width: 28 },
    { header: "ধরন", key: "k", width: 16 },
    { header: "ক্রম", key: "n", width: 6 },
    { header: "বিবরণ", key: "c", width: 90 },
  ];
  const kindLabel = { KORMOSUCHI: "কর্মসূচি", PORAMORSHO: "পরামর্শ", SIDDHANTO: "সিদ্ধান্ত" } as const;
  for (const n of notes)
    for (const k of ["KORMOSUCHI", "PORAMORSHO", "SIDDHANTO"] as const)
      n.notes[k].forEach((x, i) => ns.addRow({ m: `${BN_MONTHS[n.month - 1]} ${n.year}`, p: x.source ?? "", k: kindLabel[k], n: i + 1, c: x.content }));
  ns.getRow(1).font = { bold: true };

  // ---------------- legend
  const lg = wb.addWorksheet("সংকেত");
  lg.columns = [
    { header: "সংকেত", key: "s", width: 10 },
    { header: "অর্থ", key: "m", width: 50 },
  ];
  for (const [sym, mean] of [
    ["✓", "উপস্থিত"],
    ["✓•", "দেরিতে উপস্থিত (উপস্থিতের মধ্যে গণ্য, আলাদাও দেখানো)"],
    ["◐", "ছুটিতে"],
    ["⊖", "ছুটি ছাড়া অনুপস্থিত"],
    ["·", "এখনো নেওয়া হয়নি (তালিকায় আছেন)"],
    ["—", "প্রযোজ্য নয় (শপথের আগে / অন্য ইউনিটে)"],
  ])
    lg.addRow({ s: sym, m: mean });
  lg.getRow(1).font = { bold: true };

  return Buffer.from(await wb.xlsx.writeBuffer());
}
