const { chromium } = require('playwright');
const assert = require('assert');
const BASE = 'http://localhost:3000', SP = process.argv[2];
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  const step = s => console.log('✓', s);
  const main = async () => await page.locator('main').innerText();

  await page.goto(BASE + '/login');
  await page.getByLabel('Email').fill('demo@spendwise.app');
  await page.getByLabel('Password', { exact: true }).fill('Demo1234');
  await page.getByRole('button', { name: /log in/i }).click();
  await page.waitForURL('**/dashboard');
  await page.getByRole('link', { name: 'Analytics', exact: true }).click();
  await page.waitForURL('**/analytics');
  await page.waitForSelector('text=Category breakdown');
  let t = await main();
  assert.ok(/See the patterns in your recorded spending\./.test(t)); step('page title and subtitle');
  const opts = await page.locator('#month option').allInnerTexts();
  console.log('  months:', opts.join(' | '));
  assert.ok(opts.length >= 2 && /December 2026 · 1–\d+ Dec/.test(opts[0]) && /1–30 Nov/.test(opts[1])); step('month selector: current month to date, then finished months');

  // from the API, the truth the page must match
  const api = await (await page.request.get(BASE + '/api/transactions')).json();
  const conf = api.transactions.filter(x => x.status === 'confirmed');
  const sum = (rows) => rows.reduce((a, x) => a + x.amount, 0);
  const dec = conf.filter(x => x.date.startsWith('2026-12')), nov = conf.filter(x => x.date.startsWith('2026-11'));
  const fm = n => Math.round(n).toLocaleString('en-US') + 'đ';
  const decExp = sum(dec.filter(x => x.type === 'expense')), decInc = sum(dec.filter(x => x.type === 'income'));
  const novExp = sum(nov.filter(x => x.type === 'expense')), novInc = sum(nov.filter(x => x.type === 'income'));
  assert.ok(t.includes(fm(decExp)), 'donut total'); step('donut centre shows the month\'s confirmed expenses (' + fm(decExp) + ')');
  for (const [c, label] of [['housing', 'Housing'], ['utilities', 'Utilities'], ['shopping', 'Shopping'], ['food', 'Food & drinks'], ['transport', 'Transport']]) {
    const amt = sum(dec.filter(x => x.type === 'expense' && x.category === c));
    if (!amt) continue;
    const share = (Math.round(amt / decExp * 1000) / 10);
    assert.ok(new RegExp(label.replace('&', '&') + '\\s*\\n?\\s*' + share + '%').test(t), label + ' ' + share + '%');
  }
  step('legend shares match the transactions (one decimal)');
  const cmp = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Month to month comparison' }) });
  const ct = await cmp.innerText();
  assert.ok(ct.includes('December 2026 · so far') && ct.includes('November 2026'), ct);
  assert.ok(ct.includes(fm(novExp)) && ct.includes(fm(decExp)) && ct.includes(fm(novInc)) && ct.includes(fm(decInc))); step('comparison boxes show both months\' income and expenses');
  const diff = decExp - novExp;
  assert.ok(ct.includes('Expenses: ' + (diff < 0 ? '−' : '+') + fm(Math.abs(diff)) + ' (' + (diff < 0 ? '−' : '+') + Math.abs(Math.round(diff / novExp * 100)) + '%)') && /so far/.test(ct), ct); step('expense change chip with sign, amount, % and "so far"');
  assert.ok(/No full month forecast is implied/.test(ct)); step('partial-month caveat shown');
  const merch = await page.locator('section').filter({ has: page.getByRole('heading', { name: 'Top merchants' }) }).locator('li p.font-semibold').allInnerTexts();
  console.log('  merchants:', merch.join(' | '));
  const amts = (await page.locator('section').filter({ has: page.getByRole('heading', { name: 'Top merchants' }) }).locator('li > p').allInnerTexts()).map(s => Number(s.replace(/\D/g, '')));
  assert.deepEqual(amts, [...amts].sort((a, b) => b - a)); step('top merchants sorted by amount');
  assert.ok(!(await main()).includes('75,000đ'), 'draft must not appear'); step('the 75,000đ receipt draft is excluded');
  await page.screenshot({ path: SP + '/s5-analytics.png', fullPage: true });

  // hover donut legend
  await page.locator('li', { hasText: /^Housing/ }).first().hover();
  assert.ok(/Housing · \d+(\.\d)?%/.test(await main())); step('hovering a legend row shows that category in the donut centre');

  // chart tooltip
  const hit = page.locator('svg rect[aria-label*="income"]').first();
  await hit.focus();
  assert.ok(/Income .*đ/.test(await main())); step('chart tooltip appears on focus');

  // past month
  await page.locator('#month').selectOption({ index: 1 });
  t = await main();
  assert.ok(/November 2026 and October 2026 are both completed months|both completed months/.test(t) || /completed month/.test(t)); step('past month: described as completed');
  assert.ok(!/ so far/.test(await cmp.innerText()));
  assert.ok(t.includes(fm(novExp))); step('past month totals update');
  assert.ok(!/No full month forecast/.test(t)); step('no partial-month caveat for a finished month');
  await page.screenshot({ path: SP + '/s5-analytics-nov.png', fullPage: true });
  await page.locator('#month').selectOption({ index: opts.length - 1 });
  t = await main();
  assert.ok(/to compare with|Expenses:/.test(t)); step('oldest month: comparison handled');
  await page.locator('#month').selectOption({ index: 0 });

  // mobile
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)); step('mobile: no horizontal scroll');
  await page.screenshot({ path: SP + '/s5-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });

  // new account -> empty state
  const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const p2 = await ctx2.newPage();
  await p2.goto(BASE + '/register');
  await p2.getByLabel('Your name').fill('Empty User');
  await p2.getByLabel('Email').fill('empty' + Date.now() + '@test.dev');
  await p2.getByLabel('Password', { exact: true }).fill('Passw0rd!x');
  await p2.getByRole('button', { name: /create account/i }).click();
  await p2.waitForURL('**/dashboard');
  await p2.goto(BASE + '/analytics');
  await p2.waitForSelector('text=No analytics yet');
  await p2.screenshot({ path: SP + '/s5-empty.png' });
  await p2.getByRole('button', { name: 'Add transaction' }).last().click();
  await p2.getByRole('dialog').waitFor(); step('new account: "No analytics yet" + Add transaction opens the drawer');

  assert.deepEqual(errors, [], errors.join('\n'));
  step('no console errors');
  await browser.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
