// Attendance (Phase 4) browser E2E. Usage: BASE_URL=http://localhost:3000 node e2e/attendance.e2e.cjs
// Requires a running production server and Playwright with Chromium installed.
const { chromium } = require('playwright');
const fs = require('fs');
const S = __dirname + '/.output/';
fs.mkdirSync(S, { recursive: true });
const base = process.env.BASE_URL || 'http://localhost:3000';
const user = 'at' + Date.now().toString(36);
const log = (...a) => console.log('•', ...a);
function assert(c, m) { if (!c) throw new Error('ASSERT: ' + m); log('ok', m); }
const BN = '০১২৩৪৫৬৭৮৯';
const bn = (n) => String(n).replace(/\d/g, (d) => BN[d]);
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
const [Y, M] = today.split('-').map(Number);
const joined = `${M <= 2 ? Y - 1 : Y}-${String(((M + 9) % 12) + 1).padStart(2, '0')}-01`;
const N = 480;

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1366, height: 900 } });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && !/status of (409|400)/.test(m.text()) && errors.push(m.text()));
  const H = { headers: { origin: base } };

  // ---- data setup through the API (PDF-like structure)
  let r = await p.request.post(base + '/api/auth/signup', { ...H, data: {
    level: 'SHAKHA', rootName: 'রেডিয়্যান্ট একাডেমি', username: user, password: 'secret123', confirmPassword: 'secret123',
    children: [
      { name: 'উত্তর থানা', children: [{ name: 'ইসিই', children: [{ name: 'শহিদুল হল' }] }, { name: 'মেকানিক্যাল' }] },
      { name: 'দক্ষিণ থানা', children: [{ name: 'সিভিল' }] },
    ] } });
  assert(r.status() === 201, 'account created');
  const units = (await (await p.request.get(base + '/api/ledgers/sathi/units')).json()).units;
  const unitIds = units.map((u) => u.id);
  for (let start = 0; start < N; start += 240) {
    const rows = Array.from({ length: 240 }, (_, k) => {
      const i = start + k;
      return { orgUnitId: unitIds[i % unitIds.length], name: `সাথী ${bn(i + 1)}`, joiningDate: joined };
    });
    r = await p.request.post(base + '/api/ledgers/sathi/members/bulk', { ...H, data: { rows } });
    assert(r.status() === 201, `bulk-created ${start + 240} members`);
  }
  const prog = await (await p.request.post(base + '/api/ledgers/sathi/programmes', { ...H, data: { name: 'সাথী বৈঠক' } })).json();
  const sess = await (await p.request.post(base + '/api/ledgers/sathi/sessions', { ...H, data: { programmeId: prog.id, heldOn: today } })).json();
  const quran = await (await p.request.post(base + '/api/ledgers/sathi/programmes', { ...H, data: { name: 'কুরআন ক্লাস' } })).json();
  await p.request.post(base + '/api/ledgers/sathi/sessions', { ...H, data: { programmeId: quran.id, heldOn: today } });

  // ---- open the sheet from the session list
  await p.goto(base + '/ledger/sathi/sessions'); await p.waitForLoadState('networkidle');
  const opens = await p.locator('[data-testid=open-session]').evaluateAll((as) => as.map((x) => x.getAttribute('href')));
  assert(opens.includes(`/ledger/sathi?programme=${prog.id}&date=${today}`), 'আগের উপস্থিতি: a whole-ledger session opens on the attendance page');
  // The per-session sheet (kept for older per-unit sessions) still works at its address.
  const t0 = Date.now();
  await p.goto(base + `/ledger/sathi/sessions/${sess.id}`);
  await p.waitForSelector('[role=row][data-member]');
  const loadMs = Date.now() - t0;
  const rows = p.locator('[role=row][data-member]');
  assert((await rows.count()) === N, `sheet shows all ${N} people (opened in ${loadMs}ms)`);
  assert(loadMs < 4000, 'sheet opens in under 4s');
  assert(await p.locator('h1:has-text("সাথী কার্য বিবরণী")').count() === 1 && await p.locator('text=শাখার নামঃ').count() === 1, 'PDF-style header');
  const card = (label) => p.locator(`[data-label="${label}"]`).textContent();
  assert((await card('মোট সাথী')) === bn(N) && (await card('এখনো নেওয়া হয়নি')) === bn(N), 'all unmarked initially');

  // ---- click latency on a 480-row sheet
  const latency = await p.evaluate(async () => {
    const btn = document.querySelectorAll('[role=row][data-member]')[0].querySelector('button[title="উপস্থিত"]');
    const t = performance.now();
    btn.click();
    await new Promise((res) => { const f = () => (btn.getAttribute('aria-pressed') === 'true' ? res() : requestAnimationFrame(f)); f(); });
    return performance.now() - t;
  });
  log(`click→highlight latency ${latency.toFixed(1)}ms`);
  assert(latency < 250, 'status buttons respond instantly');
  await rows.nth(1).locator('button:text-is("লেট")').click();
  await rows.nth(2).locator('button:text-is("ছুটি")').click();
  await rows.nth(3).locator('button:text-is("অনুপস্থিত")').click();
  await p.waitForSelector('text=সংরক্ষিত');
  await p.waitForFunction(() => document.querySelector('[data-label="উপস্থিত (লেটসহ)"]').textContent === '২');
  assert((await card('লেট')) === '১' && (await card('ছুটি')) === '১' && (await card('ছুটি ছাড়া অনুপস্থিত')) === '১', 'late counted inside present and separately');
  // one status per person: switching replaces
  await rows.nth(1).locator('button:text-is("উপস্থিত")').click();
  await p.waitForSelector('text=সংরক্ষিত');
  assert((await rows.nth(1).getAttribute('data-status')) === 'PRESENT' && (await card('লেট')) === '০', 'changing status replaces the previous one');
  await p.screenshot({ path: S + 'p4-sheet.png' });

  // ---- search / filter / grouping
  await p.fill('input[aria-label="খুঁজুন"]', 'সাথী ৪৮০');
  await p.waitForFunction(() => document.querySelectorAll('[role=row][data-member]').length === 1);
  log('ok search');
  await p.fill('input[aria-label="খুঁজুন"]', '');
  await p.selectOption('select[aria-label="তালিকার ধরন"]', 'THANA');
  const thanaGroups = await p.locator('section[role=rowgroup]').count();
  assert(thanaGroups === 3, `থানাভিত্তিক grouping (${thanaGroups} groups incl. শাখা-level)`);
  const civilId = units.find((u) => u.name === 'সিভিল').id;
  await p.selectOption('select[aria-label="তালিকার ধরন"]', '');
  await p.selectOption('select[aria-label="গ্রুপ"]', civilId);
  const civilCount = await rows.count();
  const civilIdx = unitIds.indexOf(civilId);
  const expectedCivil = Array.from({ length: N }, (_, i) => i).filter((i) => i % unitIds.length === civilIdx).length;
  assert(civilCount === expectedCivil, `unit filter shows only সিভিল (${civilCount})`);

  // ---- bulk: whole সিভিল group → ছুটি
  await p.check('input[aria-label="দৃশ্যমান সবাইকে নির্বাচন"]');
  await p.click('.sticky button:text-is("ছুটি")');
  await p.waitForSelector('text=সংরক্ষিত');
  await p.waitForFunction((n) => [...document.querySelectorAll('[role=row][data-member]')].every((r) => r.dataset.status === 'LEAVE') && document.querySelectorAll('[role=row][data-member]').length === n, civilCount);
  log('ok bulk status for a filtered group');
  await p.selectOption('select[aria-label="গ্রুপ"]', '');
  await p.selectOption('select[aria-label="অবস্থা"]', 'UNMARKED');
  const unmarkedBefore = await rows.count();
  p.once('dialog', (d) => d.accept());
  await p.click('button:has-text("বাকিদের অনুপস্থিত")');
  await p.waitForSelector('text=সংরক্ষিত');
  await p.waitForFunction(() => document.querySelector('[data-label="এখনো নেওয়া হয়নি"]').textContent === '০', null, { timeout: 30000 });
  assert(unmarkedBefore > 300, `"বাকিদের অনুপস্থিত" marked ${unmarkedBefore} people at once`);
  await p.selectOption('select[aria-label="অবস্থা"]', '');

  // ---- persisted after reload; totals reconcile
  await p.reload(); await p.waitForSelector('[role=row][data-member]');
  const tot = Object.fromEntries(await Promise.all(['উপস্থিত (লেটসহ)', 'ছুটি', 'ছুটি ছাড়া অনুপস্থিত', 'এখনো নেওয়া হয়নি'].map(async (l) => [l, Number((await card(l)).replace(/[০-৯]/g, (d) => BN.indexOf(d)))])));
  assert(tot['উপস্থিত (লেটসহ)'] + tot['ছুটি'] + tot['ছুটি ছাড়া অনুপস্থিত'] + tot['এখনো নেওয়া হয়নি'] === N, 'present + leave + absent + unmarked = total after reload');

  // ---- concurrent admins
  const ctxB = await b.newContext({ viewport: { width: 1366, height: 900 } });
  await ctxB.addCookies(await ctx.cookies());
  const pb = await ctxB.newPage();
  await pb.goto(p.url()); await pb.waitForSelector('[role=row][data-member]');
  const rowsB = pb.locator('[role=row][data-member]');
  const X = 5, Yr = 6;
  await rows.nth(X).locator('button:text-is("লেট")').click(); // admin A
  await p.waitForSelector('text=সংরক্ষিত');
  await rowsB.nth(X).locator('button:text-is("উপস্থিত")').click(); // admin B with a stale view
  await rowsB.nth(Yr).locator('button:text-is("লেট")').click(); // independent cell
  await pb.waitForSelector('text=অন্য কেউ এইমাত্র পরিবর্তন করেছেন');
  await pb.waitForSelector('text=সংরক্ষিত');
  assert((await rowsB.nth(X).getAttribute('data-status')) === 'LATE', "B's stale write did not overwrite A — B now sees A's value");
  assert((await rowsB.nth(Yr).getAttribute('data-status')) === 'LATE', "B's independent change was saved");
  await pb.screenshot({ path: S + 'p4-conflict.png' });
  await p.click('button[aria-label="রিফ্রেশ"]');
  await p.waitForFunction((i) => document.querySelectorAll('[role=row][data-member]')[i].dataset.status === 'LATE', Yr);
  log("ok A sees B's change after refresh");

  // ---- audit history of a cell
  await rows.nth(1).locator('button[aria-label$="পরিবর্তনের ইতিহাস"]').click();
  await p.waitForSelector('role=dialog >> li');
  const hist = await p.locator('role=dialog >> li').count();
  assert(hist === 2, 'cell history shows both changes (নেওয়া হয়নি→লেট→উপস্থিত)');
  await p.keyboard.press('Escape');

  // ---- monthly matrix
  await p.goto(base + '/ledger/sathi/monthly'); await p.waitForSelector('[data-testid=matrix]');
  assert(/\/ledger\/sathi\/report/.test(p.url()) && (await p.locator('[aria-label="মাস নির্বাচন"] button[aria-pressed=true]').count()) === 1, 'old monthly link opens রিপোর্ট with the current month');
  assert(await p.locator('th a:has-text("সাথী বৈঠক")').count() === 1 && await p.locator('th a:has-text("কুরআন ক্লাস")').count() === 1, 'matrix columns = sessions');
  const totals = await p.locator('[data-testid=session-total]').allTextContents();
  log('মোট উপস্থিতি per session:', totals.join(' | '));
  assert(totals[0].endsWith('/' + bn(N)) || totals[1].endsWith('/' + bn(N)), 'per-session totals shown like the paper form');
  assert((await p.locator('tbody tr').count()) === N, 'one matrix row per person');
  await p.screenshot({ path: S + 'p4-monthly.png' });

  // ---- mobile
  const m = await b.newContext({ viewport: { width: 390, height: 844 } });
  await m.addCookies(await ctx.cookies());
  const mp = await m.newPage();
  mp.on('pageerror', (e) => errors.push('mobile: ' + e.message));
  await mp.goto(base + `/ledger/sathi/sessions/${sess.id}`); await mp.waitForSelector('[role=row][data-member]');
  assert(await mp.evaluate(() => document.documentElement.scrollWidth) <= 390, 'mobile sheet: no horizontal scroll');
  const mrow = mp.locator('[role=row][data-member]').nth(10);
  await mrow.locator('button:text-is("ছুটি")').tap?.().catch(() => {});
  await mrow.locator('button:text-is("ছুটি")').click();
  await mp.waitForSelector('text=সংরক্ষিত');
  assert((await mrow.getAttribute('data-status')) === 'LEAVE', 'mobile: tap to mark works');
  await mp.screenshot({ path: S + 'p4-m-sheet.png' });
  await mp.goto(base + '/ledger/sathi/monthly'); await mp.waitForSelector('[data-testid=matrix]');
  assert(await mp.evaluate(() => document.documentElement.scrollWidth) <= 390, 'mobile monthly: matrix scrolls inside its card, page does not');
  await mp.screenshot({ path: S + 'p4-m-monthly.png' });

  console.log('console/page errors:', errors);
  await b.close();
  if (errors.length) process.exit(2);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
