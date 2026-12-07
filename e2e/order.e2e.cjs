// Drag-to-reorder (manual list order) browser E2E. Usage: BASE_URL=http://localhost:3000 node e2e/order.e2e.cjs
// Requires a running production server (ALLOW_SIGNUP=true) and Playwright with Chromium.
// Checks: mouse drag, ▲/▼ buttons, keyboard arrows, save + reload, unsaved state, cancel,
// the order in the list / attendance sheet / monthly report, and a phone-width layout.
const { chromium } = require('playwright');
const fs = require('fs');
const S = __dirname + '/.output/';
fs.mkdirSync(S, { recursive: true });
const base = process.env.BASE_URL || 'http://localhost:3000';
const user = 'or' + Date.now().toString(36);
const log = (...a) => console.log('•', ...a);
function assert(c, m) { if (!c) throw new Error('ASSERT: ' + m); log('ok', m); }
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
const [Y, M] = today.split('-').map(Number);
const NAMES = ['সাথী এক', 'সাথী দুই', 'সাথী তিন', 'সাথী চার', 'সাথী পাঁচ', 'সাথী ছয়'];

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1366, height: 900 } });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const H = { headers: { origin: base } };

  // ---- account with a single unit (no sub-units) + 6 people, added in this order
  let r = await p.request.post(base + '/api/auth/signup', { ...H, data: { level: 'SHAKHA', rootName: 'ক্রম পরীক্ষা', username: user, password: 'secret123', confirmPassword: 'secret123', children: [] } });
  assert(r.status() === 201, 'account created (one unit)');
  const units = (await (await p.request.get(base + '/api/ledgers/sathi/units')).json()).units;
  r = await p.request.post(base + '/api/ledgers/sathi/members/bulk', { ...H, data: { rows: NAMES.map((name) => ({ orgUnitId: units[0].id, name, joiningDate: `${today.slice(0, 8)}01` })) } });
  assert(r.status() === 201, '6 members created');
  const names = async () => p.locator('[data-testid=order-name]').allTextContents();

  // ---- list page has the button; new people are in the order they were added
  await p.goto(base + '/ledger/sathi/members'); await p.waitForLoadState('networkidle');
  await p.click('[data-testid=arrange-order]');
  await p.waitForURL('**/ledger/sathi/order'); await p.waitForSelector('[data-testid=order-row]');
  assert(JSON.stringify(await names()) === JSON.stringify(NAMES), 'order page shows people in the order they were added');
  assert((await p.textContent('[data-testid=order-status]')).includes('সংরক্ষিত') && await p.isDisabled('[data-testid=order-save]'), 'nothing to save yet');

  // ---- mouse drag: "সাথী পাঁচ" (5th) to the top
  const handle = p.locator('[data-testid=drag-handle]').nth(4);
  const hb = await handle.boundingBox();
  const top = await p.locator('[data-testid=order-row]').first().boundingBox();
  await p.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await p.mouse.down();
  for (let y = hb.y + hb.height / 2; y > top.y + 4; y -= 12) await p.mouse.move(hb.x + hb.width / 2, y);
  await p.mouse.move(hb.x + hb.width / 2, top.y + 2);
  await p.mouse.up();
  let now = await names();
  assert(now[0] === 'সাথী পাঁচ' && now.length === 6, `mouse drag moved সাথী পাঁচ to the top (${now.join(', ')})`);
  assert((await p.textContent('[data-testid=order-status]')).includes('করা হয়নি') && !(await p.isDisabled('[data-testid=order-save]')), 'shows unsaved changes');
  await p.screenshot({ path: S + 'order-desktop.png' });

  // ---- ▼ button and keyboard
  await p.click('button[aria-label="সাথী এক এক ধাপ নিচে"]');
  now = await names();
  assert(now.indexOf('সাথী এক') === 2, '▼ moves one step down');
  await p.locator('button[aria-label^="সাথী ছয়: টেনে সরান"]').focus();
  await p.keyboard.press('ArrowUp');
  now = await names();
  assert(now.indexOf('সাথী ছয়') === 4, 'ArrowUp on the handle moves one step up');

  // ---- cancel restores, then redo and save
  await p.click('text=বাতিল');
  assert(JSON.stringify(await names()) === JSON.stringify(NAMES), 'বাতিল restores the saved order');
  await p.click('button[aria-label="সাথী তিন এক ধাপ উপরে"]');
  await p.click('button[aria-label="সাথী তিন এক ধাপ উপরে"]');
  const want = await names();
  assert(want[0] === 'সাথী তিন', 'সাথী তিন moved to the top with ▲ twice');
  await p.click('[data-testid=order-save]');
  await p.waitForSelector('text=ক্রম সংরক্ষিত হয়েছে');
  assert((await p.textContent('[data-testid=order-status]')).includes('সংরক্ষিত'), 'saved');
  await p.reload(); await p.waitForSelector('[data-testid=order-row]');
  assert(JSON.stringify(await names()) === JSON.stringify(want), 'order persists after reload');

  // ---- same order in the list, the attendance sheet and the monthly report
  await p.goto(base + '/ledger/sathi/members'); await p.waitForLoadState('networkidle');
  const listNames = (await p.locator('table tbody tr td:nth-child(3) a').allTextContents()).map((t) => t.trim());
  assert(JSON.stringify(listNames) === JSON.stringify(want), 'member list uses the saved order');
  const prog = await (await p.request.post(base + '/api/ledgers/sathi/programmes', { ...H, data: { name: 'বৈঠক' } })).json();
  const ses = await (await p.request.post(base + '/api/ledgers/sathi/sessions', { ...H, data: { programmeId: prog.id, heldOn: today } })).json();
  const sheet = await (await p.request.get(base + `/api/sessions/${ses.id}/sheet`)).json();
  assert(JSON.stringify(sheet.rows.map((x) => x.name)) === JSON.stringify(want), 'attendance sheet uses the saved order');
  const rep = await (await p.request.get(base + `/api/ledgers/sathi/reports/monthly?year=${Y}&month=${M}`)).json();
  assert(JSON.stringify(rep.rows.map((x) => x.name)) === JSON.stringify(want), 'monthly report uses the saved order');
  const html = await (await p.request.get(base + `/api/ledgers/sathi/reports/monthly?year=${Y}&month=${M}&format=print`)).text();
  const at = want.map((n) => html.indexOf(n));
  assert(at.every((x, i) => x > 0 && (i === 0 || x > at[i - 1])), 'print / PDF view uses the saved order');

  // ---- phone width: handles are touch-ready, buttons work, no sideways scroll
  const phone = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await phone.addCookies(await ctx.cookies());
  const ph = await phone.newPage();
  ph.on('pageerror', (e) => errors.push(e.message));
  await ph.goto(base + '/ledger/sathi/order'); await ph.waitForSelector('[data-testid=order-row]');
  assert((await ph.locator('[data-testid=drag-handle]').first().evaluate((e) => getComputedStyle(e).touchAction)) === 'none', 'drag handle does not scroll the page on touch (touch-action: none)');
  const sw = await ph.evaluate(() => document.documentElement.scrollWidth);
  assert(sw <= 390, `no horizontal scroll at 390 px (${sw})`);
  await ph.locator('button[aria-label="সাথী তিন এক ধাপ নিচে"]').tap();
  assert((await ph.locator('[data-testid=order-name]').allTextContents())[1] === 'সাথী তিন', '▼ works by tap on a phone');
  // Real finger drag (Chrome touch events → pointer events): last person to the top.
  const cdp = await phone.newCDPSession(ph);
  const fh = await ph.locator('[data-testid=drag-handle]').last().boundingBox();
  const ft = await ph.locator('[data-testid=order-row]').first().boundingBox();
  const x = fh.x + fh.width / 2;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: fh.y + fh.height / 2 }] });
  for (let y = fh.y + fh.height / 2; y > ft.y + 4; y -= 10) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: ft.y + 2 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const fingers = await ph.locator('[data-testid=order-name]').allTextContents();
  const lastBefore = want[want.length - 1] === 'সাথী তিন' ? want[want.length - 2] : want[want.length - 1];
  assert(fingers[0] === lastBefore && fingers.length === 6, `finger drag moved ${lastBefore} to the top (${fingers.join(', ')})`);
  const save = await ph.locator('[data-testid=order-save]').boundingBox();
  assert(save && save.y + save.height <= 844, 'save bar is visible on a phone');
  await ph.screenshot({ path: S + 'order-390.png' });
  await phone.close();

  // ---- API guards
  const anon = await b.newContext();
  assert((await anon.request.get(base + '/api/ledgers/sathi/members/order')).status() === 401, 'order API needs login');
  await anon.close();
  r = await p.request.put(base + '/api/ledgers/sathi/members/order', { headers: { origin: 'https://evil.example' }, data: { ids: [sheet.rows[0].memberId] } });
  assert(r.status() === 403, 'cross-site PUT is refused (CSRF)');

  assert(errors.length === 0, `no page errors (${errors.join(' | ')})`);
  await b.close();
  console.log('\nORDER E2E: ALL PASSED');
})().catch((e) => { console.error(e); process.exit(1); });
