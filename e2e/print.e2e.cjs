// Browser "Print / Save as PDF" regression E2E. Usage: BASE_URL=http://localhost:3000 node e2e/print.e2e.cjs
// Requires a running production server (ALLOW_SIGNUP=true), Playwright/Chromium and poppler-utils.
// Checks: button placement, print view = preview data, print CSS (A4 portrait, toolbar hidden,
// repeated table header, page numbers, colours), Bangla font embedded in the browser-made PDF,
// CSP lets only the print script run, and a phone-width layout.
const { chromium } = require('playwright');
const fs = require('fs');
const { execFileSync } = require('child_process');
const S = __dirname + '/.output/';
fs.mkdirSync(S, { recursive: true });
const base = process.env.BASE_URL || 'http://localhost:3000';
const user = 'pr' + Date.now().toString(36);
const log = (...a) => console.log('•', ...a);
function assert(c, m) { if (!c) throw new Error('ASSERT: ' + m); log('ok', m); }
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
const [Y, M] = today.split('-').map(Number);
// Conjunct-heavy names (যুক্তাক্ষর), plus one with markup that must stay escaped.
const STEMS = ['শ্রীকান্ত ক্ষেত্রী', 'জ্যোৎস্না রহমান', 'মোঃ আব্দুল্লাহ্', 'সৌম্য স্বপ্ন', 'ঋদ্ধি দ্বৈপায়ন', 'ইন্দ্রজিৎ চক্রবর্তী', 'তাসনিম <b>'];
const norm = (t) => t.replace(/প্রস্তুত: [^\n]*/, 'প্রস্তুত: X').replace(/\s+/g, ' ').trim();

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1366, height: 900 } });
  // Count print-dialog requests instead of opening a real dialog.
  await ctx.addInitScript(() => { window.__prints = 0; window.print = () => { window.__prints++; }; });
  const p = await ctx.newPage();
  const errors = [];
  const watch = (pg) => {
    pg.on('pageerror', (e) => errors.push(e.message));
    pg.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  };
  watch(p);
  const H = { headers: { origin: base } };

  // ---- data via API: 70 people → several A4 pages
  let r = await p.request.post(base + '/api/auth/signup', { ...H, data: {
    level: 'SHAKHA', rootName: 'প্রিন্ট পরীক্ষা শাখা', username: user, password: 'secret123', confirmPassword: 'secret123',
    children: [{ name: 'উত্তর থানা', children: [{ name: 'ক্ষেত্র ওয়ার্ড' }] }] } });
  assert(r.status() === 201, 'account created');
  const units = (await (await p.request.get(base + '/api/ledgers/sathi/units')).json()).units;
  const ward = units.find((u) => u.name === 'ক্ষেত্র ওয়ার্ড').id;
  const rows = Array.from({ length: 70 }, (_, i) => ({ orgUnitId: ward, name: `${STEMS[i % STEMS.length]} ${i + 1}`, joiningDate: `${Y}-${String(M).padStart(2, '0')}-01` }));
  r = await p.request.post(base + '/api/ledgers/sathi/members/bulk', { ...H, data: { rows } });
  assert(r.status() === 201, '70 members created');
  const prog = await (await p.request.post(base + '/api/ledgers/sathi/programmes', { ...H, data: { name: 'সাপ্তাহিক বৈঠক' } })).json();
  const s1 = await (await p.request.post(base + '/api/ledgers/sathi/sessions', { ...H, data: { programmeId: prog.id, heldOn: today } })).json();
  const sheet = await (await p.request.get(base + `/api/sessions/${s1.id}/sheet`)).json();
  const st = ['PRESENT', 'LATE', 'LEAVE', 'ABSENT'];
  const changes = sheet.rows.slice(0, 60).map((row, i) => ({ memberId: row.memberId, status: st[i % 4], expectedVersion: null }));
  r = await p.request.post(base + `/api/sessions/${s1.id}/attendance`, { ...H, data: { changes } });
  assert(r.ok(), 'attendance saved (P / লেট / ছুটি / অনুপস্থিত)');

  // ---- buttons
  const q = `year=${Y}&month=${M}&group=WARD`;
  await p.goto(base + `/ledger/sathi/monthly?year=${Y}&month=${M}&group=WARD`); await p.waitForLoadState('networkidle');
  await p.waitForSelector('[data-testid=matrix]');
  const reportBtn = p.locator('[data-testid=print-report]');
  assert(await reportBtn.isVisible(), 'monthly report has a "প্রিন্ট / PDF হিসেবে সেভ" button');
  assert((await reportBtn.getAttribute('target')) === '_blank' && (await reportBtn.getAttribute('href')).includes('format=print'), 'button opens the print view in a new tab');
  await p.goto(base + `/ledger/sathi/report-preview?kind=monthly&${q}`); await p.waitForLoadState('networkidle');
  const previewBtn = p.locator('[data-testid=print-report]');
  assert(await previewBtn.isVisible(), 'preview page has the print button');
  assert(await p.locator('a[href*="format=pdf"]').isVisible(), 'server PDF download is still offered (unchanged)');

  // ---- open the print view from the preview page
  const [pp, resp] = await Promise.all([
    ctx.waitForEvent('page'),
    ctx.waitForEvent('response', (x) => x.url().includes('format=print')),
    previewBtn.click(),
  ]);
  watch(pp);
  await pp.waitForLoadState('load');
  const csps = (await resp.headersArray()).filter((h) => h.name.toLowerCase() === 'content-security-policy').map((h) => h.value);
  assert(csps.some((c) => /script-src 'sha256-[A-Za-z0-9+/=]+'/.test(c) && c.includes("default-src 'none'")), `print view CSP allows only the hashed print script (${csps.join(' || ')})`);
  await pp.waitForFunction(() => window.__prints >= 1, null, { timeout: 10000 });
  assert(await pp.evaluate(() => document.fonts.check('12px "Kalpurush"', 'ক্ষ')), 'Bangla font loaded before the print dialog');
  assert((await pp.evaluate(() => window.__prints)) === 1, 'print dialog opened automatically once');
  await pp.click('#print-btn');
  assert((await pp.evaluate(() => window.__prints)) === 2, 'toolbar button opens the print dialog again');
  assert((await pp.locator('nav, header, aside:not(.side), a[href*="/ledger/"]').count()) === 0, 'no app navigation in the print view');
  await pp.screenshot({ path: S + 'print-view-screen.png', fullPage: false });

  // ---- same data as the preview document
  const previewText = norm(await (async () => {
    const x = await ctx.newPage();
    await x.goto(base + `/api/ledgers/sathi/reports/monthly?${q}&format=html`);
    const t = await x.evaluate(() => document.body.innerText);
    await x.close();
    return t;
  })());
  const printText = norm(await pp.evaluate(() => { const bar = document.querySelector('.print-toolbar'); bar.style.display = 'none'; const t = document.body.innerText; bar.style.display = ''; return t; }));
  assert(printText === previewText, `print view text = preview text (${printText.length} chars)`);
  assert(printText.includes('শ্রীকান্ত ক্ষেত্রী 1') && printText.includes('তাসনিম <b> 7'), 'conjunct names present; markup shown as text');
  assert(await pp.evaluate(() => [...document.querySelectorAll('td.name')].some((td) => td.textContent.includes('<b>'))), 'user markup escaped');

  // ---- print media: toolbar hidden, layout intact
  await pp.emulateMedia({ media: 'print' });
  assert((await pp.locator('.print-toolbar').evaluate((e) => getComputedStyle(e).display)) === 'none', 'toolbar hidden when printing');
  assert((await pp.locator('.grid thead').first().evaluate((e) => getComputedStyle(e).display)) === 'table-header-group', 'table header repeats on every page');
  assert((await pp.locator('td.l').first().evaluate((e) => getComputedStyle(e).printColorAdjust || getComputedStyle(e).webkitPrintColorAdjust)) === 'exact', 'cell colours kept when printing');

  // ---- what the browser's "Save as PDF" produces (Chromium print path, no browser header/footer)
  const pdf = await pp.pdf({ preferCSSPageSize: true, printBackground: true });
  fs.writeFileSync(S + 'print-browser.pdf', pdf);
  const info = execFileSync('pdfinfo', [S + 'print-browser.pdf']).toString();
  const pages = Number(info.match(/Pages:\s+(\d+)/)[1]);
  const size = info.match(/Page size:\s+([\d.]+) x ([\d.]+)/);
  assert(Math.round(+size[1]) === 595 && Math.round(+size[2]) === 842, `A4 portrait (${size[1]} x ${size[2]} pt)`);
  assert(pages >= 2, `report split into ${pages} pages`); // A4 portrait: ≈ 40 rows per page
  const fonts = execFileSync('pdffonts', [S + 'print-browser.pdf']).toString();
  assert(fonts.split('\n').filter((l) => l.includes('Kalpurush')).length > 0 && fonts.split('\n').filter((l) => l.includes('Kalpurush')).every((l) => /\byes\b/.test(l)), 'Bangla font (Kalpurush) embedded');
  const page = (n) => execFileSync('pdftotext', ['-layout', '-f', String(n), '-l', String(n), S + 'print-browser.pdf', '-']).toString();
  assert(page(1).includes(`Page 1 of ${pages}`) && page(pages).includes(`Page ${pages} of ${pages}`), 'page numbers in the footer, same text as the server PDF');
  // pdftotext inserts layout spaces inside some words, so compare without whitespace.
  const flat = (t) => t.replace(/\s+/g, '');
  assert(flat(page(2)).includes('সাথীদেরনাম') && flat(page(2)).includes('প্রোগ্রামেরতারিখঃ') && flat(page(2)).includes('মোটউপস্থিতিঃ'), 'table header rows repeated on page 2');
  const all = flat(execFileSync('pdftotext', [S + 'print-browser.pdf', '-']).toString());
  assert(all.includes('ক্ষেত্রী') && all.includes('জ্যোৎস্না') && all.includes('ইন্দ্রজিৎ'), 'conjuncts extract as correct Unicode');
  assert(!all.includes('SaveasPDF') && !all.includes('Headersandfooters'), 'toolbar not in the printed output');
  const bn = (n) => String(n).replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[d]);
  assert(Array.from({ length: 70 }, (_, i) => bn(i + 1) + '.').every((sn) => all.includes(sn)) && flat(page(pages)).includes(bn(70) + '.'), 'all 70 rows printed (serials ১–৭০), the last on the last page');
  execFileSync('pdftoppm', ['-r', '60', '-png', '-f', '1', '-l', '2', S + 'print-browser.pdf', S + 'print-browser-page']);
  await pp.close();

  // ---- multi-month print view
  const mm = `${Y}-${String(M).padStart(2, '0')}`;
  const mp = await ctx.newPage(); watch(mp);
  await mp.goto(base + `/api/ledgers/sathi/reports/multi?months=${mm}&format=print`);
  await mp.waitForFunction(() => window.__prints >= 1, null, { timeout: 10000 });
  assert((await mp.locator('h1').textContent()).startsWith('সাথী কার্য বিবরণী'), 'multi-month print view works');
  await mp.close();

  // ---- phone width
  const phone = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  await phone.addInitScript(() => { window.print = () => {}; });
  await phone.addCookies(await ctx.cookies());
  const ph = await phone.newPage(); watch(ph);
  await ph.goto(base + `/api/ledgers/sathi/reports/monthly?${q}&format=print`);
  const box = await ph.locator('#print-btn').boundingBox();
  assert(box && box.x >= 0 && box.x + box.width <= 390, 'print button reachable on a phone');
  await ph.screenshot({ path: S + 'print-view-390.png' });
  await phone.close();

  // ---- access control: the print view needs a login like every report
  const anon = await b.newContext();
  const ar = await anon.request.get(base + `/api/ledgers/sathi/reports/monthly?${q}&format=print`);
  assert(ar.status() === 401, 'print view without login → 401');
  await anon.close();

  const real = errors.filter((e) => !/status of 401/.test(e));
  assert(real.length === 0, `no page or CSP errors (${real.join(' | ')})`);
  await b.close();
  console.log('\nPRINT E2E: ALL PASSED');
})().catch((e) => { console.error(e); process.exit(1); });
