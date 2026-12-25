import { createHash } from "node:crypto";

/*
 * Browser "Print / Save as PDF" view of a report. It wraps the SAME HTML that the
 * preview and the server-side PDF use (renderReportHtml), so the data and layout are
 * identical; it only adds:
 *   - a toolbar (hidden when printing) with a print button and short instructions,
 *   - print CSS: keep background colours, and the same "Page n of N" footer as the
 *     server PDF where the browser supports CSS page-margin boxes (Chrome/Edge 131+),
 *   - one inline script (allowed by its hash in the CSP) that opens the print dialog
 *     once the embedded Bangla font has loaded, and on button click.
 * The user's browser renders and paginates the PDF, so no Chromium runs on the server.
 */

const PRINT_SCRIPT = `(function(){var b=document.getElementById("print-btn");function go(){window.print();}if(b)b.addEventListener("click",go);var f=document.fonts&&document.fonts.ready?document.fonts.ready:Promise.resolve();f.then(function(){setTimeout(go,300);});})();`;

export const PRINT_SCRIPT_HASH = `sha256-${createHash("sha256").update(PRINT_SCRIPT).digest("base64")}`;

/** CSP for the print document: only its own inline styles, data: fonts and the one hashed script. */
export const PRINT_CSP = `default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; script-src '${PRINT_SCRIPT_HASH}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

const PRINT_CSS = `<style>
html, body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
@page { @bottom-center { content: "Page " counter(page) " of " counter(pages); font-family: "Times New Roman", "Liberation Serif", serif; font-size: 8px; color: #555; } }
.print-toolbar { position: sticky; top: 0; z-index: 10; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin: -6mm -6mm 6mm; padding: 10px 16px; background: #f1f5f9; border-bottom: 1px solid #cbd5e1; font-size: 10.5pt; }
.print-toolbar button { font: inherit; font-weight: 700; padding: 8px 16px; border: 0; border-radius: 8px; background: #0f766e; color: #fff; cursor: pointer; }
.print-toolbar button:hover { background: #115e59; }
.print-toolbar p { margin: 0; color: #334155; font-size: 9.5pt; }
@media print { .print-toolbar { display: none !important; } }
</style>`;

const TOOLBAR = `<div class="print-toolbar" role="region" aria-label="প্রিন্ট">
<button type="button" id="print-btn">প্রিন্ট / PDF হিসেবে সেভ</button>
<p>প্রিন্ট উইন্ডোতে গন্তব্য (Destination) <b>"Save as PDF"</b> বাছাই করুন, বিন্যাস <b>@ORIENT@</b>, কাগজ <b>A4</b>; "Headers and footers" বন্ধ ও "Background graphics" চালু রাখুন।</p>
</div>`;

/** Turns the report document into the browser print view (content untouched). */
export function toPrintDocument(reportHtml: string): string {
  const withCss = reportHtml.replace("</head>", `${PRINT_CSS}</head>`);
  const orient = reportHtml.includes("size: A4 landscape") ? "Landscape (আড়াআড়ি)" : "Portrait (খাড়া)";
  const withBar = withCss.replace("<body>", `<body>\n${TOOLBAR.replace("@ORIENT@", orient)}`);
  return withBar.replace("</body>", `<script>${PRINT_SCRIPT}</script>\n</body>`);
}
