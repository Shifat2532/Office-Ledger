// Reporting (Phase 5) browser E2E. Usage: BASE_URL=http://localhost:3000 node e2e/reports.e2e.cjs
// Requires a running production server, Playwright/Chromium, and (optionally) poppler-utils for PDF checks.
const { chromium } = require('playwright');
const ExcelJS = require('exceljs');
const fs = require('fs');
const { execFileSync } = require('child_process');
const S = __dirname + '/.output/';

// Numbered-box list input (one item per box): replace its content with `text` (lines).
async function fillLines(page, tid, text) {
  const w = page.locator(`[data-testid="${tid}"]`);
  const items = w.locator(`[data-testid="${tid}-item"]`);
  while ((await items.count()) > 1) await w.locator('button[aria-label$="মুছুন"]').last().click();
  await items.first().fill('');
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (i) { await items.nth(i - 1).press('Enter'); await items.nth(i).waitFor(); }
    await items.nth(i).fill(lines[i]);
  }
}
fs.mkdirSync(S, { recursive: true });
const base = process.env.BASE_URL || 'http://localhost:3000';
const user = 'rp' + Date.now().toString(36);
const log = (...a) => console.log('•', ...a);
function assert(c, m) { if (!c) throw new Error('ASSERT: ' + m); log('ok', m); }
const MONTHS = ['জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর'];
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
const [Y, M, D] = today.split('-').map(Number);
const first = `${today.slice(0, 8)}01`;
const joined = `${M <= 2 ? Y - 1 : Y}-${String(((M + 9) % 12) + 1).padStart(2, '0')}-01`;
const poppler = (() => { try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const NAMES = ['আব্দুল্লাহ আল মাহমুদ', 'হাসানুল বান্না ইউসা', 'বিদ্যুৎ আলী', 'তানভীর আহমেদ অন্তর', 'নাফিস ফুয়াদ', 'মুশফিকুর রহমান হাসান', 'শেখ সাব্বির হোসেন', 'মুনতাসির হোসেন মুহিত', 'খালিদ সাইফুল্লাহ', 'ইসফার আহমেদ সানজিদ', 'মোঃ আমিমুল ইহসান', 'বদরুদ্দিন তাসনিম'];

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1366, height: 900 }, acceptDownloads: true });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && !/status of (409|400)/.test(m.text()) && errors.push(m.text()));
  const H = { headers: { origin: base } };

  // ---- data via API
  let r = await p.request.post(base + '/api/auth/signup', { ...H, data: {
    level: 'SHAKHA', rootName: 'রেডিয়্যান্ট একাডেমি', username: user, password: 'secret123', confirmPassword: 'secret123',
    children: [{ name: 'উত্তর থানা', children: [{ name: 'ইসিই' }, { name: 'মেকানিক্যাল' }] }, { name: 'দক্ষিণ থানা', children: [{ name: 'সিভিল' }] }] } });
  assert(r.status() === 201, 'account created');
  const units = (await (await p.request.get(base + '/api/ledgers/sathi/units')).json()).units;
  const unit = (n) => units.find((u) => u.name === n).id;
  const place = ['রেডিয়্যান্ট একাডেমি', 'ইসিই', 'ইসিই', 'ইসিই', 'মেকানিক্যাল', 'মেকানিক্যাল', 'সিভিল', 'সিভিল', 'সিভিল', 'ইসিই', 'মেকানিক্যাল', 'সিভিল'];
  const rows = NAMES.map((name, i) => ({ orgUnitId: unit(place[i]), name, joiningDate: i === 11 ? today : joined }));
  r = await p.request.post(base + '/api/ledgers/sathi/members/bulk', { ...H, data: { rows } });
  assert(r.status() === 201, `${NAMES.length} members created`);
  const prog = await (await p.request.post(base + '/api/ledgers/sathi/programmes', { ...H, data: { name: 'সাথী বৈঠক' } })).json();
  const quran = await (await p.request.post(base + '/api/ledgers/sathi/programmes', { ...H, data: { name: 'কুরআন ক্লাস' } })).json();
  const s1 = await (await p.request.post(base + '/api/ledgers/sathi/sessions', { ...H, data: { programmeId: prog.id, heldOn: D > 1 ? first : today } })).json();
  const s2 = await (await p.request.post(base + '/api/ledgers/sathi/sessions', { ...H, data: { programmeId: quran.id, heldOn: today, orgUnitId: unit('উত্তর থানা') } })).json();
  const st = ['PRESENT', 'LATE', 'LEAVE', 'ABSENT'];
  for (const s of [s1, s2]) {
    const sheet = await (await p.request.get(base + `/api/sessions/${s.id}/sheet`)).json();
    const changes = sheet.rows.slice(0, sheet.rows.length - 1).map((row, i) => ({ memberId: row.memberId, status: st[i % 4], expectedVersion: null }));
    await p.request.post(base + `/api/sessions/${s.id}/attendance`, { ...H, data: { changes } });
  }

  // ---- monthly report
  await p.goto(base + '/ledger/sathi/monthly'); await p.waitForLoadState('networkidle');
  await p.waitForSelector('[data-testid=matrix]');
  const progHeaders = await p.locator('[data-testid=programme-header]').allTextContents();
  const dates = await p.locator('[data-testid=session-date]').allTextContents();
  assert(progHeaders.join('|').includes('সাথী বৈঠক') && progHeaders.join('|').includes('কুরআন ক্লাস'), 'programme names as column headers');
  assert(dates.length === 2 && dates.every((d) => /^[০-৯]{2}\/[০-৯]{2}$/.test(d)), 'separate programme date row');
  // A plain page: month picker, legend and the table only.
  const selects = await p.locator('main select').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  assert(JSON.stringify(selects) === JSON.stringify(['মাস দেখানোর বছর']), `report page: only the year selector, no programme/list/unit filters (${selects.join(', ')})`);
  assert((await p.locator('[data-label]').count()) === 0, 'report page: no summary boxes');
  assert(!(await p.locator('main').textContent()).includes('এক মাস বাছলে'), 'report page: no explanation line under the title');
  // Dashboard: the সাথী count equals the active সাথী in the ledger API.
  const activeSathi = (await (await p.request.get(base + '/api/ledgers/sathi/members?pageSize=1')).json()).total;
  await p.goto(base + '/dashboard');
  const dashSathi = await p.locator('[data-testid=workforce-SATHI] dd').textContent();
  assert(dashSathi === String(activeSathi).replace(/[0-9]/g, (d) => '০১২৩৪৫৬৭৮৯'[d]), `dashboard সাথী count matches the list (${dashSathi} / ${activeSathi})`);
  await p.goto(base + '/ledger/sathi/monthly'); await p.waitForSelector('[data-testid=matrix]');
  assert((await p.locator('[data-testid=report-meta]').textContent()).includes('প্রযোজ্য নয়'), 'not-applicable count shown separately from unmarked');

  // কর্মসূচি / পরামর্শ / সিদ্ধান্ত are written with the programme on the attendance page.
  // Saving there needs everyone marked: with people still unmarked it is refused, naming them.
  const s1Date = D > 1 ? first : today;
  await p.goto(base + `/ledger/sathi?programme=${prog.id}&date=${s1Date}`);
  await p.waitForSelector('[data-testid=take-notes]');
  await fillLines(p, 'take-note-KORMOSUCHI', 'মাসিক সাথী বৈঠক নিয়মিত আয়োজন\nসাপ্তাহিক কুরআন ক্লাস ও প্রশিক্ষণ');
  await fillLines(p, 'take-note-PORAMORSHO', 'সময়মতো উপস্থিত হতে হবে');
  await fillLines(p, 'take-note-SIDDHANTO', 'পরবর্তী বৈঠক মাসের প্রথম শুক্রবার');
  await p.click('[data-testid=take-save]');
  await p.waitForSelector('[data-testid=take-missing]');
  const missingText = await p.textContent('[data-testid=take-missing]');
  const unmarkedNames = await p.locator('[data-testid=take-row]').evaluateAll((rows) => rows.filter((r) => !r.querySelector('[role=radio][aria-checked=true]')).map((r) => r.querySelector('[data-testid=take-name]').textContent));
  assert(unmarkedNames.length > 0 && unmarkedNames.slice(0, 5).every((n) => missingText.includes(n)) && missingText.includes('বাকি'), `save refused while people are unmarked, naming them (${missingText})`);
  assert(await p.locator('[data-testid=take-save]').isEnabled(), 'nothing was saved (still unsaved)');
  const savedNotes = await (await p.request.get(base + `/api/ledgers/sathi/take?programmeId=${prog.id}&date=${s1Date}`)).json();
  assert(!JSON.stringify(savedNotes.notes).includes('সময়মতো উপস্থিত হতে হবে'), 'blocked save stored nothing');
  // The notes themselves (for the Excel file below), written through the same API.
  await p.request.post(base + '/api/ledgers/sathi/take', { headers: { origin: base }, data: { programmeId: prog.id, heldOn: s1Date, notes: { KORMOSUCHI: 'মাসিক সাথী বৈঠক নিয়মিত আয়োজন\nসাপ্তাহিক কুরআন ক্লাস ও প্রশিক্ষণ', PORAMORSHO: 'সময়মতো উপস্থিত হতে হবে', SIDDHANTO: 'পরবর্তী বৈঠক মাসের প্রথম শুক্রবার' } } });
  await p.goto(base + '/ledger/sathi/monthly'); await p.waitForSelector('[data-testid=matrix]');
  assert((await p.locator('[data-testid^=notes-]').count()) === 0 && !(await p.locator('main').textContent()).includes('সময়মতো উপস্থিত হতে হবে'), 'কর্মসূচি / পরামর্শ / সিদ্ধান্ত not shown on the report page (they stay in the PDF below)');
  assert((await p.locator('[data-testid=matrix] tbody tr').count()) === NAMES.length, 'whole ledger in the table');
  void unit;
  await p.screenshot({ path: S + 'p5-monthly.png', fullPage: true });

  // ---- preview → PDF
  await p.click('a:has-text("PDF প্রিভিউ")');
  await p.waitForURL('**/report-preview**');
  const frame = p.frameLocator('iframe[title="রিপোর্ট প্রিভিউ"]');
  await frame.locator('h1').waitFor();
  const h1 = await frame.locator('h1').textContent();
  assert(h1.startsWith('সাথী কার্য বিবরণী'), `preview shows the printable report (${h1})`);
  const body = await frame.locator('body').textContent();
  for (const s of ['শাখার নামঃ রেডিয়্যান্ট একাডেমি', `মাসের নামঃ ${MONTHS[M - 1]}`, 'প্রোগ্রামের তারিখঃ', 'মোট উপস্থিতিঃ', 'সিভিল']) {
    assert(body.includes(s), `preview contains "${s}"`);
  }
  assert(!body.includes('সাপ্তাহিক কুরআন ক্লাস ও প্রশিক্ষণ') && !body.includes('পরবর্তী বৈঠক মাসের প্রথম শুক্রবার') && !body.includes('কর্মসূচিঃ'), 'PDF preview: no কর্মসূচি / পরামর্শ / সিদ্ধান্ত');
  await p.waitForTimeout(500);
  await p.screenshot({ path: S + 'p5-preview.png' });
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('a:has-text("PDF ডাউনলোড")')]);
  const pdfPath = S + 'p5-monthly.pdf';
  await dl.saveAs(pdfPath);
  assert(fs.readFileSync(pdfPath).subarray(0, 5).toString() === '%PDF-', `PDF downloaded`);
  assert(/^sathi-monthly-report-\d{4}-\d{2}\.pdf$/.test(dl.suggestedFilename()), `PDF has a meaningful file name (${dl.suggestedFilename()})`);
  if (poppler) {
    const fonts = execFileSync('pdffonts', [pdfPath]).toString();
    assert(/Kalpurush/.test(fonts) && fonts.split('\n').filter((l) => l.includes('Kalpurush')).every((l) => / yes /.test(l)), 'Bangla font (Kalpurush) embedded in PDF');
    const text = execFileSync('pdftotext', [pdfPath, '-']).toString().replace(/\s+/g, '');
    for (const n of ['আব্দুল্লাহআলমাহমুদ', 'শেখসাব্বিরহোসেন', 'বদরুদ্দিনতাসনিম', 'মোঃআমিমুলইহসান']) assert(text.includes(n), `PDF text has correct Unicode for "${n}"`);
    execFileSync('pdftoppm', ['-png', '-r', '90', '-f', '1', '-l', '1', pdfPath, S + 'p5-monthly-pdf']);
  }

  // ---- Excel
  // The download shows it is working (spinner + toast) until the file arrives.
  await p.route('**/format=xlsx*', async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
  const xlDownload = p.waitForEvent('download');
  await p.click('a[href*="format=xlsx"]');
  await p.waitForSelector('a[href*="format=xlsx"][aria-busy=true] .animate-spin');
  assert((await p.locator('a[href*="format=xlsx"]').textContent()).includes('তৈরি হচ্ছে'), 'Excel button shows "তৈরি হচ্ছে…" with a spinner');
  assert(await p.locator('text=Excel তৈরি হচ্ছে').count() >= 1, 'a "তৈরি হচ্ছে" message is shown while waiting');
  await p.screenshot({ path: S + 'p5-downloading.png' });
  const xl = await xlDownload;
  await p.waitForSelector('a[href*="format=xlsx"][aria-busy=false]');
  await p.unroute('**/format=xlsx*');
  const xlPath = S + 'p5-monthly.xlsx';
  await xl.saveAs(xlPath);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(xlPath);
  const ws = wb.getWorksheet('রিপোর্ট');
  assert(!!ws.autoFilter && ws.views[0].state === 'frozen', 'Excel has AutoFilter and frozen header');
  assert(wb.worksheets.map((w) => w.name).join('|') === 'রিপোর্ট|সারসংক্ষেপ|কর্মসূচি-পরামর্শ-সিদ্ধান্ত|সংকেত', 'Excel sheets: report, summary, notes, legend');
  const notesSheet = [];
  wb.getWorksheet('কর্মসূচি-পরামর্শ-সিদ্ধান্ত').eachRow((r) => notesSheet.push(r.values.join(' ')));
  assert(notesSheet.join(' ').includes('সময়মতো উপস্থিত হতে হবে'), 'Excel still has কর্মসূচি / পরামর্শ / সিদ্ধান্ত');

  // ---- multi-month report
  await p.goto(base + '/ledger/sathi/report'); await p.waitForLoadState('networkidle');
  await p.waitForSelector('[data-testid=matrix]');
  const pressed = await p.locator('[aria-label="মাস নির্বাচন"] button[aria-pressed=true]').count();
  assert(pressed === 1 && (await p.locator('h1').textContent()) === 'রিপোর্ট', 'one রিপোর্ট page, current month selected by default');
  // A second month makes it the combined multi-month report.
  await p.locator('[aria-label="মাস নির্বাচন"] button').nth(M === 1 ? 1 : M - 2).click();
  await p.waitForFunction(() => document.querySelectorAll('[aria-label="মাস নির্বাচন"] button[aria-pressed=true]').length === 2);
  await p.waitForSelector('[data-testid=month-header]');
  const mh = await p.locator('[data-testid=month-header]').allTextContents();
  assert(mh.some((x) => x.includes(MONTHS[M - 1])), `month header row identifies each session's month (${mh.join(', ')})`);
  await p.locator('[aria-label="মাস নির্বাচন"] button', { hasText: MONTHS[M - 1] }).click(); // deselect current month
  await p.waitForSelector('text=নির্বাচিত সময়ে কোনো সেশন নেই');
  await p.locator('[aria-label="মাস নির্বাচন"] button', { hasText: MONTHS[M - 1] }).click();
  await p.waitForSelector('[data-testid=matrix]');
  await p.screenshot({ path: S + 'p5-multi.png', fullPage: true });
  // আনুগত্যের হার on the report page: (present + leave) / programmes.
  assert(await p.locator('[data-testid=matrix] th', { hasText: 'আনুগত্যের হার' }).count() === 1, 'report page has an আনুগত্যের হার column');
  const rates = await p.locator('[data-testid=row-rate]').allTextContents();
  assert(rates.length > 0 && rates.every((x) => /^[০-৯]+%$|^—$/.test(x.trim())), `rates shown as percentages (${rates.slice(0, 4).join(', ')})`);
  // A download at the end of every row: that person's own report.
  const personLinks = p.locator('[data-testid=person-report]');
  assert(await personLinks.count() === rates.length && await p.locator('[data-testid=matrix] th', { hasText: 'রিপোর্ট' }).count() === 1, `every row has a personal-report download (${await personLinks.count()})`);
  const firstName = (await p.locator('[data-testid=matrix] tbody tr').first().locator('td').nth(1).textContent()).replace(/^[০-৯]+\.\s*/, '').trim();
  const [pdl] = await Promise.all([p.waitForEvent('download'), personLinks.first().click()]);
  await pdl.saveAs(S + 'p5-person.pdf');
  assert(fs.readFileSync(S + 'p5-person.pdf').subarray(0, 5).toString() === '%PDF-' && /person-report/.test(pdl.suggestedFilename()), `personal report PDF downloaded (${pdl.suggestedFilename()})`);
  if (poppler) {
    const t = execFileSync('pdftotext', [S + 'p5-person.pdf', '-']).toString().replace(/\s+/g, '');
    assert(t.includes(firstName.replace(/\s+/g, '')) && t.includes('আনুগত্যেরহার') && t.includes('ব্যক্তিগতরিপোর্ট') && t.includes('মাসভিত্তিকহিসাব'), `personal PDF: name (${firstName}), আনুগত্যের হার, month-wise totals`);
    execFileSync('pdftoppm', ['-png', '-r', '90', '-f', '1', '-l', '1', S + 'p5-person.pdf', S + 'p5-person-pdf']);
  }
  await p.click('a:has-text("PDF প্রিভিউ")');
  const fr = p.frameLocator('iframe[title="রিপোর্ট প্রিভিউ"]');
  await fr.locator('table.grid').first().waitFor();
  assert(await fr.locator('table[data-layout=summary]').count() === 1 && await fr.locator('th.prog').count() === 0 && await fr.locator('th.month').count() === 0, 'several months: PDF shows only totals per person, no month-wise programme columns');
  const heads = (await fr.locator('table[data-layout=summary] th').allTextContents()).join('|');
  assert(heads.endsWith('মোট প্রোগ্রাম|উপস্থিত|লেট|ছুটি|অনুপস্থিত|আনুগত্যের হার'), `columns after the name (${heads})`);
  await p.screenshot({ path: S + 'p5-multi-preview.png' });
  const [dl2] = await Promise.all([p.waitForEvent('download'), p.click('a:has-text("PDF ডাউনলোড")')]);
  await dl2.saveAs(S + 'p5-multi.pdf');
  assert(fs.readFileSync(S + 'p5-multi.pdf').subarray(0, 5).toString() === '%PDF-', 'multi-month PDF downloaded');
  if (poppler) {
    const t = execFileSync('pdftotext', [S + 'p5-multi.pdf', '-']).toString().replace(/\s+/g, '');
    assert(t.includes('আনুগত্যেরহার') && !t.includes('প্রোগ্রামেরতারিখ'), 'multi-month PDF: আনুগত্যের হার, no programme dates');
    execFileSync('pdftoppm', ['-png', '-r', '90', '-f', '1', '-l', '1', S + 'p5-multi.pdf', S + 'p5-multi-pdf']);
  }

  // ---- mobile
  const m = await b.newContext({ viewport: { width: 390, height: 844 } });
  await m.addCookies(await ctx.cookies());
  const mp = await m.newPage();
  mp.on('pageerror', (e) => errors.push('mobile: ' + e.message));
  for (const [path, wait, name] of [
    ['/ledger/sathi/monthly', '[data-testid=matrix]', 'p5-m-monthly'],
    ['/ledger/sathi/multi-month', '[data-testid=matrix]', 'p5-m-multi'],
    [`/ledger/sathi/report-preview?kind=monthly&year=${Y}&month=${M}`, 'iframe', 'p5-m-preview'],
  ]) {
    await mp.goto(base + path); await mp.waitForSelector(wait);
    await mp.waitForTimeout(400);
    const sw = await mp.evaluate(() => document.documentElement.scrollWidth);
    assert(sw <= 390, `mobile ${path.split('?')[0]} no page-level horizontal scroll (${sw})`);
    await mp.screenshot({ path: S + name + '.png', fullPage: true });
  }

  console.log('console/page errors:', errors);
  await b.close();
  if (errors.length) process.exit(2);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
