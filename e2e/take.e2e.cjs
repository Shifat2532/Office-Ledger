// "উপস্থিতি নিন" page browser E2E. Usage: BASE_URL=http://localhost:3000 node e2e/take.e2e.cjs
// Requires a running production server (ALLOW_SIGNUP=true) and Playwright with Chromium.
const { chromium } = require('playwright');
const fs = require('fs');
const S = __dirname + '/.output/';

// Numbered-box list input (one item per box): replace its content with `text` (lines).
async function fillLines(page, tid, text) {
  const w = page.locator(`[data-testid="${tid}"]`);
  const items = w.locator(`[data-testid="${tid}-item"]`);
  while ((await items.count()) > 1) await w.locator('button[aria-label$="মুছুন"]').last().click();
  await items.first().fill('');
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (i) { await items.nth(i - 1).press('Enter'); await items.nth(i).waitFor(); }
    await items.nth(i).fill(lines[i]);
  }
}
fs.mkdirSync(S, { recursive: true });
const base = process.env.BASE_URL || 'http://localhost:3000';
const user = 'tk' + Date.now().toString(36);
const log = (...a) => console.log('•', ...a);
function assert(c, m) { if (!c) throw new Error('ASSERT: ' + m); log('ok', m); }
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
const [Y, M] = today.split('-').map(Number);

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1366, height: 900 } });
  const p = await ctx.newPage();
  const errors = [];
  let dialogs = 0;
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  p.on('dialog', (d) => { dialogs++; d.dismiss(); });
  const H = { headers: { origin: base } };
  const closeDua = async () => { await p.waitForSelector('[data-testid=closing-dua]'); await p.click('[data-testid=closing-dua-ok]'); await p.waitForSelector('[data-testid=closing-dua]', { state: 'detached' }); };

  // ---- account, two সাথী units, five people, one programme (API)
  let r = await p.request.post(base + '/api/auth/signup', { ...H, data: { level: 'SHAKHA', rootName: 'উপস্থিতি পরীক্ষা', username: user, password: 'secret123', confirmPassword: 'secret123', children: [] } });
  assert(r.status() === 201, 'account created');
  const root = (await (await p.request.get(base + '/api/org/units')).json()).units.find((u) => !u.parentId);
  const units = (await (await p.request.post(base + '/api/org/units', { ...H, data: { parentId: root.id, names: ['উত্তর ইউনিট', 'দক্ষিণ ইউনিট'], ledgerType: 'SATHI' } })).json()).units;
  const people = [['আব্দুল্লাহ', 0], ['হাসান', 0], ['বিদ্যুৎ', 0], ['তানভীর', 1], ['নাফিস', 1]];
  for (const [name, u] of people) await p.request.post(base + '/api/ledgers/sathi/members', { ...H, data: { orgUnitId: units[u].id, name } });
  await p.request.post(base + '/api/ledgers/sathi/programmes', { ...H, data: { name: 'সাপ্তাহিক বৈঠক' } });

  // ---- clicking the ledger opens attendance taking directly
  await p.goto(base + '/dashboard'); await p.waitForLoadState('networkidle');
  await p.locator('aside nav a', { hasText: 'সাথী লেজার' }).first().click();
  await p.waitForURL(/\/ledger\/sathi$/);
  await p.waitForSelector('[data-testid=take-controls]');
  assert(true, 'ledger link opens the attendance page');
  // ---- opening the ledger: the list only (no attendance controls), compact header
  await p.waitForSelector('[data-testid=roster-row]');
  assert(await p.locator('[data-testid=roster-row]').count() === people.length && await p.locator('[data-testid=mark-PRESENT]').count() === 0 && await p.locator('[data-testid=take-save]').count() === 0 && await p.locator('[data-testid=take-notes]').count() === 0, 'opening the ledger lists the people without attendance controls');
  const firstRow = await p.locator('[data-testid=roster-row]').first().boundingBox();
  assert(firstRow.y < 260, `compact header: the list starts near the top (${Math.round(firstRow.y)} px)`);
  await p.screenshot({ path: S + 'take-roster.png' });
  assert(await p.inputValue('#ta-date') === today && await p.inputValue('#ta-month') === today.slice(0, 7) && await p.inputValue('#ta-programme') === '', 'defaults: current month, today, no programme yet');

  // ---- pick the programme → people grouped by unit
  await p.selectOption('#ta-programme', { label: 'সাপ্তাহিক বৈঠক' });
  await p.waitForSelector('[data-testid=take-row]');
  const names = await p.locator('[data-testid=take-name]').allTextContents();
  assert(JSON.stringify(names) === JSON.stringify(people.map((x) => x[0])), `people listed in order (${names.join(', ')})`);
  const unitHeads = await p.locator('[data-testid=take-unit]').allTextContents();
  assert(JSON.stringify(unitHeads) === JSON.stringify(['উত্তর ইউনিট', 'দক্ষিণ ইউনিট']), 'grouped under their units');
  assert(await p.isDisabled('[data-testid=take-save]'), 'nothing to save yet');

  // ---- mark: উপস্থিত + লেট + মন্তব্য, ছুটি + মন্তব্য, অনুপস্থিত, then the rest উপস্থিত
  const row = (i) => p.locator('[data-testid=take-row]').nth(i);
  assert(await row(0).locator('[data-testid=mark-late]').isDisabled(), 'লেট is off until উপস্থিত');
  await row(0).locator('[data-testid=mark-PRESENT]').click();
  await row(0).locator('[data-testid=mark-late]').check();
  await row(0).locator('[data-testid=mark-note]').fill('১০ মিনিট দেরি');
  await row(1).locator('[data-testid=mark-LEAVE]').click();
  await row(1).locator('[data-testid=mark-note]').fill('অসুস্থ');
  await row(2).locator('[data-testid=mark-ABSENT]').click();
  // Saving with people still unmarked is refused and names them (rows 4 and 5 here).
  await p.click('[data-testid=take-save]');
  await p.waitForSelector('[data-testid=take-missing]');
  const missing = await p.textContent('[data-testid=take-missing]');
  const n3 = await row(3).locator('[data-testid=take-name]').textContent(), n4 = await row(4).locator('[data-testid=take-name]').textContent();
  assert(missing.includes(n3) && missing.includes(n4) && missing.includes('বাকি') && !missing.includes(await row(0).locator('[data-testid=take-name]').textContent()), `save refused, naming the unmarked people (${missing})`);
  assert((await row(3).getAttribute('data-missing')) === 'true' && (await row(3).locator('.bg-rose-50').count()) === 1 && (await row(0).getAttribute('data-missing')) === null, 'unmarked rows are highlighted');
  const before = await (await p.request.get(base + `/api/ledgers/sathi/take?programmeId=${await p.inputValue('#ta-programme')}&date=${today}`)).json();
  assert(before.rows.every((r) => !r.status), 'nothing was saved');
  await row(3).locator('[data-testid=mark-PRESENT]').click();
  assert(!(await p.textContent('[data-testid=take-missing]')).includes(n3), 'a marked person leaves the list');
  await p.screenshot({ path: S + 'take-missing.png' });
  await p.click('[data-testid=rest-present]');
  assert(await p.locator('[data-testid=take-missing]').count() === 0, 'message gone once everyone is marked');
  const summary = await p.textContent('[data-testid=take-summary]');
  assert(summary.includes('উপস্থিত ৩ (লেট ১)') && summary.includes('ছুটি ১') && summary.includes('অনুপস্থিত ১') && summary.includes('বাকি ০') && summary.includes('সংরক্ষণ করা হয়নি'), `summary counts (${summary.replace(/\s+/g, ' ')})`);
  await row(2).locator('[data-testid=mark-PRESENT]').click();
  await row(2).locator('[data-testid=mark-late]').check();
  await row(2).locator('[data-testid=mark-ABSENT]').click();
  assert(!(await row(2).locator('[data-testid=mark-late]').isChecked()), 'লেট is cleared when not উপস্থিত');

  // ---- unsaved changes: switching programme asks first
  await p.selectOption('#ta-month', { index: 2 }).catch(() => {});
  assert(dialogs >= 1 && await p.inputValue('#ta-month') === today.slice(0, 7), 'leaving with unsaved changes asks (and stays when declined)');
  await p.screenshot({ path: S + 'take-desktop.png', fullPage: true });

  // ---- কর্মসূচি / পরামর্শ / সিদ্ধান্ত: three boxes, one item per line, saved with the marks
  const box = (k) => p.locator(`[data-testid=take-note-${k}]`);
  const val = (k) => box(k).getAttribute('data-value');
  await fillLines(p, 'take-note-KORMOSUCHI', 'সাপ্তাহিক কুরআন ক্লাস\n\nদাওয়াতি কাজ');
  await fillLines(p, 'take-note-SIDDHANTO', 'পরের বৈঠক শুক্রবার');
  assert((await box('KORMOSUCHI').locator('li').allTextContents()).map((x) => x.trim().slice(0, 2)).join('|') === '১.|২.|৩.', 'কর্মসূচি written in numbered boxes ১. ২. ৩.');
  await p.locator('[data-testid=take-notes]').screenshot({ path: S + 'take-notes-boxes.png' });
  assert(await p.locator('[data-testid=take-notes] [data-testid^=take-note-][data-value]').count() === 3, 'কর্মসূচি / পরামর্শসমূহ / সিদ্ধান্তসমূহ boxes on the attendance page');

  // ---- save
  await p.click('[data-testid=take-save]');
  await p.waitForSelector('text=উপস্থিতি সংরক্ষিত হয়েছে');
  assert(await p.isDisabled('[data-testid=take-save]'), 'saved (nothing left to save)');
  // The closing dua of the programme is shown after saving.
  await p.waitForSelector('[data-testid=closing-dua]');
  const dua = await p.textContent('[data-testid=closing-dua]');
  assert(dua.includes('سُبْحَانَكَ اللَّهُمَّ') && dua.includes('সুবহানাকা আল্লাহুম্মা ওয়া বিহামদিকা') && dua.includes('জাযাকাল্লাহু খাইরান'), 'closing dua (Arabic + Bangla) and জাযাকাল্লাহু খাইরান shown after saving');
  await p.screenshot({ path: S + 'take-dua.png' });
  await closeDua();
  assert(await p.locator('[data-testid=closing-dua]').count() === 0, 'dua closes with আমীন');

  // ---- open again: a fresh selection; the same programme + date opens the saved marks
  await p.reload(); await p.waitForSelector('#ta-programme');
  assert(await p.inputValue('#ta-programme') === '', 'reopening starts a new selection');
  await p.selectOption('#ta-programme', { label: 'সাপ্তাহিক বৈঠক' });
  await p.waitForSelector('text=আগেই নেওয়া হয়েছে');
  assert(true, 'same programme + date opens the saved attendance for correction');
  assert(await row(0).locator('[data-testid=mark-PRESENT]').getAttribute('aria-checked') === 'true' && await row(0).locator('[data-testid=mark-late]').isChecked() && await row(0).locator('[data-testid=mark-note]').inputValue() === '১০ মিনিট দেরি', 'উপস্থিত + লেট + মন্তব্য kept');
  assert(await row(1).locator('[data-testid=mark-LEAVE]').getAttribute('aria-checked') === 'true' && await row(1).locator('[data-testid=mark-note]').inputValue() === 'অসুস্থ', 'ছুটি + মন্তব্য kept');
  assert(await row(2).locator('[data-testid=mark-ABSENT]').getAttribute('aria-checked') === 'true', 'অনুপস্থিত kept');
  assert((await val('KORMOSUCHI')) === 'সাপ্তাহিক কুরআন ক্লাস\nদাওয়াতি কাজ' && (await val('SIDDHANTO')) === 'পরের বৈঠক শুক্রবার' && (await val('PORAMORSHO')) === '', 'কর্মসূচি / সিদ্ধান্ত kept with the programme (blank lines dropped)');

  // ---- only a note changed: save is enabled and saves it
  await fillLines(p, 'take-note-PORAMORSHO', 'সময়মতো আসুন');
  assert(!(await p.isDisabled('[data-testid=take-save]')), 'a changed note alone can be saved');
  await p.click('[data-testid=take-save]');
  await p.waitForSelector('text=উপস্থিতি সংরক্ষিত হয়েছে >> nth=0');
  await p.waitForFunction(() => document.querySelector('[data-testid=take-save]')?.disabled);
  await closeDua();
  const again = await (await p.request.get(base + `/api/ledgers/sathi/take?programmeId=${await p.inputValue('#ta-programme')}&date=${today}`)).json();
  assert(JSON.stringify(again.notes) === JSON.stringify({ KORMOSUCHI: ['সাপ্তাহিক কুরআন ক্লাস', 'দাওয়াতি কাজ'], PORAMORSHO: ['সময়মতো আসুন'], SIDDHANTO: ['পরের বৈঠক শুক্রবার'] }), 'notes saved on the server');

  // ---- correction: one change only
  await row(4).locator('[data-testid=mark-LEAVE]').click();
  await p.waitForFunction(() => !document.querySelector('[data-testid=take-save]')?.disabled);
  // The toast from the previous save may still be on screen: wait for this save's own response.
  const [saved] = await Promise.all([
    p.waitForResponse((r) => r.url().includes('/api/ledgers/sathi/take') && r.request().method() !== 'GET'),
    p.click('[data-testid=take-save]'),
  ]);
  assert(saved.ok(), `correction saved (${saved.status()})`);
  await closeDua();
  const rep = await (await p.request.get(base + `/api/ledgers/sathi/reports/monthly?year=${Y}&month=${M}`)).json();
  assert(rep.summary.present === 2 && rep.summary.late === 1 && rep.summary.leave === 2 && rep.summary.absent === 1, `report counts (P ${rep.summary.present}, লেট ${rep.summary.late}, ছুটি ${rep.summary.leave}, অ ${rep.summary.absent})`);

  // ---- ⋮ menu → আগের উপস্থিতি → open the saved session again
  await p.click('[data-testid=ledger-menu]');
  const menu = p.locator('nav[aria-label="সাথী লেজার মেনু"]');
  const items = await menu.locator('a').allTextContents();
  assert(['উপস্থিতি নিন', 'আগের উপস্থিতি', 'প্রোগ্রাম তালিকা', 'রিপোর্ট'].every((t) => items.some((x) => x.includes(t))), `⋮ menu items (${items.join(' | ')})`);
  await Promise.all([p.waitForURL('**/sessions**'), menu.locator('a', { hasText: 'আগের উপস্থিতি' }).click()]);
  await p.waitForSelector('[data-testid=open-session]');
  await p.click('[data-testid=open-session]');
  await p.waitForSelector('text=আগেই নেওয়া হয়েছে');
  assert(await p.inputValue('#ta-date') === today && await row(0).locator('[data-testid=mark-note]').inputValue() === '১০ মিনিট দেরি', 'আগের উপস্থিতি opens the saved attendance (programme + date filled in)');
  await p.screenshot({ path: S + 'take-reopen.png', fullPage: true });

  // ---- comments in the monthly report
  await p.click('[data-testid=ledger-menu]');
  await Promise.all([p.waitForURL('**/report**'), p.locator('nav[aria-label="সাথী লেজার মেনু"] a', { hasText: 'রিপোর্ট' }).click()]);
  await p.waitForSelector('[data-testid=row-comment]');
  const cm = await p.locator('[data-testid=row-comment]').allTextContents();
  assert(cm.some((t) => t.includes('১০ মিনিট দেরি')) && cm.some((t) => t.includes('অসুস্থ')), 'monthly report shows the মন্তব্য column');
  const heads = (await p.locator('[data-testid=matrix] thead').textContent()).replace(/\s+/g, ' ');
  assert(heads.includes('মোট প্রোগ্রাম') && !/বাকি/.test(heads), `totals: "মোট প্রোগ্রাম" column, no "বাকি" (${heads})`);
  const tp = await p.locator('[data-testid=row-programmes]').allTextContents();
  const pr = await p.locator('[data-testid=row-present]').allTextContents();
  assert(tp.every((t) => t.trim() === '১') && JSON.stringify(pr.map((t) => t.trim())) === JSON.stringify(['১', '০', '০', '১', '০']), `মোট প্রোগ্রাম ${tp.join(',')} · উপস্থিত ${pr.join(',')} (plain counts, no "১/১")`);
  assert(await p.locator('[data-testid=report-notes]').count() === 0, 'report page does not list কর্মসূচি / পরামর্শ / সিদ্ধান্ত');
  const html = await (await p.request.get(base + `/api/ledgers/sathi/reports/monthly?year=${Y}&month=${M}&format=html`)).text();
  assert(html.includes('@page { size: A4 portrait;') && !html.includes('সাপ্তাহিক কুরআন ক্লাস') && !html.includes('কর্মসূচিঃ'), 'PDF / print document: A4 portrait, without কর্মসূচি / পরামর্শ / সিদ্ধান্ত');
  await p.screenshot({ path: S + 'take-monthly-comments.png', fullPage: true });
  await p.goto(base + '/ledger/sathi');
  await p.waitForSelector('#ta-month');
  await p.selectOption('#ta-programme', { label: 'সাপ্তাহিক বৈঠক' });
  await p.waitForSelector('[data-testid=take-row]');

  // ---- previous month: open (no lock); people added this month are not listed there
  await p.selectOption('#ta-month', { index: 2 });
  assert(await p.inputValue('#ta-date') === `${(await p.inputValue('#ta-month'))}-01`, 'previous month: date moves to that month');
  await p.waitForSelector('text=এই তারিখে কোনো সক্রিয়');
  assert(await p.locator('text=পুরোনো মাসের').count() === 0 && await p.locator('text=লক').count() === 0, 'previous month is not locked');

  // ---- next month (a January programme held in late December): attendance can be taken ahead
  await p.selectOption('#ta-month', { index: 0 });
  const nextFirst = `${await p.inputValue('#ta-month')}-01`;
  assert(nextFirst > today && await p.inputValue('#ta-date') === nextFirst, 'next month is offered first');
  await p.waitForSelector('[data-testid=take-row]');
  await p.locator('[data-testid=take-row]').first().locator('[data-testid=mark-PRESENT]').click();
  await p.click('[data-testid=rest-absent]'); // everyone must be marked before saving
  await Promise.all([
    p.waitForResponse((r) => r.url().includes('/api/ledgers/sathi/take') && r.request().method() === 'POST'),
    p.click('[data-testid=take-save]'),
  ]);
  await p.waitForFunction(() => document.querySelector('[data-testid=take-save]')?.disabled);
  await closeDua();
  const ahead = await (await p.request.get(base + `/api/ledgers/sathi/take?programmeId=${await p.inputValue('#ta-programme')}&date=${nextFirst}`)).json();
  assert(ahead.sessionId && ahead.rows[0].status === 'PRESENT' && ahead.readOnly === null, 'attendance taken ahead for next month is saved');
  const far = new Date(Date.UTC(Number(nextFirst.slice(0, 4)), Number(nextFirst.slice(5, 7)), 1)).toISOString().slice(0, 10);
  const farRes = await p.request.post(base + '/api/ledgers/sathi/take', { ...H, data: { programmeId: ahead.programme.id, heldOn: far, changes: [{ memberId: ahead.rows[0].memberId, status: 'PRESENT', expectedVersion: null }] } });
  assert(farRes.status() === 409, `two months ahead is refused (${farRes.status()})`);

  // ---- "+ নতুন প্রোগ্রাম যোগ করুন" in the programme dropdown
  await p.selectOption('#ta-programme', '__new__');
  await p.fill('#ta-new-programme', 'দাওয়াতি সভা');
  await p.click('[data-testid=add-programme] button[type=submit]');
  await p.waitForSelector('text=প্রোগ্রাম যোগ হয়েছে');
  await p.waitForFunction(() => document.querySelector('#ta-programme')?.selectedOptions[0]?.textContent === 'দাওয়াতি সভা');
  await p.waitForSelector('[data-testid=take-row]');
  assert(await p.locator('[data-testid=add-programme]').count() === 0, 'new programme added from the dropdown and selected');
  const plist = (await (await p.request.get(base + '/api/ledgers/sathi/programmes?status=ACTIVE')).json()).programmes.map((x) => x.name);
  assert(plist.includes('দাওয়াতি সভা'), 'the new programme is in the programme list'); 

  // ---- phone width
  const phone = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.addCookies(await ctx.cookies());
  const ph = await phone.newPage();
  ph.on('pageerror', (e) => errors.push(e.message));
  await ph.goto(base + '/ledger/sathi'); await ph.waitForSelector('#ta-programme');
  await ph.selectOption('#ta-programme', { label: 'সাপ্তাহিক বৈঠক' });
  await ph.waitForSelector('[data-testid=take-row]');
  const sw = await ph.evaluate(() => document.documentElement.scrollWidth);
  assert(sw <= 390, `no horizontal scroll at 390 px (${sw})`);
  const bh = (await ph.locator('[data-testid=mark-PRESENT]').first().boundingBox()).height;
  assert(bh >= 40, `buttons are finger-sized (${Math.round(bh)} px)`);
  // Compact rows on a phone: name + লেট + মন্তব্য icon on one line, the three buttons below;
  // the মন্তব্য box opens only when asked for.
  const rh = (await ph.locator('[data-testid=take-row]').nth(4).boundingBox()).height; // a row without a মন্তব্য
  assert(rh <= 95, `phone row is compact (${Math.round(rh)} px, about ${Math.floor(700 / rh)} people per screen)`);
  const note = ph.locator('[data-testid=take-row]').nth(3).locator('[data-testid=mark-note]');
  assert(!(await note.isVisible()), 'মন্তব্য box hidden until asked for on a phone');
  await ph.locator('[data-testid=take-row]').nth(3).locator('[data-testid=note-toggle]').tap();
  assert(await note.isVisible(), 'মন্তব্য icon opens the box');
  await ph.locator('[data-testid=mark-ABSENT]').nth(3).tap();
  const save = await ph.locator('[data-testid=take-save]').boundingBox();
  assert(save && save.y + save.height <= 844 + 1, 'save button visible on a phone');
  await ph.screenshot({ path: S + 'take-390.png' });
  await phone.close();

  assert(errors.length === 0, `no page errors (${errors.join(' | ')})`);
  await b.close();
  console.log('\nTAKE E2E: ALL PASSED');
})().catch((e) => { console.error(e); process.exit(1); });
