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
  await page.getByRole('link', { name: 'Budgets', exact: true }).click();
  await page.waitForURL('**/budgets');
  await page.waitForSelector('text=remaining');
  let t = await main();
  assert.ok(/180,000đ remaining/.test(t), 'remaining'); step('summary: 180,000đ remaining');
  assert.ok(/4,320,000đ spent \/ 4,500,000đ combined limit/.test(t)); step('summary: spent / combined limit');
  assert.ok(/5 category budgets · 1 over budget · 1 at limit/.test(t)); step('summary counts');
  assert.ok(/Shopping is 50,000đ over budget\./.test(t) && /450,000đ against a 400,000đ limit/.test(t)); step('over-budget banner');
  const order = ['Food & drinks', 'Transport', 'Shopping', 'Utilities', 'Housing'];
  const heads = await page.locator('main h3').allInnerTexts();
  assert.deepEqual(heads, order); step('cards in design order');
  const card = n => page.locator('main li').filter({ has: page.getByRole('heading', { name: n }) });
  assert.ok(/On track/.test(await card('Food & drinks').innerText()));
  assert.ok(/Over budget/.test(await card('Shopping').innerText()) && /50,000đ over budget/.test(await card('Shopping').innerText()));
  assert.ok(/At limit/.test(await card('Housing').innerText()) && /0đ remaining/.test(await card('Housing').innerText()));
  assert.ok(/On track/.test(await card('Utilities').innerText())); step('badges: On track / Over budget / At limit');
  await page.screenshot({ path: SP + '/s3-budgets.png', fullPage: true });

  // edit shopping
  await page.getByRole('button', { name: 'Edit Shopping budget' }).click();
  const dlg = page.getByRole('dialog'); await dlg.waitFor();
  assert.equal(await dlg.getByLabel('Monthly limit').inputValue(), '400,000');
  assert.ok(await dlg.getByLabel('Category').isDisabled()); step('edit dialog prefilled, category locked');
  await page.screenshot({ path: SP + '/s3-edit.png' });
  await dlg.getByLabel('Monthly limit').fill('');
  await dlg.getByRole('button', { name: 'Save changes' }).click();
  assert.ok(/greater than 0/.test(await dlg.innerText())); step('empty limit rejected inline');
  await page.keyboard.press('Escape'); await dlg.waitFor({ state: 'detached' }); step('Escape closes the dialog');
  await page.waitForFunction(() => document.activeElement && document.activeElement.getAttribute('aria-label') === 'Edit Shopping budget', null, { timeout: 3000 }); step('focus returns to the Edit button');
  await page.getByRole('button', { name: 'Edit Shopping budget' }).click();
  await dlg.waitFor();
  await dlg.getByLabel('Monthly limit').fill('600000');
  await dlg.getByRole('button', { name: 'Save changes' }).click();
  await dlg.waitFor({ state: 'detached' });
  await page.waitForSelector('text=Budget updated');
  t = await main();
  assert.ok(/On track/.test(await card('Shopping').innerText()));
  assert.ok(/380,000đ remaining/.test(t), t.slice(0, 300));
  assert.ok(!/Shopping is .* over budget/.test(t)); step('raising the Shopping limit clears the banner and updates the totals');
  await page.reload(); await page.waitForSelector('text=remaining');
  assert.ok(/380,000đ remaining/.test(await main())); step('change persisted after reload');

  // dashboard reflects it
  await page.getByRole('link', { name: 'Dashboard', exact: true }).click();
  await page.waitForURL('**/dashboard');
  await page.waitForSelector('text=Budget usage');
  assert.ok(/380,000đ/.test(await main())); step('dashboard shows the new remaining amount');
  await page.getByRole('link', { name: 'Budgets', exact: true }).first().click(); await page.waitForURL('**/budgets');

  // delete transport
  await page.getByRole('button', { name: 'Edit Transport budget' }).click(); await dlg.waitFor();
  await dlg.getByRole('button', { name: 'Delete budget' }).click();
  const ad = page.getByRole('alertdialog'); await ad.waitFor();
  await page.keyboard.press('Escape'); await ad.waitFor({ state: 'detached' });
  assert.ok(await dlg.isVisible()); step('Escape on the delete confirmation keeps the edit dialog open');
  await dlg.getByRole('button', { name: 'Delete budget' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete budget' }).click();
  await page.waitForSelector('text=Budget deleted');
  assert.equal(await page.locator('main h3').count(), 4); step('delete removes the card');

  // create: Food is taken so it must not be offered
  await page.getByRole('button', { name: /Create budget/ }).first().click(); await dlg.waitFor();
  const opts = await dlg.getByLabel('Category').locator('option').allInnerTexts();
  assert.deepEqual(opts, ['Select category', 'Transport', 'Other']); step('create dialog only offers categories without a budget');
  await dlg.getByRole('button', { name: 'Create budget' }).click();
  assert.ok(/Choose a category/.test(await dlg.innerText()) && /greater than 0/.test(await dlg.innerText())); step('create validates category and limit');
  await dlg.getByLabel('Category').selectOption('transport');
  await dlg.getByLabel('Monthly limit').fill('150000');
  { const dt = await dlg.innerText(); assert.ok(/You.ve spent 120,000đ/.test(dt), dt); } step('shows what is already spent in that category');
  await dlg.getByRole('button', { name: 'Create budget' }).click();
  await dlg.waitFor({ state: 'detached' });
  await page.waitForSelector('text=Budget created');
  assert.ok(/Transport/.test(await main()) && await page.locator('main h3').count() === 5); step('create adds the card');
  await page.getByRole('button', { name: /Create budget/ }).first().click(); await dlg.waitFor();
  await dlg.getByLabel('Category').selectOption('other'); await dlg.getByLabel('Monthly limit').fill('50000');
  await dlg.getByRole('button', { name: 'Create budget' }).click(); await dlg.waitFor({ state: 'detached' });
  assert.ok(await page.getByRole('button', { name: /Create budget/ }).first().isDisabled()); step('Create budget disabled once every category has one');
  await page.screenshot({ path: SP + '/s3-six.png', fullPage: true });

  // empty state
  const list = await (await page.request.get(BASE + '/api/budgets')).json();
  for (const b of list.budgets) await page.request.delete(BASE + '/api/budgets/' + b.id);
  await page.reload();
  await page.waitForSelector('text=No budgets yet');
  assert.ok(await page.getByRole('button', { name: 'Create budget' }).isVisible()); step('empty state: "No budgets yet" + Create budget');
  await page.screenshot({ path: SP + '/s3-empty.png' });
  await page.getByRole('link', { name: 'Dashboard', exact: true }).click(); await page.waitForURL('**/dashboard');
  await page.waitForSelector('text=Budget usage');
  assert.ok(/No budgets yet/.test(await main())); step('dashboard handles having no budgets');
  await page.screenshot({ path: SP + '/s3-dashboard-empty.png' });

  // mobile
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(BASE + '/budgets');
  await page.getByRole('button', { name: 'Create budget' }).click();
  await page.getByRole('dialog').waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)); step('mobile: no horizontal scroll');
  await page.screenshot({ path: SP + '/s3-mobile.png' });

  assert.deepEqual(errors, [], errors.join('\n'));
  step('no console errors');
  await browser.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
