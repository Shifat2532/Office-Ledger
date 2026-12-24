// Phase 1 (foundation) browser E2E: auth guard, sign-up wizard with dynamic hierarchy, dashboard,
// organisational structure management, logout / login, level-based ledgers, duplicate usernames.
//   BASE_URL=http://localhost:3000 node e2e/foundation.e2e.cjs      (server must allow sign-up)
const { chromium } = require('playwright');
const fs = require('fs');
const S = __dirname + '/.output/';
fs.mkdirSync(S, { recursive: true });
const base = process.env.BASE_URL || 'http://localhost:3000';
const user = 'fd' + Date.now().toString(36);
const log = (...a) => console.log('•', ...a);
function assert(c, m) { if (!c) throw new Error('ASSERT: ' + m); log('ok', m); }

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1280, height: 860 } });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && !/status of (401|409|400)/.test(m.text()) && errors.push(m.text()));
  const H = { headers: { origin: base } };

  // ---- auth guard
  await p.goto(base + '/dashboard');
  assert(/\/login/.test(p.url()), 'unauthenticated /dashboard redirects to /login');

  // ---- one-step sign-up (no থানা / ওয়ার্ড levels; units are added per ledger afterwards)
  await p.goto(base + '/signup');
  await p.click('button[type=submit]');
  await p.waitForSelector('text=প্রতিষ্ঠানের নাম দিন');
  assert(true, 'empty sign-up shows field errors');
  assert((await p.locator('#level').count()) === 0 && (await p.locator('text=থানার নাম').count()) === 0, 'no level / থানা / ওয়ার্ড steps in sign-up');
  await p.fill('#rootName', 'রেডিয়্যান্ট একাডেমি');
  await p.fill('#su-username', user);
  await p.fill('#su-password', 'secret123');
  await p.fill('#su-confirm', 'secret999');
  await p.click('button[type=submit]');
  await p.waitForSelector('text=মেলেনি');
  assert(true, 'password mismatch is rejected');
  await p.fill('#su-confirm', 'secret123');
  await Promise.all([p.waitForURL('**/settings/structure'), p.click('button[type=submit]')]);
  assert(true, 'account created, goes straight to the ইউনিট page');

  // ---- units per ledger (each ledger has its own list; names may repeat across ledgers)
  await p.waitForSelector('[data-testid=units-tab-SODOSSO]');
  await p.fill('#unit-names', 'ইউনিট ১\nইউনিট ২');
  await p.click('[data-testid=add-units]');
  await p.waitForSelector('text=২টি ইউনিট যুক্ত হয়েছে');
  await p.click('[data-testid=units-tab-SATHI]');
  await p.fill('#unit-names', 'ইউনিট ১\nইউনিট ২\nইউনিট ৩');
  await p.click('[data-testid=add-units]');
  await p.waitForSelector('text=৩টি ইউনিট যুক্ত হয়েছে');
  await p.waitForFunction(() => document.querySelectorAll('[data-testid=unit-name]').length === 3); // the list reloads after the toast
  const sathiUnits = await p.locator('[data-testid=unit-name]').allTextContents();
  assert(JSON.stringify(sathiUnits) === JSON.stringify(['ইউনিট ১', 'ইউনিট ২', 'ইউনিট ৩']), 'সাথী: 3 units (same names as সদস্য allowed)');
  await p.fill('#unit-names', 'ইউনিট ১');
  await p.click('[data-testid=add-units]');
  await p.waitForSelector('text=ইতোমধ্যে আছে');
  assert(true, 'duplicate name inside one ledger refused');
  await p.click('button[aria-label="ইউনিট ৩ উপরে"]');
  await p.waitForFunction(() => [...document.querySelectorAll('[data-testid=unit-name]')].map((e) => e.textContent).join('|') === 'ইউনিট ১|ইউনিট ৩|ইউনিট ২');
  assert(true, 'unit order changed with ▲');
  assert((await p.textContent('[data-testid=units-tab-SODOSSO]')).includes('২') && (await p.textContent('[data-testid=units-tab-KORMI]')).includes('০'), 'tab counts per ledger');
  const sathiApi = (await (await p.request.get(base + '/api/ledgers/sathi/units')).json()).units;
  const sodossoApi = (await (await p.request.get(base + '/api/ledgers/sodosso/units')).json()).units;
  assert(sathiApi.filter((u) => u.ledgerType).length === 3 && sodossoApi.filter((u) => u.ledgerType).length === 2, 'each ledger API lists only its own units');
  await p.screenshot({ path: S + 'p1-units.png', fullPage: true });

  await p.goto(base + '/dashboard');
  assert((await p.locator('h1').textContent()).includes('রেডিয়্যান্ট একাডেমি'), 'dashboard shows the account name');
  const nav = await p.locator('aside nav').first().textContent();
  const LEDGERS = ['সেক্রেটারিয়েট লেজার', 'দায়িত্বশীল বৈঠক লেজার', 'সদস্য লেজার', 'সাথী লেজার', 'কর্মী লেজার'];
  assert(LEDGERS.every((l) => nav.includes(l)) && nav.indexOf(LEDGERS[0]) < nav.indexOf(LEDGERS[1]) && nav.indexOf(LEDGERS[1]) < nav.indexOf(LEDGERS[2]), 'account sees all five ledgers, সেক্রেটারিয়েট and দায়িত্বশীল বৈঠক first');
  const dash = await p.locator('main').textContent();
  assert(dash.includes('মোট জনশক্তি') && (await p.locator('[data-testid=workforce-total]').textContent()).includes('০ জন'), 'dashboard: total workforce');
  const counts = await p.locator('[data-testid^=workforce-]:not([data-testid=workforce-total])').allTextContents();
  assert(['সেক্রেটারিয়েট সংখ্যা', 'দায়িত্বশীল সংখ্যা', 'সদস্য সংখ্যা', 'সাথী সংখ্যা', 'কর্মী সংখ্যা'].every((t, i) => counts[i]?.startsWith(t)), `dashboard: a count for each ledger (${counts.join(' | ')})`);
  const buttons = await p.locator('[data-testid=ledger-button]').allTextContents();
  assert(JSON.stringify(buttons) === JSON.stringify(LEDGERS), `dashboard: one button per ledger (${buttons.join(' | ')})`);
  assert(!['সাম্প্রতিক কার্যক্রম', 'এ মাসের', 'দ্রুত কাজ', 'চলতি মাস'].some((t) => dash.includes(t)) && !/ইউনিট/.test(dash), 'dashboard: no units, monthly attendance or recent activity');
  assert(!dash.includes('পরবর্তী ধাপে যুক্ত হবে'), 'no stale "coming in a later phase" text');
  await p.screenshot({ path: S + 'p1-dashboard.png', fullPage: true });

  // ---- duplicate username (API)
  const dup = await p.request.post(base + '/api/auth/signup', { ...H, data: { level: 'SHAKHA', rootName: 'অন্য', username: user.toUpperCase(), password: 'secret123', confirmPassword: 'secret123', children: [] } });
  assert(dup.status() === 409, `duplicate username (case-insensitive) refused (${dup.status()})`);

  // ---- older multi-level structure (accounts created before the flat units) still manageable
  const lctx = await b.newContext({ viewport: { width: 1280, height: 860 } });
  const lp = await lctx.newPage();
  lp.on('pageerror', (e) => errors.push(e.message));
  const lr = await lp.request.post(base + '/api/auth/signup', { ...H, data: { level: 'SHAKHA', rootName: 'পুরোনো কাঠামো', username: user + 'l', password: 'secret123', confirmPassword: 'secret123',
    children: [{ name: 'উত্তর থানা', children: [{ name: 'ইসিই', children: [{ name: 'শহিদুল হল' }] }, { name: 'মেকানিক্যাল' }] }, { name: 'দক্ষিণ থানা' }] } });
  assert(lr.status() === 201, 'older multi-level account (API)');
  {
  const p = lp;
  await p.goto(base + '/settings/structure');
  await p.waitForSelector('text=পুরোনো স্তরভিত্তিক কাঠামো');
  await p.waitForSelector('text=শহিদুল হল');
  await p.click('button[aria-label="দক্ষিণ থানা-এর অধীনে যুক্ত করুন"]');
  await p.fill('input[aria-label="ওয়ার্ড 1-এর নাম"]', 'সিভিল');
  await p.click('text=আরও যুক্ত করুন');
  await p.fill('input[aria-label="ওয়ার্ড 2-এর নাম"]', 'আবাসিক');
  await p.click('role=dialog >> text=সংরক্ষণ');
  await p.waitForSelector('text=আবাসিক');
  assert(true, 'two wards added under দক্ষিণ থানা');
  await p.click('button[aria-label="সিভিল নাম পরিবর্তন"]');
  await p.fill('input[aria-label="নতুন নাম"]', 'সিভিল ইঞ্জিনিয়ারিং');
  await p.click('role=dialog >> text=সংরক্ষণ');
  await p.waitForSelector('text=সিভিল ইঞ্জিনিয়ারিং');
  assert(true, 'unit renamed');
  await p.click('button[aria-label="আবাসিক বাদ দিন"]');
  await p.click('text=স্থায়ীভাবে মুছুন');
  await p.waitForSelector('text=আবাসিক', { state: 'detached' });
  assert(true, 'empty unit deleted permanently');
  await p.click('button[aria-label="মেকানিক্যাল বাদ দিন"]');
  await p.click('role=dialog >> text=আর্কাইভ করুন');
  await p.waitForSelector('text=মেকানিক্যাল', { state: 'detached' });
  assert(true, 'unit archived (hidden by default)');
  await p.check('text=আর্কাইভ করা ইউনিট দেখান');
  await p.waitForSelector('text=মেকানিক্যাল');
  await p.locator('button:has-text("পুনরুদ্ধার")').first().click();
  await p.click('role=dialog >> text=পুনরুদ্ধার করুন');
  await p.waitForFunction(() => ![...document.querySelectorAll('main button')].some((x) => x.textContent.includes('পুনরুদ্ধার')));
  // With nothing archived any more, the "show archived" toggle disappears.
  await p.waitForSelector('text=আর্কাইভ করা ইউনিট দেখান', { state: 'detached' });
  await p.waitForSelector('text=মেকানিক্যাল');
  assert(true, 'archived unit restored');
  const units = (await (await p.request.get(base + '/api/ledgers/sathi/units')).json()).units;
  assert(units.length === 7 && units.some((u) => u.name === 'সিভিল ইঞ্জিনিয়ারিং') && !units.some((u) => u.name === 'আবাসিক'), `API reflects the structure (${units.length} units)`);
  }
  await lctx.close();

  // ---- dashboard ledger button opens the ledger
  await p.goto(base + '/dashboard');
  await p.locator('[data-testid=ledger-button]', { hasText: 'দায়িত্বশীল বৈঠক লেজার' }).click();
  await p.waitForURL(/\/ledger\/dayittoshil$/);
  await p.waitForSelector('[data-testid=take-controls]');
  assert(true, 'dashboard button opens the দায়িত্বশীল বৈঠক ledger');

  // ---- logout / wrong password / login
  await p.click('text=লগআউট');
  await p.waitForURL('**/login');
  assert((await p.request.get(base + '/api/ledgers/sathi/units')).status() === 401, 'session revoked after logout');
  await p.fill('#username', user); await p.fill('#password', 'wrongpass1');
  await p.click('button[type=submit]');
  const err = await (await p.waitForSelector('[role=alert]')).textContent();
  assert(err.length > 0, 'wrong password shows an error');
  await p.fill('#password', 'secret123');
  await Promise.all([p.waitForURL('**/dashboard'), p.click('button[type=submit]')]);
  assert(true, 'login with the correct password');

  // ---- level-based ledgers: a ওয়ার্ড account only has the কর্মী ledger
  const wctx = await b.newContext({ viewport: { width: 1280, height: 860 } });
  const wp = await wctx.newPage();
  wp.on('pageerror', (e) => errors.push(e.message));
  const wr = await wp.request.post(base + '/api/auth/signup', { ...H, data: { level: 'WARD', rootName: 'পরীক্ষা ওয়ার্ড', username: user + 'w', password: 'secret123', confirmPassword: 'secret123', children: [{ name: 'পরীক্ষা উপশাখা' }] } });
  assert(wr.status() === 201, 'ওয়ার্ড-level account created');
  await wp.goto(base + '/dashboard');
  const wnav = await wp.locator('aside nav').first().textContent();
  assert(wnav.includes('কর্মী লেজার') && !wnav.includes('সাথী লেজার') && !wnav.includes('সদস্য লেজার'), 'ওয়ার্ড account sees only the কর্মী ledger');
  const r404 = await wp.goto(base + '/ledger/sathi/members');
  assert(r404.status() === 404, 'ওয়ার্ড account cannot open the সাথী ledger');
  assert((await wp.request.get(base + '/api/ledgers/sathi/members')).status() >= 400, 'ওয়ার্ড account: সাথী ledger API refused');
  await wctx.close();

  // ---- mobile
  const m = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await m.addCookies(await ctx.cookies());
  const mp = await m.newPage();
  await mp.goto(base + '/settings/structure');
  await mp.waitForSelector('[data-testid=units-tab-SATHI]');
  assert((await mp.evaluate(() => document.documentElement.scrollWidth)) <= 390, 'mobile structure page has no horizontal scroll');
  await m.close();

  console.log('console/page errors:', errors);
  await b.close();
  if (errors.length) process.exit(2);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
