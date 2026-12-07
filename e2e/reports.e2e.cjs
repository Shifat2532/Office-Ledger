// Reporting (Phase 5) browser E2E. Usage: BASE_URL=http://localhost:3000 node e2e/reports.e2e.cjs
// Requires a running production server, Playwright/Chromium, and (optionally) poppler-utils for PDF checks.
const { chromium } = require('playwright');
const ExcelJS = require('exceljs');
const fs = require('fs');
const { execFileSync } = require('child_process');
const S = __dirname + '/.output/';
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
  const card = async (l) => (await p.locator(`[data-label="${l}"]`).textContent());
  log('summary present/late/unmarked:', await card('উপস্থিত (লেটসহ)'), await card('লেট'), await card('এখনো নেওয়া হয়নি'));
  // Dashboard shows the same current-month numbers as the monthly report.
  const rep = { present: await card('উপস্থিত (লেটসহ)'), late: await card('লেট'), leave: await card('ছুটি'), absent: await card('ছুটি ছাড়া অনুপস্থিত') };
  await p.goto(base + '/dashboard');
  const sathi = p.locator('a[href="/ledger/sathi/members"] [data-testid=month-attendance]');
  const dv = async (l) => (await sathi.locator(`[data-label="${l}"] dd`).textContent());
  const dash = { present: await dv('উপস্থিত (লেটসহ)'), late: await dv('লেট'), leave: await dv('ছুটি'), absent: await dv('অনুপস্থিত') };
  assert(JSON.stringify(dash) === JSON.stringify(rep), `dashboard attendance summary matches the monthly report ${JSON.stringify(dash)}`);
  await p.goto(base + '/ledger/sathi/monthly'); await p.waitForSelector('[data-testid=matrix]');
  assert((await p.locator('[data-testid=report-meta]').textContent()).includes('প্রযোজ্য নয়'), 'not-applicable count shown separately from unmarked');

  // notes: add / edit / delete
  const addNote = async (kind, text) => {
    await p.fill(`[data-testid=notes-${kind}] input[aria-label^="নতুন"]`, text);
    await p.click(`[data-testid=notes-${kind}] button[aria-label$="যুক্ত করুন"]`);
    await p.waitForSelector(`[data-testid=notes-${kind}] li:has-text("${text}")`);
  };
  await addNote('KORMOSUCHI', 'মাসিক সাথী বৈঠক নিয়মিত আয়োজন');
  await addNote('KORMOSUCHI', 'সাপ্তাহিক কুরআন ক্লাস');
  await addNote('PORAMORSHO', 'সময়মতো উপস্থিত হতে হবে');
  await addNote('SIDDHANTO', 'পরবর্তী বৈঠক মাসের প্রথম শুক্রবার');
  await p.click('[data-testid=notes-KORMOSUCHI] button[aria-label="কর্মসূচি 2 সম্পাদনা"]');
  await p.fill('[data-testid=notes-KORMOSUCHI] input[aria-label="কর্মসূচি সম্পাদনা"]', 'সাপ্তাহিক কুরআন ক্লাস ও প্রশিক্ষণ');
  await p.click('[data-testid=notes-KORMOSUCHI] button[aria-label="সংরক্ষণ"]');
  await p.waitForSelector('[data-testid=notes-KORMOSUCHI] li:has-text("সাপ্তাহিক কুরআন ক্লাস ও প্রশিক্ষণ")');
  await addNote('PORAMORSHO', 'মুছে ফেলার জন্য');
  p.once('dialog', (d) => d.accept());
  await p.click('[data-testid=notes-PORAMORSHO] button[aria-label="পরামর্শসমূহ 2 মুছুন"]');
  await p.waitForSelector('[data-testid=notes-PORAMORSHO] li:has-text("মুছে ফেলার জন্য")', { state: 'detached' });
  log('ok notes add / edit / delete');

  // Regression: a note typed right after changing the list type must not be lost while the
  // report reloads (the editor used to unmount and remount). The report API is slowed down.
  await p.route(/\/reports\/monthly\?/, async (r) => { await new Promise((x) => setTimeout(x, 600)); await r.continue().catch(() => {}); });
  await p.selectOption('select[aria-label="তালিকার ধরন"]', 'THANA');
  const raceText = 'ফিল্টার বদলের সময় লেখা নোট';
  await p.fill('[data-testid=notes-PORAMORSHO] input[aria-label^="নতুন"]', raceText);
  await p.waitForSelector('td:has-text("উত্তর থানা")');
  await p.click('[data-testid=notes-PORAMORSHO] button[aria-label$="যুক্ত করুন"]');
  await p.waitForSelector(`[data-testid=notes-PORAMORSHO] li:has-text("${raceText}")`, { timeout: 10_000 });
  await p.unroute(/\/reports\/monthly\?/);
  log('ok note typed during a report reload is kept and saved');
  p.once('dialog', (d) => d.accept());
  await p.click(`[data-testid=notes-PORAMORSHO] li:has-text("${raceText}") button[aria-label$="মুছুন"]`);
  await p.waitForSelector(`[data-testid=notes-PORAMORSHO] li:has-text("${raceText}")`, { state: 'detached' });
  await p.selectOption('select[aria-label="তালিকার ধরন"]', '');
  await p.waitForSelector('[data-testid=matrix]');

  // filters
  await p.selectOption('select[aria-label="তালিকার ধরন"]', 'THANA');
  await p.waitForSelector('td:has-text("উত্তর থানা")');
  await p.selectOption('select[aria-label="ইউনিট ফিল্টার"]', unit('সিভিল'));
  await p.waitForFunction(() => document.querySelectorAll('[data-testid=matrix] tbody tr').length === 4);
  log('ok unit filter (সিভিল: 4 people)');
  await p.selectOption('select[aria-label="ইউনিট ফিল্টার"]', '');
  await p.waitForFunction((n) => document.querySelectorAll('[data-testid=matrix] tbody tr').length === n, NAMES.length);
  await p.screenshot({ path: S + 'p5-monthly.png', fullPage: true });

  // ---- preview → PDF
  await p.click('a:has-text("PDF প্রিভিউ")');
  await p.waitForURL('**/report-preview**');
  const frame = p.frameLocator('iframe[title="রিপোর্ট প্রিভিউ"]');
  await frame.locator('h1').waitFor();
  const h1 = await frame.locator('h1').textContent();
  assert(h1.startsWith('সাথী কার্য বিবরণী'), `preview shows the printable report (${h1})`);
  const body = await frame.locator('body').textContent();
  for (const s of ['শাখার নামঃ রেডিয়্যান্ট একাডেমি', `মাসের নামঃ ${MONTHS[M - 1]}`, 'প্রোগ্রামের তারিখঃ', 'মোট উপস্থিতিঃ', 'সাপ্তাহিক কুরআন ক্লাস ও প্রশিক্ষণ', 'পরবর্তী বৈঠক মাসের প্রথম শুক্রবার', 'উত্তর থানা']) {
    assert(body.includes(s), `preview contains "${s}"`);
  }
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
    for (const n of ['আব্দুল্লাহআলমাহমুদ', 'শেখসাব্বিরহোসেন', 'বদরুদ্দিনতাসনিম', 'মোঃআমিমুলইহসান', 'সাপ্তাহিককুরআনক্লাসওপ্রশিক্ষণ']) assert(text.includes(n), `PDF text has correct Unicode for "${n}"`);
    execFileSync('pdftoppm', ['-png', '-r', '90', '-f', '1', '-l', '1', pdfPath, S + 'p5-monthly-pdf']);
  }

  // ---- Excel
  const [xl] = await Promise.all([p.waitForEvent('download'), p.click('a[href*="format=xlsx"]')]);
  const xlPath = S + 'p5-monthly.xlsx';
  await xl.saveAs(xlPath);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(xlPath);
  const ws = wb.getWorksheet('রিপোর্ট');
  assert(!!ws.autoFilter && ws.views[0].state === 'frozen', 'Excel has AutoFilter and frozen header');
  assert(wb.worksheets.map((w) => w.name).join('|') === 'রিপোর্ট|সারসংক্ষেপ|কর্মসূচি-পরামর্শ-সিদ্ধান্ত|সংকেত', 'Excel sheets: report, summary, notes, legend');

  // ---- multi-month report
  await p.goto(base + '/ledger/sathi/multi-month'); await p.waitForLoadState('networkidle');
  await p.waitForSelector('[data-testid=matrix]');
  const pressed = await p.locator('[aria-label="মাস নির্বাচন"] button[aria-pressed=true]').count();
  assert(pressed >= 1, `default month selection (${pressed} months visible in this year)`);
  const mh = await p.locator('[data-testid=month-header]').allTextContents();
  assert(mh.some((x) => x.includes(MONTHS[M - 1])), `month header row identifies each session's month (${mh.join(', ')})`);
  await p.locator('[aria-label="মাস নির্বাচন"] button', { hasText: MONTHS[M - 1] }).click(); // deselect current month
  await p.waitForSelector('text=নির্বাচিত সময়ে কোনো সেশন নেই');
  await p.locator('[aria-label="মাস নির্বাচন"] button', { hasText: MONTHS[M - 1] }).click();
  await p.waitForSelector('[data-testid=matrix]');
  await p.screenshot({ path: S + 'p5-multi.png', fullPage: true });
  await p.click('a:has-text("PDF প্রিভিউ")');
  await p.frameLocator('iframe[title="রিপোর্ট প্রিভিউ"]').locator('table.grid').first().waitFor();
  const [dl2] = await Promise.all([p.waitForEvent('download'), p.click('a:has-text("PDF ডাউনলোড")')]);
  await dl2.saveAs(S + 'p5-multi.pdf');
  assert(fs.readFileSync(S + 'p5-multi.pdf').subarray(0, 5).toString() === '%PDF-', 'multi-month PDF downloaded');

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
