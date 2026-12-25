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
  const card = n => page.locator('main li').filter({ has: page.getByRole('heading', { name: n }) });
  const dlg = page.getByRole('dialog');

  await page.goto(BASE + '/login');
  await page.getByLabel('Email').fill('demo@spendwise.app');
  await page.getByLabel('Password', { exact: true }).fill('Demo1234');
  await page.getByRole('button', { name: /log in/i }).click();
  await page.waitForURL('**/dashboard');
  await page.waitForSelector('text=Saving goals');
  assert.ok(/Emergency fund/.test(await page.locator('main').innerText())); step('dashboard card shows saved goals');
  await page.getByRole('link', { name: 'Goals', exact: true }).click();
  await page.waitForURL('**/goals');
  await page.waitForSelector('text=Your saving goals');
  let t = await main();
  assert.ok(/4,200,000đ saved/.test(t) && /Across 2 goals · 12,000,000đ combined target/.test(t)); step('summary: 4,200,000đ saved across 2 goals');
  assert.ok(/Savings are earmarked, not extra money\./.test(t)); step('earmarked note');
  const em = await card('Emergency fund').innerText();
  assert.ok(/3,000,000đ\s+saved of 6,000,000đ/.test(em) && /50%/.test(em) && /3,000,000đ left to save/.test(em) && /750,000đ \/ month suggested/.test(em) && /4 contributions · /.test(em), em); step('Emergency fund card: 50%, left to save, suggested per month');
  const lp = await card('New laptop').innerText();
  assert.ok(/20%/.test(lp) && /4,800,000đ left to save/.test(lp) && /6 contributions/.test(lp), lp); step('New laptop card');
  await page.screenshot({ path: SP + '/s4-goals.png', fullPage: true });

  // add savings
  await page.getByRole('button', { name: 'Add savings to Emergency fund' }).click();
  await dlg.waitFor();
  assert.ok(/3,000,000đ left to save/.test(await dlg.innerText()));
  await page.screenshot({ path: SP + '/s4-add-savings.png' });
  await dlg.getByRole('button', { name: 'Add savings' }).click();
  assert.ok(/greater than 0/.test(await dlg.innerText())); step('empty amount rejected');
  await dlg.getByLabel('Amount').fill('3500000');
  await dlg.getByRole('button', { name: 'Add savings' }).click();
  assert.ok(/more than the 3,000,000đ left to save/.test(await dlg.innerText())); step('more than what is left is rejected');
  await dlg.getByRole('button', { name: /Use suggested/ }).click();
  assert.equal(await dlg.getByLabel('Amount').inputValue(), '750,000');
  await dlg.getByLabel('Note').fill('Bonus');
  await dlg.getByRole('button', { name: 'Add savings' }).click();
  await dlg.waitFor({ state: 'detached' });
  await page.waitForSelector('text=Savings added');
  t = await main();
  assert.ok(/4,950,000đ saved/.test(t) && /3,750,000đ\s+saved of 6,000,000đ/.test(await card('Emergency fund').innerText()) && /5 contributions/.test(await card('Emergency fund').innerText())); step('add savings updates the card and summary');
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Add savings to Emergency fund', null, { timeout: 3000 }); step('focus returns to the opener');
  await page.reload(); await page.waitForSelector('text=Your saving goals');
  assert.ok(/4,950,000đ saved/.test(await main())); step('persisted after reload');

  // edit
  await page.getByRole('button', { name: 'Edit Emergency fund goal' }).click(); await dlg.waitFor();
  await dlg.getByText('Bonus').waitFor();
  assert.equal(await dlg.getByLabel('Goal name').inputValue(), 'Emergency fund');
  await page.screenshot({ path: SP + '/s4-edit-goal.png' });
  await dlg.getByLabel('Target amount').fill('3000000');
  await dlg.getByRole('button', { name: 'Save changes' }).click();
  assert.ok(/can.t be lower than the 3,750,000đ already saved/.test(await dlg.innerText())); step('target below saved is rejected');
  await dlg.getByLabel('Target amount').fill('8000000');
  await dlg.getByLabel('Goal name').fill('Rainy day fund');
  await dlg.getByRole('button', { name: 'Save changes' }).click();
  await dlg.waitFor({ state: 'detached' }); await page.waitForSelector('text=Goal updated');
  assert.ok(/Rainy day fund/.test(await main()) && /46%/.test(await card('Rainy day fund').innerText())); step('rename + retarget; percentage recalculated');
  // remove a saving
  await page.getByRole('button', { name: 'Edit Rainy day fund goal' }).click(); await dlg.waitFor();
  await dlg.getByRole('button', { name: /Remove 750,000đ saved on/ }).first().click();
  const ad = page.getByRole('alertdialog'); await ad.waitFor();
  await page.keyboard.press('Escape'); await ad.waitFor({ state: 'detached' });
  assert.ok(await dlg.isVisible()); step('Escape on a confirmation leaves the edit dialog open');
  await dlg.getByRole('button', { name: /Remove 750,000đ saved on/ }).first().click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
  await page.waitForSelector('text=Savings removed');
  await page.keyboard.press('Escape'); await dlg.waitFor({ state: 'detached' });
  assert.ok(/3,000,000đ\s+saved of 8,000,000đ/.test(await card('Rainy day fund').innerText())); step('removing a saving updates the goal');

  // create, validations
  await page.getByRole('button', { name: 'Create goal' }).first().click(); await dlg.waitFor();
  await dlg.getByRole('button', { name: 'Create goal' }).click();
  let d = await dlg.innerText();
  assert.ok(/Enter a goal name/.test(d) && /Enter a target greater than 0/.test(d) && /Pick a deadline/.test(d)); step('create validates name, target, deadline');
  await dlg.getByLabel('Goal name').fill('Trip to Da Lat');
  await dlg.getByLabel('Target amount').fill('2400000');
  await dlg.getByLabel('Deadline').fill('2020-01-01');
  await dlg.getByRole('button', { name: 'Create goal' }).click();
  assert.ok(/can.t be in the past/.test(await dlg.innerText())); step('past deadline rejected');
  const soon = new Date(); soon.setMonth(soon.getMonth() + 2); soon.setDate(15);
  const iso = soon.toISOString().slice(0, 10);
  await dlg.getByLabel('Deadline').fill(iso);
  await dlg.getByRole('button', { name: 'Create goal' }).click();
  await dlg.waitFor({ state: 'detached' }); await page.waitForSelector('text=Goal created');
  const trip = await card('Trip to Da Lat').innerText();
  assert.ok(/0%/.test(trip) && /2,400,000đ left to save/.test(trip) && /No contributions yet/.test(trip) && /800,000đ \/ month suggested/.test(trip), trip); step('new goal: 0%, no contributions, suggested = left / months (3 months)');
  assert.ok(await page.locator('main h3').count() === 3);

  // fill a goal completely
  await page.getByRole('button', { name: 'Add savings to Trip to Da Lat' }).click(); await dlg.waitFor();
  await dlg.getByLabel('Amount').fill('2400000');
  await dlg.getByRole('button', { name: 'Add savings' }).click();
  await dlg.waitFor({ state: 'detached' }); await page.waitForSelector('text=Goal reached');
  const done = card('Trip to Da Lat');
  assert.ok(/Goal reached/.test(await done.innerText()) && /100%/.test(await done.innerText()));
  assert.ok(await page.getByRole('button', { name: 'Add savings to Trip to Da Lat' }).isDisabled()); step('fully saved goal: "Goal reached", Add savings disabled');

  // dashboard + advisor
  await page.getByRole('link', { name: 'Dashboard', exact: true }).click(); await page.waitForURL('**/dashboard');
  await page.waitForSelector('text=Saving goals');
  assert.ok(/Rainy day fund/.test(await main())); step('dashboard reflects edited goals');
  await page.getByRole('button', { name: 'Ask the advisor' }).click();
  await page.getByRole('button', { name: 'Am I on track for my goal?' }).click();
  await page.waitForSelector('text=Your Rainy day fund is at 3,000,000đ of 8,000,000đ', { timeout: 5000 }); step('advisor answers from the saved goals');
  await page.getByRole('button', { name: 'Close advisor' }).first().click();

  // delete
  await page.goto(BASE + '/goals'); await page.waitForSelector('text=Your saving goals');
  await page.getByRole('button', { name: 'Edit Trip to Da Lat goal' }).click(); await dlg.waitFor();
  await dlg.getByRole('button', { name: 'Delete goal' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete goal' }).click();
  await page.waitForSelector('text=Goal deleted');
  assert.equal(await page.locator('main h3').count(), 2); step('delete goal removes the card');

  // mobile
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)); step('mobile: no horizontal scroll on Goals');
  await page.screenshot({ path: SP + '/s4-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });

  // empty
  const list = await (await page.request.get(BASE + '/api/goals')).json();
  for (const g of list.goals) await page.request.delete(BASE + '/api/goals/' + g.id);
  await page.reload(); await page.waitForSelector('text=No saving goals yet');
  assert.ok(await page.getByRole('button', { name: 'Create goal' }).isVisible()); step('empty state: "No saving goals yet" + Create goal');
  await page.screenshot({ path: SP + '/s4-empty.png' });
  await page.getByRole('link', { name: 'Dashboard', exact: true }).click(); await page.waitForURL('**/dashboard');
  await page.waitForSelector('text=No saving goals yet'); step('dashboard handles having no goals');

  assert.deepEqual(errors, [], errors.join('\n'));
  step('no console errors');
  await browser.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
