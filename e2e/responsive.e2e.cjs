// Responsive E2E (Phase 6, step 6): every important page at 390 / 768 / 1024 / 1366 / 1920 px,
// with real interactions, layout measurements, console / network error capture and screenshots.
//
//   BASE_URL=http://localhost:3000 [BASE_URL_LARGE=http://localhost:3001] node e2e/responsive.e2e.cjs
//
// BASE_URL must allow sign-up (a fresh account is seeded through the API). BASE_URL_LARGE is optional:
// a server on the performance dataset (scripts/perf/seed.mjs, user LARGE_USER / LARGE_PASSWORD), used
// read-only to check large tables. Screenshots and a JSON summary go to e2e/.output/responsive/.
const { chromium } = require('playwright');
const fs = require('fs');
const S = __dirname + '/.output/responsive/';
fs.mkdirSync(S, { recursive: true });
const base = process.env.BASE_URL || 'http://localhost:3000';
const large = process.env.BASE_URL_LARGE;
const LARGE_USER = process.env.LARGE_USER || 'perf';
const LARGE_PASSWORD = process.env.LARGE_PASSWORD || 'secret123';
const PASSWORD = 'secret123';
const user = 'rs' + Date.now().toString(36);
const VIEWPORTS = [
  { id: 'mobile-390', width: 390, height: 844, touch: true },
  { id: 'tablet-768', width: 768, height: 1024, touch: true },
  { id: 'tablet-1024', width: 1024, height: 768, touch: true },
  { id: 'desktop-1366', width: 1366, height: 768, touch: false },
  { id: 'desktop-1920', width: 1920, height: 1080, touch: false },
];
const only = (process.env.ONLY_VIEWPORTS || '').split(',').filter(Boolean);
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
const [Y, M, D] = today.split('-').map(Number);
const pad = (n) => String(n).padStart(2, '0');
const prevMonth = M === 1 ? `${Y - 1}-12` : `${Y}-${pad(M - 1)}`;

const results = {}; // viewport -> [{ page, ok, problems[], warnings[], info }]
let failures = 0;
const log = (...a) => console.log('•', ...a);

// ---------------------------------------------------------------- in-page layout audit
async function audit(p) {
  return p.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const out = { vw, docScrollWidth: document.documentElement.scrollWidth, overflowers: [], offscreen: [], clipped: [], squeezed: [], smallTargets: 0 };
    const scrollParent = (el) => {
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        const ox = getComputedStyle(a).overflowX;
        if (ox === 'auto' || ox === 'scroll' || ox === 'hidden' || ox === 'clip') return a;
      }
      return null;
    };
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
    };
    const desc = (el) => {
      const t = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
      return `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${el.dataset.testid ? `[${el.dataset.testid}]` : ''} "${t}"`;
    };
    for (const el of document.body.querySelectorAll('*')) {
      if (!visible(el) || el.closest('[aria-hidden=true]')) continue;
      const r = el.getBoundingClientRect();
      const sp = scrollParent(el);
      // Something sticking out of the page horizontally (not inside a horizontal scroller).
      if (!sp && (r.right > vw + 1 || r.left < -1) && out.overflowers.length < 8) out.overflowers.push(`${desc(el)} [${Math.round(r.left)}..${Math.round(r.right)}]`);
      const interactive = el.matches('a[href], button, input, select, textarea, [role=button], [role=tab]');
      if (interactive && !sp && (r.right > vw + 1 || r.left < -1) && out.offscreen.length < 8) out.offscreen.push(desc(el));
      if (interactive && r.height < 32 && r.width < 32 && !el.matches('input[type=checkbox], input[type=radio]')) out.smallTargets++;
      // Text cut off without an ellipsis (clipped labels / headings).
      if (el.matches('button, a, th, td, label, h1, h2, h3, p, span, li, option') && el.childElementCount === 0) {
        const cs = getComputedStyle(el);
        if ((cs.overflowX === 'hidden' || cs.overflowX === 'clip') && cs.textOverflow !== 'ellipsis' && el.scrollWidth > el.clientWidth + 1 && out.clipped.length < 8) out.clipped.push(desc(el));
        // Bangla words broken into a narrow column (3+ lines in < 56px).
        const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
        const txt = (el.textContent || '').trim();
        if (txt.length > 6 && r.width < 56 && r.height > lh * 2.6 && out.squeezed.length < 8) out.squeezed.push(`${desc(el)} ${Math.round(r.width)}×${Math.round(r.height)}`);
      }
    }
    return out;
  });
}

// ---------------------------------------------------------------- per-viewport run
async function runViewport(browser, vp, seed) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: vp.touch && vp.width < 1024, hasTouch: vp.touch, acceptDownloads: true });
  const p = await ctx.newPage();
  const rec = (results[vp.id] = []);
  let cur = null;
  const consoleErrors = [];
  const badRequests = [];
  p.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  p.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));
  p.on('requestfailed', (r) => {
    const f = r.failure()?.errorText || '';
    // Aborted RSC prefetches / downloads on navigation are normal browser behaviour.
    if (f.includes('ERR_ABORTED') && (r.url().includes('_rsc=') || r.resourceType() === 'document' || r.resourceType() === 'other')) return;
    badRequests.push(`${r.method()} ${r.url().replace(base, '')} ${f}`);
  });
  p.on('response', (r) => r.status() >= 400 && badRequests.push(`${r.status()} ${r.request().method()} ${r.url().replace(base, '').replace(large || '#', '')}`));

  async function page(name, fn, { auditIt = true } = {}) {
    cur = { page: name, ok: true, problems: [], warnings: [], info: {} };
    rec.push(cur);
    const ce = consoleErrors.length, br = badRequests.length;
    try {
      await fn();
    } catch (e) {
      cur.ok = false;
      // Keep Playwright's "waiting for …" line so a timeout says what it was waiting for.
      const lines = e.message.split('\n');
      const waiting = lines.find((l) => /waiting for/.test(l));
      cur.problems.push('interaction failed: ' + lines[0] + (waiting ? ` [${waiting.replace(/\x1b\[[0-9;]*m/g, '').trim()}]` : ''));
      await p.screenshot({ path: `${S}${vp.id}-${name}-FAILED.png`, fullPage: true }).catch(() => {});
    }
    if (auditIt) {
      try {
        await p.waitForTimeout(150);
        const a = await audit(p);
        if (a.docScrollWidth > a.vw + 1) { cur.ok = false; cur.problems.push(`page scrolls horizontally (${a.docScrollWidth} > ${a.vw})`); }
        if (a.overflowers.length) { cur.ok = false; cur.problems.push('elements outside viewport: ' + a.overflowers.join('; ')); }
        if (a.offscreen.length) { cur.ok = false; cur.problems.push('unreachable controls: ' + a.offscreen.join('; ')); }
        if (a.clipped.length) cur.warnings.push('clipped text: ' + a.clipped.join('; '));
        if (a.squeezed.length) cur.warnings.push('squeezed text: ' + a.squeezed.join('; '));
        cur.info.smallTargets = a.smallTargets;
      } catch (e) {
        cur.problems.push('audit failed: ' + e.message.split('\n')[0]);
        cur.ok = false;
      }
      await p.screenshot({ path: `${S}${vp.id}-${name}.png`, fullPage: true }).catch(() => {});
    }
    const newConsole = consoleErrors.slice(ce), newBad = badRequests.slice(br);
    if (newConsole.length) { cur.ok = false; cur.problems.push('console errors: ' + newConsole.join(' | ').slice(0, 400)); }
    if (newBad.length) { cur.ok = false; cur.problems.push('failed requests: ' + newBad.join(' | ').slice(0, 400)); }
    if (!cur.ok) failures++;
    log(`${vp.id.padEnd(13)} ${cur.ok ? 'ok  ' : 'FAIL'} ${name}${cur.problems.length ? ' — ' + cur.problems.join(' / ') : ''}${cur.warnings.length ? ' [warn: ' + cur.warnings.join(' / ') + ']' : ''}`);
  }
  const need = (c, m) => { if (!c) throw new Error(m); };
  const inViewport = async (loc) => {
    const r = await loc.boundingBox();
    return r && r.x >= -1 && r.y >= -1 && r.x + r.width <= vp.width + 1 && r.y + r.height <= vp.height + 1;
  };
  async function download(trigger, kind) {
    const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 60_000 }), trigger()]);
    const file = `${S}${vp.id}-${dl.suggestedFilename()}`;
    await dl.saveAs(file);
    const head = fs.readFileSync(file).subarray(0, 4).toString('latin1');
    const size = fs.statSync(file).size;
    need(kind === 'pdf' ? head === '%PDF' : head.startsWith('PK'), `${kind} download is not a ${kind} (${head})`);
    cur.info[kind] = `${dl.suggestedFilename()} ${Math.round(size / 1024)} KB`;
  }
  const narrow = vp.width < 1024; // below Tailwind's lg breakpoint: hamburger menu + horizontal ledger menu

  // ---- login (real form)
  await page('login', async () => {
    await p.goto(base + '/login');
    await p.fill('#username', user).catch(async () => p.fill('input[name=username]', user));
    await p.fill('#password', PASSWORD).catch(async () => p.fill('input[type=password]', PASSWORD));
    await p.screenshot({ path: `${S}${vp.id}-login.png` });
    await Promise.all([p.waitForURL('**/dashboard'), p.click('button[type=submit]')]);
  }, { auditIt: false });

  await page('dashboard', async () => {
    await p.waitForLoadState('networkidle');
    need((await p.locator('main').textContent()).length > 20, 'dashboard empty');
  });

  // ---- navigation: drawer (narrow) or sidebar (wide)
  await page('navigation', async () => {
    if (narrow) {
      need(await p.locator('aside.lg\\:flex').isHidden(), 'desktop sidebar should be hidden');
      await p.click('button[aria-label="মেনু খুলুন"]');
      const drawer = p.locator('div.fixed.inset-0 aside');
      await drawer.waitFor();
      need(await inViewport(p.locator('button[aria-label="মেনু বন্ধ করুন"]')), 'drawer close button off-screen');
      await p.screenshot({ path: `${S}${vp.id}-nav-drawer.png` });
      await Promise.all([p.waitForURL('**/ledger/sathi**'), drawer.locator('a', { hasText: 'সাথী লেজার' }).click()]);
      await p.waitForTimeout(200);
      need((await drawer.count()) === 0, 'drawer did not close after navigation');
    } else {
      need(await p.locator('aside.lg\\:flex').isVisible(), 'sidebar not visible');
      await Promise.all([p.waitForURL('**/ledger/sathi**'), p.click('aside.lg\\:flex >> text=সাথী লেজার')]);
    }
    // Ledger ⋮ menu (top right): opens fully inside the screen; every item reachable.
    await p.click('[data-testid=ledger-menu]');
    const nav = p.locator('nav[aria-label="সাথী লেজার মেনু"]');
    await nav.waitFor();
    const box = await nav.boundingBox();
    need(box.x >= 0 && box.x + box.width <= vp.width + 1, `ledger menu off-screen (${Math.round(box.x)}..${Math.round(box.x + box.width)})`);
    cur.info.ledgerMenuItems = await nav.locator('a').count();
    const last = nav.locator('a', { hasText: 'Excel Import' });
    need(await inViewport(last), 'ledger menu item not visible');
    need((await nav.locator('a', { hasText: 'রিপোর্ট' }).count()) === 1, 'one রিপোর্ট item in the menu');
    await Promise.all([p.waitForURL('**/import**'), last.click()]);
    need((await nav.count()) === 0, 'ledger menu did not close after navigation');
  });

  // ---- member list: search, filter, card/table, add dialog
  await page('members', async () => {
    await p.goto(base + '/ledger/sathi/members');
    await p.waitForLoadState('networkidle');
    await p.fill('input[aria-label="খুঁজুন"]', 'মোহাম্মদ');
    await p.waitForFunction(() => document.body.textContent.includes('শাহরিয়ার'));
    await p.fill('input[aria-label="খুঁজুন"]', '');
    const link = p.locator('main a[href*="/members/"]:visible').first();
    need(await link.count(), 'no visible member link');
    cur.info.layout = (await p.locator('table:visible').count()) ? 'table' : 'cards';
  });
  await page('member-add-dialog', async () => {
    await p.click('button:has-text("নতুন সাথী")');
    const dlg = p.locator('role=dialog');
    await dlg.waitFor();
    const box = await dlg.boundingBox();
    need(box.width <= vp.width + 1, `dialog wider than screen (${box.width})`);
    await p.selectOption('#mf-unit', { index: 1 });
    await p.fill('#mf-name', `রেসপন্সিভ পরীক্ষা ${vp.width}`);
    const save = dlg.locator('button:has-text("সংরক্ষণ")');
    await save.scrollIntoViewIfNeeded();
    need(await inViewport(save), 'save button not reachable');
    await p.screenshot({ path: `${S}${vp.id}-member-add-dialog.png` });
    await save.click();
    await dlg.waitFor({ state: 'detached' });
    await p.fill('input[aria-label="খুঁজুন"]', `রেসপন্সিভ পরীক্ষা ${vp.width}`);
    await p.waitForFunction((t) => [...document.querySelectorAll('main a[href*="/members/"]')].some((a) => a.offsetParent && a.textContent.includes(t)), `রেসপন্সিভ পরীক্ষা ${vp.width}`);
    await p.fill('input[aria-label="খুঁজুন"]', '');
  });
  await page('member-detail', async () => {
    const link = p.locator('main a[href*="/members/"]:visible').first();
    const href = await link.getAttribute('href');
    const before = p.url();
    await link.click();
    await p.waitForURL('**/members/**').catch((e) => { throw new Error(`no navigation to ${href} (before ${before.replace(base, '')}, now ${p.url().replace(base, '')}): ${e.message.split('\n')[0]}`); });
    await p.locator('h1').first().waitFor({ timeout: 15_000 });
  });

  // Regression: tapping a member right after typing in the search box must open the member,
  // even when the detail page answers slowly (the debounced search must not send the user back).
  await page('search-then-open', async () => {
    await p.goto(base + '/ledger/sathi/members');
    await p.waitForLoadState('networkidle');
    const slow = /\/members\/[0-9a-f-]{36}/;
    await p.route(slow, async (route) => { await new Promise((r) => setTimeout(r, 1000)); await route.continue().catch(() => {}); });
    try {
      await p.fill('input[aria-label="খুঁজুন"]', 'মোহাম্মদ');
      await p.waitForURL(/q=/);
      await p.waitForLoadState('networkidle');
      need((await p.locator('main a[href*="/members/"]:visible').count()) >= 1, 'search found nothing');
      await p.fill('input[aria-label="খুঁজুন"]', 'মোহাম্মদ আব্দুল্লাহ');
      await p.locator('main a[href*="/members/"]:visible').first().click();
      await p.waitForURL(slow, { timeout: 10_000 });
      await p.waitForTimeout(800);
      need(slow.test(p.url()), `sent back to ${p.url().replace(base, '')}`);
    } finally {
      await p.unroute(slow);
    }
  }, { auditIt: false });
  await page('by-unit', async () => {
    await p.goto(base + '/ledger/sathi/by-unit');
    await p.waitForLoadState('networkidle');
  });
  await page('bulk-add', async () => {
    await p.goto(base + '/ledger/sathi/bulk-add');
    await p.waitForLoadState('networkidle');
    const name = p.locator('input[aria-label="সারি 1 নাম"]');
    await name.fill('পরীক্ষামূলক দীর্ঘ নাম মোহাম্মদ আব্দুল্লাহ');
    need((await name.inputValue()).startsWith('পরীক্ষামূলক'), 'bulk-add input not editable');
  });
  await page('import', async () => {
    await p.goto(base + '/ledger/sathi/import');
    await p.waitForLoadState('networkidle');
    const tpl = p.locator('a[href*="/template"]').first();
    if (await tpl.count()) await download(() => tpl.click(), 'xlsx');
  });
  await page('programmes', async () => {
    await p.goto(base + '/ledger/sathi/programmes');
    await p.waitForLoadState('networkidle');
    await p.click('button:has-text("নতুন প্রোগ্রাম")');
    const dlg = p.locator('role=dialog');
    await dlg.waitFor();
    need((await dlg.boundingBox()).width <= vp.width + 1, 'programme dialog wider than screen');
    const cancel = dlg.locator('button:has-text("বাতিল")');
    need(await inViewport(cancel), 'programme dialog buttons off-screen');
    await cancel.click();
  });
  await page('sessions', async () => {
    await p.goto(base + '/ledger/sathi/sessions');
    await p.waitForLoadState('networkidle');
    await p.click('button:has-text("নতুন সেশন")');
    const dlg = p.locator('role=dialog');
    await dlg.waitFor();
    need((await dlg.boundingBox()).width <= vp.width + 1, 'session dialog wider than screen');
    await p.screenshot({ path: `${S}${vp.id}-session-dialog.png` });
    await dlg.locator('button:has-text("বাতিল")').click();
    await p.click('button[aria-label="আগের মাস"]');
    await p.waitForLoadState('networkidle');
    await p.click('button[aria-label="পরের মাস"]');
    await p.waitForLoadState('networkidle');
  });
  await page('attendance-sheet', async () => {
    await p.goto(base + `/ledger/sathi/sessions/${seed.sessionIds[0]}`);
    await p.waitForSelector('[role=row][data-member]');
    const row = p.locator('[role=row][data-member]').nth(VIEWPORTS.findIndex((v) => v.id === vp.id) + 1);
    await row.scrollIntoViewIfNeeded();
    const btn = row.locator('button:text-is("ছুটি")');
    need(await inViewport(btn), 'status button off-screen');
    if (vp.touch) await btn.tap(); else await btn.click();
    await p.waitForSelector('text=সংরক্ষিত');
    need((await row.getAttribute('data-status')) === 'LEAVE', 'status not saved');
  });
  await page('monthly-report', async () => {
    await p.goto(base + '/ledger/sathi/monthly');
    await p.waitForSelector('[data-testid=matrix]');
    // Matrix scrolls inside its own container; the last column must be reachable.
    const m = p.locator('[data-testid=matrix]');
    const sc = await m.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
    cur.info.matrix = `${sc.sw}px in ${sc.cw}px`;
    await m.evaluate((el) => (el.scrollLeft = el.scrollWidth));
    const lastHead = m.locator('thead th').last();
    const lb = await lastHead.boundingBox();
    need(lb && lb.x >= -1 && lb.x + lb.width <= vp.width + 1, 'last matrix column not reachable by horizontal scroll');
    if (vp.width < 640) {
      // Phones: the name column stays visible while the session columns scroll.
      const nameCell = m.locator('tbody tr').first().locator('td', { hasText: /^[০-৯]+\./ }).first();
      const nb = await nameCell.boundingBox();
      need(nb && nb.x >= -1 && nb.x + nb.width <= vp.width + 1, 'name column scrolled out of view');
      cur.info.stickyName = `${Math.round(nb.width)}px`;
    }
  });
  await page('monthly-downloads', async () => {
    await download(() => p.locator('a[href*="format=xlsx"]').click(), 'xlsx');
    await download(() => p.locator('a[href*="format=pdf"]:not([href*="person="])').click(), 'pdf');
  }, { auditIt: false });
  await page('report-preview', async () => {
    await Promise.all([p.waitForURL('**/report-preview**'), p.click('a:has-text("PDF প্রিভিউ")')]);
    // The preview shows the A4 page at 100 % (1123 px). On narrower screens it pans inside its own
    // scroll container: the page itself must not overflow and the right edge must be reachable.
    const fr = p.locator('iframe').first();
    await fr.waitFor();
    await p.frameLocator('iframe').locator('table.grid').first().waitFor({ timeout: 30_000 });
    const box = await fr.boundingBox();
    need(box.height > 200, `preview frame too short (${Math.round(box.height)})`);
    const pan = await fr.evaluate((el) => { const c = el.parentElement; c.scrollLeft = c.scrollWidth; return { pans: c.scrollWidth > c.clientWidth }; });
    const after = await fr.boundingBox();
    need(after.x + after.width <= vp.width + 1, 'right edge of the preview not reachable');
    cur.info.preview = `${Math.round(box.width)}×${Math.round(box.height)}${pan.pans ? ' (pans)' : ''}`;
  });
  await page('multi-month', async () => {
    await p.goto(base + '/ledger/sathi/multi-month');
    await p.waitForSelector('[data-testid=matrix]');
    const before = await p.locator('[aria-label="মাস নির্বাচন"] button[aria-pressed=true]').count();
    const prevBtn = p.locator('[aria-label="মাস নির্বাচন"] button').nth(Number(prevMonth.slice(5)) - 1);
    await prevBtn.click();
    await p.waitForFunction((n) => document.querySelectorAll('[aria-label="মাস নির্বাচন"] button[aria-pressed=true]').length !== n, before);
    // Two months: a thick black line where the second month starts (headers and rows).
    await p.waitForFunction(() => document.querySelectorAll('[data-testid=month-header]').length === 2, null, { timeout: 60_000 });
    const sep = await p.locator('[data-testid=month-header]').nth(1).evaluate((el) => getComputedStyle(el).borderLeftWidth + ' ' + getComputedStyle(el).borderLeftColor);
    need(sep.startsWith('2px ') && (sep.includes('rgb(15, 23, 42)') || sep.includes('oklch(0.208')), `no thick black line between months (${sep})`);
    const rowSep = await p.locator('[data-testid=matrix] tbody tr').first().locator('td').evaluateAll((tds) => tds.filter((td) => getComputedStyle(td).borderLeftWidth === '2px').length);
    need(rowSep === 1, `month line not in the body rows (${rowSep})`);
    cur.info.monthLine = sep;
    await prevBtn.click();
    await p.waitForFunction((n) => document.querySelectorAll('[aria-label="মাস নির্বাচন"] button[aria-pressed=true]').length === n, before);
    await p.waitForSelector('[data-testid=matrix]');
  });
  await page('structure', async () => {
    await p.goto(base + '/settings/structure');
    await p.waitForLoadState('networkidle');
  });
  await page('account', async () => {
    await p.goto(base + '/settings/account');
    await p.waitForLoadState('networkidle');
    const inp = p.locator('input[type=password]').first();
    await inp.fill('abcdefgh');
    need((await inp.inputValue()) === 'abcdefgh', 'password field not editable');
  });

  // ---- logged-out pages
  const anon = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: vp.touch && vp.width < 1024, hasTouch: vp.touch });
  const ap = await anon.newPage();
  ap.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  ap.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));
  const realP = p;
  for (const [name, path] of [['login-page', '/login'], ['signup-wizard', '/signup']]) {
    await page(name, async () => {
      await ap.goto(base + path);
      await ap.waitForLoadState('networkidle');
      if (name === 'signup-wizard') {
        await ap.fill('#rootName', 'দীর্ঘ নামের পরীক্ষামূলক সাংগঠনিক শাখা, মোহাম্মদপুর-আদাবর-শেরেবাংলা নগর');
      }
      await ap.screenshot({ path: `${S}${vp.id}-${name}.png`, fullPage: true });
      const a = await audit(ap);
      if (a.docScrollWidth > a.vw + 1 || a.overflowers.length) throw new Error(`overflow ${a.docScrollWidth}>${a.vw} ${a.overflowers.join('; ')}`);
    }, { auditIt: false });
  }
  void realP;
  await anon.close();

  // ---- large dataset (read-only)
  if (large) {
    const lctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: vp.touch && vp.width < 1024, hasTouch: vp.touch, acceptDownloads: true });
    const lp = await lctx.newPage();
    lp.on('console', (m) => m.type() === 'error' && consoleErrors.push('[large] ' + m.text()));
    lp.on('pageerror', (e) => consoleErrors.push('[large] pageerror: ' + e.message));
    lp.on('response', (r) => r.status() >= 400 && badRequests.push(`[large] ${r.status()} ${r.url().replace(large, '')}`));
    const r = await lp.request.post(large + '/api/auth/login', { headers: { origin: large }, data: { username: LARGE_USER, password: LARGE_PASSWORD } });
    if (r.status() !== 200) throw new Error('large dataset login failed ' + r.status());
    const swap = p;
    for (const [name, path, sel] of [
      ['large-members', '/ledger/sathi/members', 'main a[href*="/members/"]:visible'],
      ['large-monthly', `/ledger/sathi/monthly?year=${prevMonth.slice(0, 4)}&month=${Number(prevMonth.slice(5))}`, '[data-testid=matrix]'],
      ['large-multi-month', '/ledger/sathi/multi-month', '[data-testid=matrix]'],
    ]) {
      await page(name, async () => {
        const t0 = Date.now();
        await lp.goto(large + path);
        await lp.waitForSelector(sel, { timeout: 90_000 });
        cur.info.loadMs = Date.now() - t0;
        if (name === 'large-monthly') {
          cur.info.rows = await lp.locator('[data-testid=matrix] tbody tr').count();
          const t1 = Date.now();
          await lp.locator('[data-testid=matrix]').evaluate((el) => { el.scrollLeft = el.scrollWidth; window.scrollTo(0, document.body.scrollHeight); });
          await lp.waitForTimeout(100);
          cur.info.scrollMs = Date.now() - t1;
          cur.info.pdfButton = (await lp.locator('[data-testid=pdf-disabled]').count()) ? 'disabled (too large)' : 'enabled';
        }
        await lp.screenshot({ path: `${S}${vp.id}-${name}.png` });
        const a = await audit(lp);
        if (a.docScrollWidth > a.vw + 1 || a.overflowers.length) throw new Error(`overflow ${a.docScrollWidth}>${a.vw} ${a.overflowers.join('; ')}`);
      }, { auditIt: false });
    }
    void swap;
    await lctx.close();
  }
  await ctx.close();
}

// ---------------------------------------------------------------- seed (API)
async function seed(browser) {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  const H = { headers: { origin: base } };
  const ok = async (r, what) => { if (r.status() >= 300) throw new Error(`${what}: ${r.status()} ${(await r.text()).slice(0, 200)}`); return r.json(); };
  await ok(await p.request.post(base + '/api/auth/signup', { ...H, data: {
    level: 'SHAKHA', rootName: 'ঢাকা মহানগরী উত্তর সাংগঠনিক শাখা', username: user, password: PASSWORD, confirmPassword: PASSWORD,
    children: [
      { name: 'মোহাম্মদপুর-আদাবর-শেরেবাংলা নগর থানা', children: [{ name: 'বসিলা-রায়েরবাজার ওয়ার্ড', children: [{ name: 'স্যার সলিমুল্লাহ মুসলিম হল উপশাখা' }] }, { name: 'শ্যামলী ওয়ার্ড' }] },
      { name: 'উত্তরা থানা', children: [{ name: 'সেক্টর ১১ ওয়ার্ড' }] },
    ] } }), 'signup');
  const units = (await (await p.request.get(base + '/api/ledgers/sathi/units')).json()).units;
  const first = ['মোহাম্মদ আব্দুল্লাহ আল মামুন চৌধুরী শাহরিয়ার', 'সৈয়দ মুহাম্মদ ইফতেখারুল ইসলাম খন্দকার', 'আবু সাঈদ মোঃ রুহুল আমিন', 'তানভীর', 'ক্ষিতীশ', 'জ্ঞানেন্দ্র', 'নাফিস', 'ঋদ্ধি'];
  const last = ['হোসেন', 'রহমান', 'স্বপ্নীল', 'বিশ্বাস', 'ইসলাম'];
  const rows = Array.from({ length: 40 }, (_, i) => ({ orgUnitId: units[i % units.length].id, name: `${first[i % first.length]} ${last[i % last.length]} ${i + 1}`, mobile: `0171${String(1000000 + i)}`, department: i % 3 ? 'কম্পিউটার সায়েন্স অ্যান্ড ইঞ্জিনিয়ারিং' : undefined, joiningDate: `${Y}-01-01` }));
  await ok(await p.request.post(base + '/api/ledgers/sathi/members/bulk', { ...H, data: { rows } }), 'members');
  const progs = [];
  for (const name of ['সাপ্তাহিক সাথী বৈঠক', 'কুরআন তালিম ও দারস', 'আলোচনা চক্র ও প্রশিক্ষণ কর্মশালা']) progs.push(await ok(await p.request.post(base + '/api/ledgers/sathi/programmes', { ...H, data: { name } }), 'programme'));
  const sessionIds = [];
  for (let d = 1; d <= Math.min(D, 6); d++) {
    for (const pr of progs) sessionIds.push((await ok(await p.request.post(base + '/api/ledgers/sathi/sessions', { ...H, data: { programmeId: pr.id, heldOn: `${Y}-${pad(M)}-${pad(d)}` } }), 'session')).id);
  }
  sessionIds.push((await ok(await p.request.post(base + '/api/ledgers/sathi/sessions', { ...H, data: { programmeId: progs[2].id, heldOn: today, orgUnitId: units.find((u) => u.level === 'THANA').id, title: 'থানা পর্যায়ের বিশেষ প্রশিক্ষণ' } }), 'session')).id);
  const st = ['PRESENT', 'PRESENT', 'LATE', 'LEAVE', 'ABSENT'];
  for (const [k, id] of sessionIds.entries()) {
    const sheet = await (await p.request.get(base + `/api/sessions/${id}/sheet`)).json();
    const changes = sheet.rows.filter((_, i) => (i + k) % 9 !== 0).map((r, i) => ({ memberId: r.memberId, status: st[(i + k) % st.length], expectedVersion: null }));
    await ok(await p.request.post(base + `/api/sessions/${id}/attendance`, { ...H, data: { changes } }), 'attendance');
  }
  for (const [kind, content] of [['KORMOSUCHI', 'মাসব্যাপী সদস্য সংগ্রহ অভিযান ও দাওয়াতি সপ্তাহ পালন'], ['SIDDHANTO', 'প্রতিটি উপশাখায় মাসে অন্তত দুটি বৈঠক অনুষ্ঠিত হবে']]) {
    await ok(await p.request.post(base + '/api/ledgers/sathi/report-notes', { ...H, data: { year: Y, month: M, kind, content } }), 'note');
  }
  // A programme's own কর্মসূচি / পরামর্শ / সিদ্ধান্ত (written on the attendance page).
  await ok(await p.request.post(base + '/api/ledgers/sathi/take', { ...H, data: { programmeId: progs[0].id, heldOn: `${Y}-${pad(M)}-01`, notes: { PORAMORSHO: 'দীর্ঘ পরামর্শ — সকল উপশাখায় নিয়মিত বৈঠক ও প্রশিক্ষণ নিশ্চিত করতে হবে\nসময়মতো উপস্থিত থাকুন' } } }), 'session notes');
  // One programme in the previous month, so a two-month report has a month boundary.
  await ok(await p.request.post(base + '/api/ledgers/sathi/sessions', { ...H, data: { programmeId: progs[0].id, heldOn: `${prevMonth}-15` } }), 'previous-month session');
  await ctx.close();
  log(`seeded ${rows.length} members, ${sessionIds.length} sessions, account ${user}`);
  return { sessionIds };
}

(async () => {
  const browser = await chromium.launch();
  try {
    const s = await seed(browser);
    for (const vp of VIEWPORTS) if (!only.length || only.includes(vp.id)) await runViewport(browser, vp, s);
  } catch (e) {
    console.error('FAIL', e);
    failures++;
  } finally {
    await browser.close();
  }
  fs.writeFileSync(S + 'summary.json', JSON.stringify(results, null, 2));
  const all = Object.values(results).flat();
  const passed = all.filter((r) => r.ok).length;
  console.log(`\n${passed}/${all.length} page checks passed${all.length ? '' : ' (setup failed before any page was checked)'}; screenshots in ${S}`);
  process.exit(failures ? 1 : 0);
})();
