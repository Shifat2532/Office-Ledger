// Programme management (Phase 3) browser E2E. Usage: BASE_URL=http://localhost:3000 node e2e/programmes.e2e.cjs
// Requires a running production server and Playwright with Chromium installed.
const { chromium } = require('playwright');
const fs = require('fs');
const S = __dirname + '/.output/';
fs.mkdirSync(S, { recursive: true });
const base = process.env.BASE_URL || 'http://localhost:3000';
const user = 'pg' + Date.now().toString(36);
const log = (...a) => console.log('•', ...a);
function assert(c, m) { if (!c) throw new Error('ASSERT: ' + m); log('ok', m); }
const BN = '০১২৩৪৫৬৭৮৯';
const bn = (n) => String(n).replace(/\d/g, (d) => BN[d]);
const MONTHS = ['জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর'];
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
const [Y, M, D] = today.split('-').map(Number);
const otherDay = `${today.slice(0, 8)}${D > 1 ? '01' : '02'}`;

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1366, height: 900 } });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && !/status of (409|400)/.test(m.text()) && errors.push(m.text()));

  // sign up through the API (UI sign-up is covered by other suites)
  const su = await p.request.post(base + '/api/auth/signup', {
    headers: { origin: base },
    data: { level: 'SHAKHA', rootName: 'প্রোগ্রাম শাখা', username: user, password: 'secret123', confirmPassword: 'secret123',
      children: [{ name: 'উত্তর থানা', children: [{ name: 'ওয়ার্ড ১' }] }, { name: 'দক্ষিণ থানা' }] },
  });
  assert(su.status() === 201, 'account created');

  // ---- programme list: empty state with suggestions
  await p.goto(base + '/ledger/sathi/programmes'); await p.waitForLoadState('networkidle');
  await p.waitForSelector('text=এখনো কোনো প্রোগ্রাম যুক্ত করা হয়নি');
  await p.click('button:has-text("সাথী বৈঠক")');
  assert((await p.inputValue('#pg-name')) === 'সাথী বৈঠক', 'suggestion pre-fills the form');
  await p.fill('#pg-desc', 'মাসিক সাথী বৈঠক');
  await p.click('role=dialog >> button:has-text("সংরক্ষণ")');
  await p.waitForSelector('li >> text=মাসিক সাথী বৈঠক');
  for (const name of ['কুরআন ক্লাস', 'অন্যান্য']) {
    await p.click('button:has-text("নতুন প্রোগ্রাম")');
    await p.fill('#pg-name', name);
    await p.click('role=dialog >> button:has-text("সংরক্ষণ")');
    await p.waitForSelector(`li >> text=${name}`);
  }
  // duplicate name
  await p.click('button:has-text("নতুন প্রোগ্রাম")');
  await p.fill('#pg-name', 'কুরআন  ক্লাস');
  await p.click('role=dialog >> button:has-text("সংরক্ষণ")');
  await p.waitForSelector('role=dialog >> text=ইতোমধ্যে আছে');
  log('ok duplicate programme name rejected');
  await p.click('role=dialog >> button:has-text("বাতিল")');
  // reorder: move কুরআন ক্লাস up
  await p.click('button[aria-label="কুরআন ক্লাস উপরে"]');
  await p.waitForTimeout(600);
  const order = await p.locator('li span.font-semibold').allTextContents();
  assert(order.join('|') === 'কুরআন ক্লাস|সাথী বৈঠক|অন্যান্য', 'reorder works');
  await p.screenshot({ path: S + 'p3-programmes.png', fullPage: true });

  // ledgers are separate
  await p.goto(base + '/ledger/kormi/programmes');
  await p.waitForSelector('text=এখনো কোনো প্রোগ্রাম যুক্ত করা হয়নি');
  log('ok কর্মী ledger has its own (empty) catalogue');

  // ---- sessions: default period + create sessions
  await p.goto(base + '/ledger/sathi/sessions'); await p.waitForLoadState('networkidle');
  await p.waitForSelector('text=এই মাসে কোনো সেশন নেই');
  assert((await p.inputValue('select[aria-label="বছর"]')) === String(Y) && (await p.inputValue('select[aria-label="মাস"]')) === String(M), 'selector defaults to current year & month');
  async function newSession(prog, date, unitLabel, title) {
    await p.click('button:has-text("নতুন সেশন")');
    await p.selectOption('#ss-prog', { label: prog });
    await p.fill('#ss-date', date);
    if (unitLabel) await p.selectOption('#ss-unit', { label: unitLabel });
    if (title) await p.fill('#ss-title', title);
    await p.click('role=dialog >> button:has-text("সংরক্ষণ")');
  }
  await newSession('সাথী বৈঠক', today);
  await p.waitForSelector('text=মোট ১টি সেশন');
  await newSession('সাথী বৈঠক', otherDay, null, 'দ্বিতীয় বৈঠক');
  await p.waitForSelector('text=মোট ২টি সেশন');
  log('ok same programme twice in a month on different dates');
  await newSession('সাথী বৈঠক', today);
  await p.waitForSelector('role=dialog >> text=একই দিনে একই ইউনিটে');
  log('ok duplicate (same day + unit) rejected');
  await p.click('role=dialog >> button:has-text("বাতিল")');
  await newSession('সাথী বৈঠক', today, ' উত্তর থানা (থানা)');
  await p.waitForSelector('text=মোট ৩টি সেশন');
  await newSession('কুরআন ক্লাস', today);
  await p.waitForSelector('text=মোট ৪টি সেশন');
  assert(await p.locator('text=সাথী বৈঠক × ৩').count() === 1, 'per-programme monthly count shown');
  // programme filter
  const quranId = await p.locator('select[aria-label="প্রোগ্রাম"] option', { hasText: 'কুরআন ক্লাস' }).getAttribute('value');
  await p.selectOption('select[aria-label="প্রোগ্রাম"]', quranId);
  await p.waitForSelector('text=মোট ১টি সেশন');
  assert(p.url().includes('programme=' + quranId), 'programme selection kept in URL');
  await p.selectOption('select[aria-label="প্রোগ্রাম"]', '');
  await p.waitForSelector('text=মোট ৪টি সেশন');
  await p.screenshot({ path: S + 'p3-sessions.png', fullPage: true });

  // ---- rename keeps history
  await p.goto(base + '/ledger/sathi/programmes');
  await p.click('button[aria-label="সাথী বৈঠক সম্পাদনা"]');
  await p.waitForSelector('text=প্রতিটি সেশনে তৈরির সময়ের নামও সংরক্ষিত থাকে');
  await p.fill('#pg-name', 'সাথী সভা');
  await p.click('role=dialog >> button:has-text("সংরক্ষণ")');
  await p.waitForSelector('li >> text=সাথী সভা');
  assert(await p.locator('li', { hasText: 'সাথী সভা' }).locator('text=সেশন ৩').count() === 1, 'renamed programme keeps its 3 sessions');
  assert(await p.locator('button[aria-label="সাথী সভা মুছুন"]').count() === 0, 'no delete for programmes with sessions');
  await p.goto(base + '/ledger/sathi/sessions');
  await p.waitForSelector('text=তৈরির সময়ের নাম: সাথী বৈঠক');
  log('ok sessions show current name + name at creation');

  // ---- inactive, archive, restore, delete
  await p.goto(base + '/ledger/sathi/programmes');
  await p.locator('li', { hasText: 'কুরআন ক্লাস' }).locator('button:has-text("নিষ্ক্রিয়")').click();
  await p.waitForSelector('li:has-text("কুরআন ক্লাস") >> text=নিষ্ক্রিয়');
  await p.locator('li', { hasText: 'সাথী সভা' }).locator('button:has-text("আর্কাইভ")').click();
  await p.waitForSelector('role=dialog >> text=অক্ষত থাকবে');
  await p.click('role=dialog >> button:has-text("আর্কাইভ করুন")');
  await p.waitForSelector('li:has-text("সাথী সভা")', { state: 'detached' });
  await p.click('button[aria-label="অন্যান্য মুছুন"]');
  await p.click('role=dialog >> button:has-text("স্থায়ীভাবে মুছুন")');
  await p.waitForSelector('li:has-text("অন্যান্য")', { state: 'detached' });
  log('ok unused programme deleted permanently');
  await p.goto(base + '/ledger/sathi/sessions');
  await p.waitForSelector('text=মোট ৪টি সেশন');
  assert(await p.locator('select[aria-label="প্রোগ্রাম"] option', { hasText: 'সাথী সভা (আর্কাইভ)' }).count() === 1, 'archived programme still selectable for viewing history');
  assert(await p.locator('button:has-text("নতুন সেশন")').isDisabled(), 'no active programme → cannot create sessions');
  await p.goto(base + '/ledger/sathi/programmes');
  await p.click('role=tab >> text=আর্কাইভ');
  await p.click('li:has-text("সাথী সভা") >> button:has-text("পুনরুদ্ধার")');
  await p.waitForSelector('text=কোনো আর্কাইভ করা প্রোগ্রাম নেই');
  await p.click('role=tab >> text=চলমান');
  await p.waitForSelector('li >> text=সাথী সভা');
  log('ok archive → restore');

  // ---- delete an empty session; previous month is open (no history lock)
  await p.goto(base + '/ledger/sathi/sessions');
  await p.waitForSelector('text=মোট ৪টি সেশন');
  await p.locator('button[aria-label="সেশন মুছুন"]').first().click();
  await p.click('role=dialog >> button:has-text("মুছে ফেলুন")');
  await p.waitForSelector('text=মোট ৩টি সেশন');
  log('ok empty session deleted');
  await p.click('button[aria-label="আগের মাস"]');
  await p.waitForSelector(`text=${MONTHS[(M + 10) % 12]} ${bn(M === 1 ? Y - 1 : Y)}`);
  await p.waitForLoadState('networkidle');
  assert(await p.locator('text=লক করা').count() === 0 && !(await p.locator('button:has-text("নতুন সেশন")').isDisabled()), 'past month is open: new session allowed, nothing locked');
  await p.screenshot({ path: S + 'p3-past-month.png', fullPage: true });

  // ---- mobile
  const m = await b.newContext({ viewport: { width: 390, height: 844 } });
  await m.addCookies(await ctx.cookies());
  const mp = await m.newPage();
  mp.on('pageerror', (e) => errors.push('mobile: ' + e.message));
  for (const [path, wait, name] of [
    ['/ledger/sathi/programmes', 'li >> text=সাথী সভা', 'p3-m-programmes'],
    ['/ledger/sathi/sessions', 'text=মোট ৩টি সেশন', 'p3-m-sessions'],
  ]) {
    await mp.goto(base + path); await mp.waitForSelector(wait);
    const sw = await mp.evaluate(() => document.documentElement.scrollWidth);
    assert(sw <= 390, `mobile ${path} no horizontal scroll (${sw})`);
    await mp.screenshot({ path: S + name + '.png', fullPage: true });
  }
  await mp.click('button:has-text("নতুন সেশন")');
  await mp.waitForSelector('#ss-date');
  assert(await mp.evaluate(() => document.documentElement.scrollWidth) <= 390, 'mobile new-session dialog fits');
  await mp.screenshot({ path: S + 'p3-m-new-session.png' });

  console.log('console/page errors:', errors);
  await b.close();
  if (errors.length) process.exit(2);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
