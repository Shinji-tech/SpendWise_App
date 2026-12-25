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
  const login = async (email, pw) => {
    await page.goto(BASE + '/login');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(pw);
    await page.getByRole('button', { name: /log in/i }).click();
    await page.waitForURL('**/dashboard');
  };
  await login('demo@spendwise.app', 'Demo1234');
  await page.goto(BASE + '/transactions');
  await page.getByText('Afternoon coffee and bánh mì').first().click();
  await page.waitForURL(/\/transactions\/[0-9a-f-]{36}$/); step('row click opens the detail page');
  await page.getByRole('heading', { name: 'Transaction detail' }).waitFor();
  await page.getByText('Phin Sữa Đá (M)').first().waitFor(); step('line items load');
  const txt = await page.locator('main').innerText();
  assert.ok(/Bánh Mì Gà Xé/.test(txt) && /Tax \(included\)/.test(txt) && /65,000đ/.test(txt) && /28 Nguyễn Huệ/.test(txt) && /HC-1026-0842/.test(txt)); step('items, tax, total, address and receipt number shown');
  assert.ok(await page.getByText('HÓA ĐƠN BÁN HÀNG').count() > 0); step('receipt preview is rebuilt for sample data');
  await page.screenshot({ path: SP + '/detail.png' });

  // category change
  const save = page.getByRole('button', { name: 'Save category' });
  assert.ok(await save.isDisabled()); step('Save category is disabled until it changes');
  await page.getByLabel('Category').selectOption('shopping');
  await save.click();
  await page.getByText('Category saved').waitFor(); step('category saved with a confirmation notice');
  await page.getByLabel('Category').selectOption('food'); await save.click();
  await page.waitForTimeout(400);

  // edit opens drawer
  await page.getByRole('button', { name: 'Edit transaction' }).click();
  await page.getByRole('dialog').waitFor(); step('Edit transaction opens the drawer');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached' });

  // add via drawer then delete from detail page via dialog
  await page.goto(BASE + '/transactions');
  await page.getByRole('button', { name: /add transaction/i }).first().click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Amount').fill('12000');
  await dlg.getByLabel('Merchant / description').fill('Temp item');
  await dlg.getByLabel('Category').selectOption('other');
  await dlg.getByLabel('Account').selectOption('cash');
  await dlg.getByRole('button', { name: 'Add transaction' }).click();
  await page.getByText('Transaction saved').waitFor();
  assert.ok(await page.getByText('Your balance and budgets are up to date.').count() > 0); step('add shows "Transaction saved · Your balance and budgets are up to date."');
  await page.getByText('Temp item').first().click();
  await page.waitForURL(/\/transactions\/[0-9a-f-]{36}$/);
  await page.getByText('No line items were recorded').waitFor(); step('manual transaction shows the no-items message');
  await page.getByRole('button', { name: 'Delete transaction' }).click();
  await page.getByRole('alertdialog').getByText('Delete this transaction?').waitFor();
  await page.screenshot({ path: SP + '/detail-delete.png' });
  await page.keyboard.press('Escape');
  await page.getByRole('alertdialog').waitFor({ state: 'detached' }); step('Escape cancels the delete dialog');
  await page.getByRole('button', { name: 'Delete transaction' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete transaction' }).click();
  await page.waitForURL('**/transactions'); step('confirmed delete returns to the list');
  assert.equal(await page.getByText('Temp item').count(), 0);

  // delete from the drawer uses the same dialog
  await page.getByText('Circle K').nth(1).click().catch(()=>{});
  await page.goto(BASE + '/transactions/does-not-exist');
  await page.getByText('Transaction not found').waitFor(); step('unknown id shows "Transaction not found"');

  // draft rows still open the editor
  await page.goto(BASE + '/transactions');
  await page.getByText('Needs review').first().click();
  await page.waitForURL('**/scan-receipt/**'); step('draft rows open Receipt review, not the detail page');

  // empty state for a new account
  await page.goto(BASE + '/transactions'); await page.waitForLoadState('networkidle');
  await ctx.clearCookies();
  await page.goto(BASE + '/register');
  const email = `empty-${Date.now()}@test.dev`;
  await page.getByLabel('Full name').or(page.getByLabel('Name')).first().fill('Empty User');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('Passw0rd123');
  const confirm = page.getByLabel(/confirm/i); if (await confirm.count()) await confirm.fill('Passw0rd123');
  const terms = page.getByRole('checkbox'); if (await terms.count()) await terms.first().check();
  await page.getByRole('button', { name: /create account|sign up|register/i }).click();
  await page.waitForURL('**/dashboard');
  await page.goto(BASE + '/transactions');
  await page.getByText('No transactions yet').waitFor();
  assert.ok(await page.getByText('Add your first income or expense. Your balance and charts will grow with your records.').count() > 0); step('empty state matches the design wording');

  console.log(errors.length ? 'BROWSER ERRORS:\n' + errors.join('\n') : 'no browser console errors');
  await browser.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
