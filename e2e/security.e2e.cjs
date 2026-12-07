// Security browser E2E (Phase 6). Usage:
//   BASE_URL=http://localhost:3000 [BASE_URL_NO_SIGNUP=http://localhost:3001] node e2e/security.e2e.cjs
// BASE_URL must run with ALLOW_SIGNUP=true (to seed data); the optional second
// server runs with ALLOW_SIGNUP unset/false to check the closed sign-up UI.
const { chromium } = require('playwright');
const fs = require('fs');
const S = __dirname + '/.output/';
fs.mkdirSync(S, { recursive: true });
const base = process.env.BASE_URL || 'http://localhost:3000';
const closed = process.env.BASE_URL_NO_SIGNUP;
const user = 'sx' + Date.now().toString(36);
const log = (...a) => console.log('•', ...a);
function assert(c, m) { if (!c) throw new Error('ASSERT: ' + m); log('ok', m); }
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
const [Y, M] = today.split('-').map(Number);

const X = {
  unit: '<img src=x onerror="window.__xss=1">ইউনিট',
  member: '<script>window.__xss=2</script>সাথী',
  programme: '"><svg onload=window.__xss=3>প্রোগ্রাম',
  note: '<img src=x onerror=window.__xss=4>নোট',
  title: '<iframe srcdoc="<script>parent.__xss=5</script>">',
  comment: '<img src=x onerror=window.__xss=6>মন্তব্য',
};

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1366, height: 900 } });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && !/status of (409|400|401)/.test(m.text()) && errors.push(m.text()));
  const H = { headers: { origin: base } };

  // ---- seed data containing XSS payloads through the normal APIs
  let r = await p.request.post(base + '/api/auth/signup', { ...H, data: {
    level: 'SHAKHA', rootName: 'নিরাপত্তা শাখা', username: user, password: 'secret123', confirmPassword: 'secret123',
    children: [{ name: X.unit, children: [{ name: 'ওয়ার্ড ১' }] }] } });
  assert(r.status() === 201, 'account created');
  const units = (await (await p.request.get(base + '/api/ledgers/sathi/units')).json()).units;
  const evilUnit = units.find((u) => u.name.includes('ইউনিট'));
  const m = await (await p.request.post(base + '/api/ledgers/sathi/members', { ...H, data: { orgUnitId: evilUnit.id, name: X.member, joiningDate: today } })).json();
  const prog = await (await p.request.post(base + '/api/ledgers/sathi/programmes', { ...H, data: { name: X.programme, description: X.note } })).json();
  const sess = await (await p.request.post(base + '/api/ledgers/sathi/sessions', { ...H, data: { programmeId: prog.id, heldOn: today, title: X.title } })).json();
  await p.request.post(base + `/api/sessions/${sess.id}/attendance`, { ...H, data: { changes: [{ memberId: m.id, status: 'LATE', note: X.comment, expectedVersion: null }] } });
  await p.request.post(base + '/api/ledgers/sathi/report-notes', { ...H, data: { year: Y, month: M, kind: 'SIDDHANTO', content: X.note } });

  // ---- visit every page that renders those values
  const pages = [
    ['/dashboard', 'text=সাম্প্রতিক কার্যক্রম'],
    ['/settings/structure', `text=${'ইউনিট'}`],
    ['/ledger/sathi/members', '[data-member], td'],
    [`/ledger/sathi/members/${m.id}`, 'text=সম্পূর্ণ ইতিহাস'],
    ['/ledger/sathi/by-unit', 'text=সাংগঠনিক স্তরভিত্তিক তালিকা'],
    ['/ledger/sathi/programmes', 'li'],
    ['/ledger/sathi/sessions', 'text=মোট ১টি সেশন'],
    [`/ledger/sathi/sessions/${sess.id}`, '[role=row][data-member]'],
    ['/ledger/sathi/monthly', '[data-testid=matrix]'],
    [`/ledger/sathi?programme=${prog.id}&date=${today}`, '[data-testid=take-row]'],
    ['/ledger/sathi/multi-month', '[data-testid=matrix]'],
    [`/ledger/sathi/report-preview?kind=monthly&year=${Y}&month=${M}`, 'iframe'],
  ];
  for (const [path, sel] of pages) {
    await p.goto(base + path);
    await p.waitForSelector(sel);
    await p.waitForTimeout(400);
    const fired = await p.evaluate(() => window.__xss);
    assert(fired === undefined, `no script execution on ${path.split('?')[0]}`);
  }
  // payloads are shown as text
  await p.goto(base + '/ledger/sathi/members');
  await p.waitForSelector('td');
  assert((await p.locator('td a', { hasText: '<script>window.__xss=2</script>সাথী' }).count()) === 1, 'member name rendered literally as text');
  await p.goto(base + `/ledger/sathi/report-preview?kind=monthly&year=${Y}&month=${M}`);
  const frame = p.frameLocator('iframe[title="রিপোর্ট প্রিভিউ"]');
  await frame.locator('h1').waitFor();
  assert((await frame.locator('body').textContent()).includes('<img src=x onerror=window.__xss=4>নোট'), 'report preview shows the note literally');
  assert((await frame.locator('body').textContent()).includes(X.comment), 'report preview shows the মন্তব্য literally');
  await p.goto(base + '/ledger/sathi/monthly');
  await p.waitForSelector('[data-testid=row-comment]');
  assert((await p.locator('[data-testid=row-comment]').first().textContent()).includes(X.comment), 'monthly report shows the মন্তব্য literally');
  const ifr = await p.$('iframe[title="রিপোর্ট প্রিভিউ"]');
  assert((await ifr.getAttribute('sandbox')) === '', 'preview iframe is fully sandboxed');
  // history dialog renders who/what safely
  await p.goto(base + `/ledger/sathi/sessions/${sess.id}`);
  await p.locator('button[aria-label$="পরিবর্তনের ইতিহাস"]').first().click();
  await p.waitForSelector('role=dialog >> li');
  assert((await p.evaluate(() => window.__xss)) === undefined, 'no script execution in history dialog');
  await p.keyboard.press('Escape');

  // ---- password change UI
  await p.goto(base + '/settings/account');
  await p.fill('#cp-current', 'wrong9999');
  await p.fill('#cp-new', 'newSecret99'); await p.fill('#cp-confirm', 'newSecret99');
  await p.click('button:has-text("পাসওয়ার্ড পরিবর্তন করুন")');
  await p.waitForSelector('text=বর্তমান পাসওয়ার্ড সঠিক নয়');
  log('ok wrong current password rejected in UI');
  await p.fill('#cp-current', 'secret123');
  await p.click('button:has-text("পাসওয়ার্ড পরিবর্তন করুন")');
  await p.waitForSelector('text=পাসওয়ার্ড পরিবর্তন হয়েছে');
  await p.screenshot({ path: S + 'p6-account-settings.png' });
  await p.click('text=লগআউট');
  await p.waitForURL('**/login');
  await p.fill('#username', user); await p.fill('#password', 'secret123');
  await p.click('button[type=submit]');
  await p.waitForSelector('text=ইউজারনেম বা পাসওয়ার্ড সঠিক নয়');
  log('ok old password no longer works');
  await p.fill('#password', 'newSecret99');
  await p.click('button[type=submit]');
  await p.waitForURL('**/dashboard');
  log('ok new password works');
  await p.waitForSelector('text=পাসওয়ার্ড পরিবর্তন');
  log('ok password change appears in recent activity');

  // ---- sign-up closed (second server with ALLOW_SIGNUP unset)
  if (closed) {
    const cp = await (await b.newContext()).newPage();
    await cp.goto(closed + '/login');
    await cp.waitForSelector('#username');
    assert((await cp.locator('a[href="/signup"]').count()) === 0, 'login page hides the sign-up link when sign-up is off');
    await cp.goto(closed + '/signup');
    await cp.waitForSelector('text=নতুন অ্যাকাউন্ট খোলা বন্ধ');
    assert((await cp.locator('#rootName').count()) === 0, 'sign-up form not rendered when sign-up is off');
    const api = await cp.request.post(closed + '/api/auth/signup', { headers: { origin: closed }, data: { level: 'UPOSHAKHA', rootName: 'x', username: 'blocked' + Date.now(), password: 'secret123', confirmPassword: 'secret123' } });
    assert(api.status() === 403, 'sign-up API refuses with 403 when sign-up is off');
    await cp.screenshot({ path: S + 'p6-signup-closed.png' });
  } else log('skip closed-signup checks (BASE_URL_NO_SIGNUP not set)');

  console.log('console/page errors:', errors);
  await b.close();
  if (errors.length) process.exit(2);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
