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

  // ---- sign-up wizard (dynamic hierarchy)
  await p.goto(base + '/signup');
  await p.click('text=পরবর্তী ধাপ');
  assert((await p.locator('[role=alert]').count()) >= 1, 'step 1 requires choosing a level');
  await p.selectOption('#level', 'SHAKHA');
  await p.click('text=পরবর্তী ধাপ');
  await p.fill('#rootName', 'রেডিয়্যান্ট একাডেমি');
  await p.locator('input[type=number]').first().fill('2');
  const th = p.locator('input[placeholder="থানার নাম"]');
  await th.nth(0).fill('উত্তর থানা'); await th.nth(1).fill('দক্ষিণ থানা');
  await p.locator('button[aria-expanded]').first().click();
  await p.locator('input[type=number]').nth(1).fill('2');
  const wd = p.locator('input[placeholder="ওয়ার্ডের নাম"]');
  await wd.nth(0).fill('ইসিই'); await wd.nth(1).fill('মেকানিক্যাল');
  await p.locator('button[aria-expanded]').nth(1).click();
  await p.locator('input[type=number]').nth(2).fill('1');
  await p.locator('input[placeholder="উপশাখার নাম"]').first().fill('শহিদুল হল');
  await p.click('text=পরবর্তী ধাপ');
  await p.waitForSelector('#su-username');
  const summary = (await p.locator('body').textContent()).replace(/\s+/g, ' ');
  assert(summary.includes('শাখা: রেডিয়্যান্ট একাডেমি') && summary.includes('থানা ২টি') && summary.includes('ওয়ার্ড ২টি') && summary.includes('উপশাখা ১টি'), 'summary step shows the root and unit counts per level');
  await p.fill('#su-username', user);
  await p.fill('#su-password', 'secret123');
  await p.fill('#su-confirm', 'secret999');
  await p.click('button[type=submit]');
  await p.waitForSelector('text=মেলেনি');
  assert(true, 'password mismatch is rejected');
  await p.fill('#su-confirm', 'secret123');
  await Promise.all([p.waitForURL('**/dashboard'), p.click('button[type=submit]')]);
  assert((await p.locator('h1').textContent()).includes('রেডিয়্যান্ট একাডেমি'), 'account created, dashboard shows the শাখা name');
  const nav = await p.locator('aside nav').first().textContent();
  assert(['সদস্য লেজার', 'সাথী লেজার', 'কর্মী লেজার'].every((l) => nav.includes(l)), 'শাখা account sees all three ledgers');
  const dash = await p.locator('main').textContent();
  assert(['চলতি মাস', 'মোট জনশক্তি', 'সাম্প্রতিক কার্যক্রম', 'দ্রুত কাজ'].every((t) => dash.includes(t)), 'dashboard: current month, total workforce, recent activity, quick actions');
  assert((await p.locator('[data-testid=month-attendance]').count()) === 3 && dash.includes('এ মাসে এখনো কোনো প্রোগ্রাম হয়নি'), 'dashboard: attendance summary per ledger (empty month)');
  assert(!dash.includes('পরবর্তী ধাপে যুক্ত হবে'), 'no stale "coming in a later phase" text');
  await p.screenshot({ path: S + 'p1-dashboard.png', fullPage: true });

  // ---- duplicate username (API)
  const dup = await p.request.post(base + '/api/auth/signup', { ...H, data: { level: 'SHAKHA', rootName: 'অন্য', username: user.toUpperCase(), password: 'secret123', confirmPassword: 'secret123', children: [] } });
  assert(dup.status() === 409, `duplicate username (case-insensitive) refused (${dup.status()})`);

  // ---- structure management
  await p.goto(base + '/settings/structure');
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
  await p.click('text=আর্কাইভ করুন');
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

  // ---- dashboard activity (audit log)
  await p.goto(base + '/dashboard');
  const activity = (await p.locator('ul li').allTextContents()).join(' | ');
  assert(activity.length > 0, 'dashboard shows recent activity');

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
  await mp.waitForSelector('text=শহিদুল হল');
  assert((await mp.evaluate(() => document.documentElement.scrollWidth)) <= 390, 'mobile structure page has no horizontal scroll');
  await m.close();

  console.log('console/page errors:', errors);
  await b.close();
  if (errors.length) process.exit(2);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
