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
  const vnd = n => n.toLocaleString('en-US') + 'đ';

  await page.goto(BASE + '/login');
  await page.getByLabel('Email').fill('demo@spendwise.app');
  await page.getByLabel('Password', { exact: true }).fill('Demo1234');
  await page.getByRole('button', { name: /log in/i }).click();
  await page.waitForURL('**/dashboard');

  // sidebar -> page
  await page.getByRole('link', { name: 'Advisor', exact: true }).click();
  await page.waitForURL('**/advisor');
  await page.waitForSelector('h1:has-text("Advisor")');
  let t = await page.locator('main').innerText();
  assert.ok(/Ask about your money\. Get answers grounded in your records\./.test(t));
  assert.ok(/Answers are based on your recorded data\./.test(t));
  assert.ok(/Personal insights, not financial advice/.test(t));
  assert.ok(/Today · \d{2} \w{3} 2026/.test(t)); step('page copy, date separator, disclaimer');
  assert.equal(await page.getByRole('button', { name: 'Ask the advisor' }).count(), 0); step('floating bubble hidden on the Advisor page');
  assert.equal(await page.getByRole('button', { name: 'Clear chat' }).count(), 0);
  const chips = await page.locator('main button').filter({ hasText: /\?$|^Compare/ }).allInnerTexts();
  assert.deepEqual(chips, ['How much did I spend on food this month?', 'Compare this month with last month', 'Am I on track for my goal?']); step('three suggestion chips');

  // truth from the API
  const api = await (await page.request.get(BASE + '/api/transactions')).json();
  const now = new Date();
  const key = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const food = api.transactions.filter(x => x.status === 'confirmed' && x.type === 'expense' && x.category === 'food' && x.date.startsWith(key));
  const foodTotal = food.reduce((a, x) => a + x.amount, 0);
  const goals = (await (await page.request.get(BASE + '/api/goals')).json()).goals;

  // chip -> typing -> answer
  await page.getByRole('button', { name: 'How much did I spend on food this month?' }).click();
  await page.waitForSelector('[aria-label="Advisor is typing"]', { timeout: 2000 }); step('typing indicator');
  await page.waitForSelector('text=SpendWise advisor >> nth=0');
  await page.waitForFunction(() => !document.querySelector('[aria-label="Advisor is typing"]'));
  t = await page.locator('main').innerText();
  assert.ok(/\nYou\n/.test(t) || /^You\n/m.test(t));
  if (foodTotal > 0) assert.ok(t.includes(vnd(foodTotal)), 'food total ' + vnd(foodTotal) + ' missing in:\n' + t);
  else assert.ok(/no|haven't|0đ/i.test(t));
  step('food answer matches the data (' + vnd(foodTotal) + ')');
  await page.screenshot({ path: SP + '/s6-advisor.png' });

  // typed question via Enter; Shift+Enter keeps newline
  const box = page.getByLabel('Ask the advisor');
  await box.fill('Compare this month with last month');
  await box.press('Enter');
  await page.waitForFunction(() => !document.querySelector('[aria-label="Advisor is typing"]'));
  await page.waitForFunction(() => document.querySelector('main').innerText.includes('the periods differ') || document.querySelector('main').innerText.includes('Recorded expenses are') || document.querySelector('main').innerText.includes("can't compare"));
  step('Enter sends; compare answer');
  await box.focus(); await page.keyboard.type('line1'); await page.keyboard.press('Shift+Enter'); await page.keyboard.type('line2');
  assert.equal(await box.inputValue(), 'line1\nline2'); step('Shift+Enter inserts a newline, does not send');
  await box.fill('');
  assert.ok(await page.getByRole('button', { name: 'Send message' }).isDisabled()); step('Send disabled when empty');

  await page.getByRole('button', { name: 'Am I on track for my goal?' }).click();
  await page.waitForFunction(() => !document.querySelector('[aria-label="Advisor is typing"]'));
  t = await page.locator('main').innerText();
  if (goals.length) assert.ok(t.includes(goals[0].name + ' is at ' + vnd(goals[0].saved)), 'goal answer missing');
  step('goal answer matches goals');
  await box.fill('what is the weather');
  await box.press('Enter');
  await page.waitForFunction(() => document.querySelector('main').innerText.includes("can't answer that from your records"));
  step('unknown question gets an honest fallback');

  // shared conversation with the floating panel
  const msgsBefore = (await page.locator('main').innerText()).match(/SpendWise advisor/g).length;
  await page.getByRole('link', { name: 'Dashboard', exact: true }).click();
  await page.waitForURL('**/dashboard');
  await page.getByRole('button', { name: 'Ask the advisor' }).click();
  const panel = page.getByRole('dialog', { name: 'Advisor chat' });
  await panel.waitFor();
  const pt = await panel.innerText();
  assert.ok(/what is the weather/.test(pt) && /Am I on track for my goal\?/.test(pt)); step('floating panel shows the same conversation');
  await panel.getByRole('link', { name: 'Open full page' }).click();
  await page.waitForURL('**/advisor');
  assert.equal(await page.getByRole('dialog', { name: 'Advisor chat' }).count(), 0);
  t = await page.locator('main').innerText();
  assert.equal(t.match(/SpendWise advisor/g).length, msgsBefore); step('Open full page keeps the conversation, closes the panel');

  // clear
  await page.getByRole('button', { name: 'Clear chat' }).click();
  t = await page.locator('main').innerText();
  assert.ok(!/what is the weather/.test(t) && /Pick a question above/.test(t));
  assert.equal(await page.getByRole('button', { name: 'Clear chat' }).count(), 0); step('Clear chat');

  // 300 char limit
  await box.fill('x'.repeat(400));
  assert.equal((await box.inputValue()).length, 300); step('question capped at 300 characters');
  await box.fill('<img src=x onerror=alert(1)>');
  await box.press('Enter');
  await page.waitForFunction(() => !document.querySelector('[aria-label="Advisor is typing"]'));
  assert.equal(await page.locator('main img').count(), 0); step('user text is rendered as text, not HTML');

  // mobile
  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForTimeout(300);
  const sw = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(sw <= 390, 'horizontal scroll: ' + sw); step('mobile: no horizontal scroll');
  await page.screenshot({ path: SP + '/s6-advisor-mobile.png' });

  // empty account
  const c2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const p2 = await c2.newPage();
  p2.on('pageerror', e => errors.push('pageerror2: ' + e.message));
  await p2.goto(BASE + '/register');
  const email = `adv${Date.now()}@example.com`;
  await p2.getByLabel('Your name').fill('Newbie');
  await p2.getByLabel('Email').fill(email);
  await p2.getByLabel('Password', { exact: true }).fill('Passw0rd!x');
  const cp = p2.getByLabel(/confirm/i); if (await cp.count()) await cp.fill('Passw0rd!x');
  await p2.getByRole('button', { name: 'Create account' }).click();
  await p2.waitForURL('**/dashboard');
  await p2.goto(BASE + '/advisor');
  await p2.getByRole('button', { name: 'How much did I spend on food this month?' }).click();
  await p2.waitForFunction(() => !document.querySelector('[aria-label="Advisor is typing"]'));
  const et = await p2.locator('main').innerText();
  assert.ok(!/NaN|undefined/.test(et)); console.log('  empty account food answer:', et.split('SpendWise advisor').pop().trim().slice(0, 160).replace(/\n/g, ' '));
  await p2.getByRole('button', { name: 'Am I on track for my goal?' }).click();
  await p2.waitForFunction(() => document.querySelectorAll('main p.whitespace-pre-line').length >= 4);
  step('empty account: honest answers, no NaN');
  await p2.screenshot({ path: SP + '/s6-advisor-empty.png' });

  // unauthenticated
  const c3 = await browser.newContext(); const p3 = await c3.newPage();
  await p3.goto(BASE + '/advisor'); assert.ok(/\/login/.test(p3.url())); step('logged-out visit redirects to login');

  assert.deepEqual(errors, [], errors.join('\n')); step('no console errors');
  await browser.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
