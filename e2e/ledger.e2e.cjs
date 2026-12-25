// Ledger (Phase 2) browser E2E. Usage: BASE_URL=http://localhost:3000 node e2e/ledger.e2e.cjs
// Requires a running production server and Playwright with Chromium installed.
const { chromium } = require('playwright') ;
const ExcelJS = require('exceljs');
const fs = require('fs');
const S = __dirname + '/.output/';
fs.mkdirSync(S, { recursive: true });
const base = process.env.BASE_URL || 'http://localhost:3000';
const user = 'e2e' + Date.now().toString(36);
const log = (...a) => console.log('•', ...a);
function assert(c, m) { if (!c) throw new Error('ASSERT: ' + m); log('ok', m); }

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1366, height: 900 }, acceptDownloads: true });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && !/status of (409|400)/.test(m.text()) && errors.push(m.text()));
  p.on('dialog', (d) => d.accept());

  // ---- sign up
  // Sign-up no longer builds a থানা / ওয়ার্ড tree; this suite covers the older multi-level
  // structure, so the account is created through the API (which still accepts one).
  const su = await p.request.post(base + '/api/auth/signup', { headers: { origin: base }, data: { level: 'SHAKHA', rootName: 'পরীক্ষা শাখা', username: user, password: 'secret123', confirmPassword: 'secret123',
    children: [{ name: 'উত্তর থানা', children: [{ name: 'ইসিই', children: [{ name: 'শহিদুল হল' }] }, { name: 'মেকানিক্যাল' }] }, { name: 'দক্ষিণ থানা' }] } });
  if (su.status() !== 201) throw new Error('signup ' + su.status());
  await p.goto(base + '/dashboard'); await p.waitForLoadState('networkidle');
  assert(await p.locator('nav >> text=সাথী লেজার').count() > 0, 'sidebar shows ledgers');

  // ---- add single member: the form asks only for name and unit
  await p.click('text=সাথী লেজার >> nth=0');
  await p.waitForURL(/\/ledger\/sathi$/);
  await p.waitForSelector('[data-testid=take-controls]');
  log('ok ledger link opens the attendance page');
  await p.goto(base + '/ledger/sathi/members');
  await p.waitForSelector('text=কোনো সাথী পাওয়া যায়নি');
  // M-00001 with a fixed past joining date and a mobile number (API still accepts them),
  // so the later transfer / promotion steps do not depend on today's date.
  const m1 = await p.request.post(base + '/api/ledgers/sathi/members', { headers: { origin: base }, data: {
    orgUnitId: (await (await p.request.get(base + '/api/ledgers/sathi/units')).json()).units.find((u) => u.name === 'ইসিই').id,
    name: 'আব্দুল্লাহ আল মাহমুদ', mobile: '01711000000', department: 'ইসিই', series: '১৯', joiningDate: '2026-01-10' } });
  assert(m1.status() === 201, 'member created with permanent ID M-00001 (API)');
  await p.reload(); await p.waitForSelector('td >> text=আব্দুল্লাহ আল মাহমুদ');
  await p.click('button:has-text("নতুন সাথী")');
  assert((await p.locator('#mf-mobile').count()) === 0 && (await p.locator('#mf-dept').count()) === 0 && (await p.locator('#mf-date').count()) === 1, 'add form: name, unit and শপথের তারিখ');
  assert((await p.textContent('[data-testid=join-month-note]')).includes('শপথের তারিখ থেকে'), 'form says the person counts from the oath date');
  await p.screenshot({ path: S + 'add-form.png' });

  // ---- duplicate warning (same name in the same unit)
  await p.fill('#mf-name', 'আব্দুল্লাহ আল মাহমুদ');
  await p.selectOption('#mf-unit', { label: '  ইসিই (ওয়ার্ড)' });
  await p.click('role=dialog >> button:has-text("সংরক্ষণ")');
  await p.waitForSelector('text=সম্ভাব্য ডুপ্লিকেট পাওয়া গেছে');
  assert(await p.locator('text=একই নাম ও ইউনিট').count() === 1, 'duplicate by name + unit detected');
  await p.screenshot({ path: S + 'duplicate-warning.png' });
  await p.click('role=dialog >> button:has-text("ফিরে যান")');
  await p.click('role=dialog >> button:has-text("বাতিল")');

  // ---- bulk add with in-batch + DB duplicate
  await p.goto(base + '/ledger/sathi/bulk-add'); await p.waitForLoadState('networkidle');
  await p.waitForSelector('text=সারি ১');
  const unitSel = p.locator('select').filter({ hasText: 'ইউনিট নির্বাচন' });
  for (const i of [0, 1, 2]) await unitSel.nth(i).selectOption({ label: '  ইসিই (ওয়ার্ড)' });
  await p.fill('input[aria-label="সারি 1 নাম"]', 'হাসানুল বান্না');
  await p.fill('input[aria-label="সারি 2 নাম"]', 'বিদ্যুৎ আলী');
  await p.fill('input[aria-label="সারি 3 নাম"]', 'আব্দুল্লাহ আল মাহমুদ');
  assert((await p.locator('input[aria-label="সারি 1 মোবাইল"]').count()) === 0, 'bulk add asks only name and unit');
  await p.click('button:has-text("৩ জন সংরক্ষণ করুন")');
  await p.waitForSelector('text=জেনেশুনে তবুও যুক্ত করুন');
  await p.screenshot({ path: S + 'bulk-add-duplicate.png', fullPage: true });
  await p.check('text=জেনেশুনে তবুও যুক্ত করুন');
  await p.click('button:has-text("৩ জন সংরক্ষণ করুন")');
  await p.waitForURL('**/ledger/sathi/members');
  await p.waitForSelector('text=মোট ৪ জন');
  log('ok bulk add created 3 (incl. allowed duplicate)');

  // ---- Excel import: template → fill 30 rows + error + duplicate → preview → confirm
  const tplResp = await p.request.get(base + '/api/ledgers/sathi/template');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await tplResp.body());
  const ws = wb.getWorksheet('জনশক্তি');
  // The template has only নাম, সাংগঠনিক ইউনিট, যোগদানের তারিখ.
  assert(JSON.stringify(ws.getRow(1).values.filter(Boolean)) === JSON.stringify(['নাম *', 'সাংগঠনিক ইউনিট *', 'শপথের তারিখ *']), 'template: only name, unit, joining date');
  for (let i = 1; i <= 30; i++) ws.addRow([`ইমপোর্ট সাথী ${i}`, i % 2 ? 'উত্তর থানা / মেকানিক্যাল' : 'দক্ষিণ থানা', '2026-03-01']);
  ws.addRow(['', 'ভুল ইউনিট', 'কাল']); // error row 32
  ws.addRow(['হাসানুল বান্না', 'উত্তর থানা / ইসিই', '2026-03-01']); // duplicate row 33
  const file = S + 'upload.xlsx';
  await wb.xlsx.writeFile(file);
  await p.goto(base + '/ledger/sathi/import'); await p.waitForLoadState('networkidle');
  await p.setInputFiles('input[type=file]', file);
  await p.waitForSelector('text=নিশ্চিত করে Import করুন');
  const counts = await p.locator('button[aria-pressed] span.text-lg').allTextContents();
  log('preview counts [all,new,update,dup,err,unchanged] =', counts.join(','));
  assert(counts.join(',') === '৩২,৩০,০,১,১,০', 'preview classifies new/duplicate/error');
  assert(await p.locator('text=[নাম]').count() === 1 && await p.locator('text=[সাংগঠনিক ইউনিট]').count() === 1, 'row+column errors shown');
  await p.screenshot({ path: S + 'import-preview-errors.png', fullPage: true });
  assert(await p.locator('button:has-text("নিশ্চিত করে Import করুন")').isDisabled(), 'confirm blocked while errors present');
  await p.check('text=ভুল সারি বাদ দিয়ে বাকিগুলো Import করুন');
  await p.click('button[aria-pressed]:has-text("সব")');
  await p.screenshot({ path: S + 'import-preview-all.png', fullPage: true });
  await p.click('button:has-text("নিশ্চিত করে Import করুন")');
  await p.waitForSelector('text=Import সম্পন্ন');
  const res = await p.locator('text=নতুন যুক্ত').textContent();
  log('import result:', res);
  assert(/নতুন যুক্ত ৩০ জন/.test(res), 'import created 30, skipped dup+error');

  // ---- list: pagination, filters, search
  await p.goto(base + '/ledger/sathi/members');
  await p.waitForSelector('text=মোট ৩৪ জন');
  assert(await p.locator('text=পাতা ১ / ২').count() === 1, 'pagination shows 2 pages');
  await p.click('button[aria-label="পরের পাতা"]');
  await p.waitForSelector('text=পাতা ২ / ২');
  await p.waitForSelector('tbody td:text-is("২৬")');
  assert((await p.locator('tbody tr').count()) === 9, 'page 2 has 9 rows');
  // Only the search box: no level / unit / status / order filters.
  assert((await p.locator('main select:not([aria-label="প্রতি পাতায়"])').count()) === 0, 'list page: search only, no filter boxes');
  await p.fill('input[aria-label="খুঁজুন"]', 'বান্না');
  await p.waitForSelector('text=মোট ১ জন');
  assert(await p.locator('td >> text=হাসানুল বান্না').count() === 1, 'search works (the duplicate import row was skipped)');
  assert(await p.locator('text=/M-0\\d{4}/').count() === 0, 'no member ID shown in the list');
  await p.fill('input[aria-label="খুঁজুন"]', '');
  await p.waitForTimeout(1500);
  await p.waitForSelector('text=মোট ৩৪ জন');
  await p.screenshot({ path: S + 'members-list.png', fullPage: true });

  // ---- bulk edit + bulk transfer: M-00001 and one other person (not M-00002, who is
  // promoted below, and not বিদ্যুৎ আলী, who is deactivated below: neither works on the day of a
  // transfer). Chosen by ID/name, not
  // by row position: the list follows the manual order (people in the order they were added).
  const rows = p.locator('tbody tr');
  const pick = async () => {
    await rows.filter({ hasText: 'আব্দুল্লাহ আল মাহমুদ' }).first().locator('input[type=checkbox]').check(); // the first one added (M-00001)
    await rows.filter({ hasNotText: 'আব্দুল্লাহ আল মাহমুদ' }).filter({ hasNotText: 'হাসানুল বান্না' }).filter({ hasNotText: 'বিদ্যুৎ' }).first().locator('input[type=checkbox]').check();
  };
  await pick();
  await p.waitForSelector('text=২ জন নির্বাচিত');
  await p.click('button:has-text("একসাথে সম্পাদনা")');
  await p.check('text=Department পরিবর্তন করুন');
  await p.fill('input[aria-label="Department"]', 'বাল্ক-বিভাগ');
  await p.click('role=dialog >> button:has-text("সংরক্ষণ")');
  await p.waitForSelector('role=dialog', { state: 'detached' });
  // Department is no longer a list column (name + unit only); check the stored value.
  const all = (await (await p.request.get(base + '/api/ledgers/sathi/members?pageSize=100')).json()).items;
  assert(all.filter((x) => x.department === 'বাল্ক-বিভাগ').length === 2, 'bulk edit updated 2');
  await pick();
  await p.click('button:has-text("ইউনিট পরিবর্তন")');
  await p.selectOption('#tr-unit', { label: '   শহিদুল হল (উপশাখা)' });
  await p.click('role=dialog >> button:has-text("পরিবর্তন করুন")');
  await p.waitForTimeout(800);
  assert(await p.locator('td:text-is("উত্তর থানা / ইসিই / শহিদুল হল")').count() === 2, 'bulk transfer moved 2 to উপশাখা');

  // ---- export download
  const [dl] = await Promise.all([p.waitForEvent('download'), (async () => { await p.click('button:has-text("ব্যবস্থাপনা")'); await p.click('text=Excel-এ Export'); })()]);
  const exPath = S + 'export.xlsx'; await dl.saveAs(exPath);
  const wb2 = new ExcelJS.Workbook(); await wb2.xlsx.readFile(exPath);
  assert(wb2.getWorksheet('জনশক্তি').rowCount === 35, 'export has 34 members + header');
  const exWs = wb2.getWorksheet('জনশক্তি');
  assert(JSON.stringify(exWs.getRow(1).values.filter(Boolean)) === JSON.stringify(['নাম *', 'সাংগঠনিক ইউনিট *', 'শপথের তারিখ *', 'আইডি']) && exWs.getColumn(4).hidden, 'export: name, unit, joining date (+ hidden ID)');

  // ---- শপথের তারিখ সংশোধন: edit dates in the exported file → Import → preview shows the changes → confirm
  const fixNames = ['ইমপোর্ট সাথী 1', 'ইমপোর্ট সাথী 2'];
  exWs.eachRow((row, n) => { if (n > 1 && fixNames.includes(String(row.getCell(1).value))) row.getCell(3).value = new Date('2026-02-15T00:00:00Z'); });
  await wb2.xlsx.writeFile(S + 'export-fixed.xlsx');
  await p.goto(base + '/ledger/sathi/import'); await p.waitForLoadState('networkidle');
  await p.setInputFiles('input[type=file]', S + 'export-fixed.xlsx');
  await p.waitForSelector('text=নিশ্চিত করে Import করুন');
  const fixCounts = (await p.locator('button[aria-pressed] span.text-lg').allTextContents()).join(',');
  assert(fixCounts === '৩৪,০,২,০,০,৩২', `oath-date fix preview: 2 updates, 32 unchanged, nothing new (${fixCounts})`);
  await p.click('button[aria-pressed]:has-text("সংশোধন")').catch(() => {});
  assert(await p.locator('text=শপথের তারিখ').count() >= 2, 'preview lists the শপথের তারিখ changes');
  await p.screenshot({ path: S + 'import-oath-fix.png', fullPage: true });
  await p.click('button:has-text("নিশ্চিত করে Import করুন")');
  await p.waitForSelector('text=Import সম্পন্ন');
  const fixed = await (await p.request.get(base + '/api/ledgers/sathi/members?q=' + encodeURIComponent('ইমপোর্ট সাথী 1'))).json();
  const one = (fixed.items || fixed.data || []).find((m) => m.name === 'ইমপোর্ট সাথী 1');
  assert(one && one.joiningDate === '2026-02-15', `oath date updated in the database (${one && one.joiningDate})`);

  // ---- member detail: promote to সদস্য, history kept
  // M-00001 was transferred today → same-day ledger change is correctly refused; verify the message
  await p.goto(base + '/ledger/sathi/members?q=M-00001');
  await p.click('td a:has-text("আব্দুল্লাহ আল মাহমুদ")');
  await p.waitForSelector('text=সম্পূর্ণ ইতিহাস');
  await p.click('button:has-text("স্তর পরিবর্তন")');
  await p.selectOption('#cl-ledger', 'SODOSSO');
  await p.click('role=dialog >> button:has-text("পরিবর্তন করুন")');
  await p.waitForSelector('role=dialog >> .bg-rose-50'); const refusal = await p.locator('role=dialog >> .bg-rose-50').textContent();
  log('same-day change refused with:', refusal);
  await p.click('role=dialog >> button:has-text("বাতিল")');
  await p.goto(base + '/ledger/sathi/members?q=M-00002');
  await p.click('td a:has-text("হাসানুল বান্না")');
  await p.waitForSelector('text=সম্পূর্ণ ইতিহাস');
  await p.click('button:has-text("স্তর পরিবর্তন")');
  await p.selectOption('#cl-ledger', 'SODOSSO');
  await p.click('role=dialog >> button:has-text("পরিবর্তন করুন")');
  await p.waitForURL('**/ledger/sodosso/members/**');
  await p.waitForSelector('text=সম্পূর্ণ ইতিহাস');
  assert(await p.locator('text=/M-0\\d{4}/').count() === 0, 'no member ID shown on the member page');
  const promoted = (await (await p.request.get(base + '/api/ledgers/sodosso/members?q=M-00002')).json()).items;
  assert(promoted.length === 1 && promoted[0].name === 'হাসানুল বান্না', 'same person (same permanent ID) after promotion');
  assert(await p.locator('ol >> text=সাথী').count() >= 1 && await p.locator('ol >> text=সদস্য').count() >= 1, 'history shows সাথী and সদস্য periods');
  await p.screenshot({ path: S + 'member-history.png', fullPage: true });

  // ---- no "inactive" option in the app (person page, selection bar, list)
  await p.goto(base + '/ledger/sathi/members?q=বিদ্যুৎ');
  await p.click('td a:has-text("বিদ্যুৎ আলী")');
  await p.waitForSelector('button:has-text("সম্পাদনা")');
  const bidyutId = p.url().split('/').pop();
  assert(await p.locator('button:has-text("নিষ্ক্রিয়")').count() === 0, 'person page has no নিষ্ক্রিয় button');
  await p.goto(base + '/ledger/sathi/members');
  await p.waitForSelector('text=মোট ৩৩ জন');
  assert(await p.locator('[data-testid=show-inactive]').count() === 0 && await p.locator('text=নিষ্ক্রিয়').count() === 0, 'list has no "নিষ্ক্রিয় …দের দেখুন" link');
  await p.locator('tbody input[type=checkbox]').first().check();
  await p.waitForSelector('text=জন নির্বাচিত');
  assert(await p.locator('button:has-text("নিষ্ক্রিয়")').count() === 0, 'selection bar has no নিষ্ক্রিয় করুন');
  await p.locator('tbody input[type=checkbox]').first().uncheck();
  // Data made inactive before this change is kept as it was (server side unchanged); later counts rely on one such person.
  const de = await p.request.post(base + `/api/members/${bidyutId}/deactivate`, { headers: { origin: base }, data: { effectiveDate: new Date().toISOString().slice(0, 10), reason: 'অন্যত্র চলে গেছেন' } });
  assert(de.ok(), `existing server behaviour unchanged (${de.status()})`);
  await p.reload();
  await p.waitForSelector('text=মোট ৩২ জন');

  // ---- by-unit counts
  await p.goto(base + '/ledger/sathi/by-unit');
  await p.waitForSelector('text=মোট ৩২');
  await p.screenshot({ path: S + 'by-unit.png', fullPage: true });
  log('ok by-unit total 32 active sathi');
  // A unit's count opens the list for that unit, with a way back to everyone.
  await Promise.all([p.waitForURL('**/members?unitId=**'), p.locator('main a[href*="members?unitId="]').first().click()]);
  await p.waitForSelector('text=ইউনিট:');
  await p.click('button:has-text("সবাইকে দেখুন")');
  await p.waitForSelector('text=মোট ৩২ জন');
  assert(true, 'unit from ইউনিটভিত্তিক সংখ্যা is shown and can be cleared');

  // ---- mobile
  const m = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  await m.addCookies(await ctx.cookies());
  const mp = await m.newPage();
  mp.on('pageerror', (e) => errors.push('mobile: ' + e.message));
  for (const [path, name, wait] of [
    ['/ledger/sathi/members', 'm-members', 'text=মোট ৩২ জন'],
    ['/ledger/sathi/by-unit', 'm-by-unit', 'text=মোট ৩২'],
    ['/ledger/sathi/import', 'm-import', 'text=Template'],
    ['/ledger/sathi/bulk-add', 'm-bulk', 'text=সারি ১'],
    ['/dashboard', 'm-dashboard', 'text=মোট জনশক্তি'],
  ]) {
    await mp.goto(base + path); await mp.waitForSelector(wait);
    const sw = await mp.evaluate(() => document.documentElement.scrollWidth);
    assert(sw <= 390, `mobile ${path} no horizontal scroll (${sw})`);
    await mp.screenshot({ path: S + name + '.png', fullPage: true });
  }
  await mp.goto(base + '/ledger/sathi/members');
  await mp.waitForSelector('text=মোট ৩২ জন');
  await mp.locator('ul.md\\:hidden a').first().click();
  await mp.waitForSelector('text=সম্পূর্ণ ইতিহাস');
  assert(await mp.evaluate(() => document.documentElement.scrollWidth) <= 390, 'mobile detail no horizontal scroll');
  await mp.screenshot({ path: S + 'm-detail.png', fullPage: true });
  await mp.goto(base + '/ledger/sathi/members');
  await mp.click('button:has-text("নতুন সাথী")');
  await mp.waitForSelector('#mf-name');
  await mp.screenshot({ path: S + 'm-add-dialog.png' });

  console.log('console/page errors:', errors);
  await b.close();
  if (errors.length) process.exit(2);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
