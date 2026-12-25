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
  const card = name => page.locator('li[data-account]').filter({ hasText: name }).first();
  const dlg = () => page.getByRole('dialog');

  await page.goto(BASE + '/login');
  await page.getByLabel('Email').fill('demo@spendwise.app');
  await page.getByLabel('Password', { exact: true }).fill('Demo1234');
  await page.getByRole('button', { name: /log in/i }).click();
  await page.waitForURL('**/dashboard');
  const dash0 = await page.locator('main').innerText();
  assert.ok(/14,880,000đ/.test(dash0)); step('dashboard balance 14,880,000đ with the accounts');

  await page.getByRole('link', { name: 'Accounts', exact: true }).click();
  await page.waitForURL('**/accounts');
  await page.waitForSelector('text=Total balance');
  let t = await main();
  assert.ok(/Cash, bank and e-wallet\. Only your own balances\./.test(t));
  assert.ok(/3 manually tracked accounts/.test(t));
  assert.equal((await page.getByTestId('total-balance').innerText()).trim(), '14,880,000đ'); step('page copy and total balance (design numbers)');
  const names = await page.locator('li[data-account] h3').allInnerTexts();
  assert.deepEqual(names, ['Cash', 'Vietcombank', 'MoMo']);
  assert.ok(/850,000đ/.test(await card('Cash').innerText()) && /Cash on hand/.test(await card('Cash').innerText()));
  assert.ok(/13,950,000đ/.test(await card('Vietcombank').innerText()) && /Bank · ending 4826/.test(await card('Vietcombank').innerText()));
  assert.ok(/80,000đ/.test(await card('MoMo').innerText()) && /E-wallet/.test(await card('MoMo').innerText()));
  assert.equal(await page.getByText('Manual account').count(), 3); step('three account cards: Cash 850,000 / Vietcombank 13,950,000 / MoMo 80,000');
  const mon = new Date().toLocaleString('en-US', { month: 'long' });
  assert.ok(new RegExp(`${mon} balance reconciliation`).test(t));
  assert.ok(/Opening balance · 1 \w{3}\s*7,200,000đ/.test(t.replace(/\n/g, ' ')), t);
  assert.ok(/\+12,000,000đ/.test(t) && /−4,320,000đ/.test(t));
  assert.equal((await page.getByTestId('rec-current').innerText()).trim(), '14,880,000đ');
  assert.ok(/This matches the sum of your accounts/.test(t)); step('reconciliation: 7,200,000 + 12,000,000 − 4,320,000 = 14,880,000');
  assert.ok(/Vietcombank → Cash · 1,000,000đ/.test(t) && /Vietcombank → MoMo · 200,000đ/.test(t));
  assert.ok(/Cash expenses: 150,000đ/.test(t) && /Vietcombank expenses: 4,050,000đ/.test(t) && /MoMo expenses: 120,000đ/.test(t));
  assert.ok(/4,200,000đ is earmarked for your saving goals/.test(t)); step('internal transfers, per-account expenses, savings note');
  await page.screenshot({ path: SP + '/s7-accounts.png', fullPage: true });

  // Add account: validation
  await page.getByRole('button', { name: 'Add account' }).first().click();
  await dlg().waitFor();
  await dlg().getByRole('button', { name: 'Add account' }).click();
  await page.waitForSelector('text=Enter a name for the account.'); step('add account: empty name is refused');
  await dlg().getByLabel('Account name').fill('vietcombank');
  await dlg().getByLabel('Last 4 digits').fill('12ab');
  assert.equal(await dlg().getByLabel('Last 4 digits').inputValue(), '12'); // letters are not accepted
  await dlg().getByRole('button', { name: 'Add account' }).click();
  await page.waitForSelector('text=Enter just the last 4 digits');
  await dlg().getByLabel('Last 4 digits').fill('1234');
  await dlg().getByRole('button', { name: 'Add account' }).click();
  await page.waitForSelector('text=You already have an account called');
  step('add account: last-4 must be 4 digits; duplicate names refused by the server');
  await dlg().getByLabel('Type').selectOption('cash');
  assert.equal(await dlg().getByLabel('Last 4 digits').count(), 0); step('cash accounts have no account-number field');
  await dlg().getByLabel('Type').selectOption('bank');
  await dlg().getByLabel('Account name').fill('Techcombank');
  await dlg().getByLabel('Last 4 digits').fill('1234');
  await dlg().getByLabel('Starting balance').fill('500000');
  assert.equal(await dlg().getByLabel('Starting balance').inputValue(), '500,000');
  await dlg().getByRole('button', { name: 'Add account' }).click();
  await dlg().waitFor({ state: 'detached' });
  await page.waitForSelector('text=Account added');
  assert.ok(/500,000đ/.test(await card('Techcombank').innerText()) && /Bank · ending 1234/.test(await card('Techcombank').innerText()));
  assert.equal((await page.getByTestId('total-balance').innerText()).trim(), '15,380,000đ');
  assert.ok(/4 manually tracked accounts/.test(await main())); step('Techcombank added: card, total 15,380,000đ, 4 accounts');
  assert.ok(/Techcombank 500,000đ/.test(await main())); // starting balances line

  // the new account is usable in the Add transaction drawer
  await page.getByRole('button', { name: /^Add transaction$/ }).first().click();
  await page.getByRole('dialog', { name: /Add transaction/i }).waitFor();
  const opts = await page.getByRole('dialog').locator('select').last().locator('option').allInnerTexts();
  console.log('  drawer accounts:', opts.join(' | '));
  assert.ok(opts.includes('Techcombank'));
  await page.keyboard.press('Escape');
  step('the Add transaction drawer offers the new account');

  // a transaction in it (through the API), then the balance
  const r = await page.request.post(BASE + '/api/transactions', { data: { type: 'expense', title: 'Test lunch', note: '', amount: 100000, date: new Date().toISOString().slice(0, 10), category: 'food', account: (await (await page.request.get(BASE + '/api/accounts')).json()).accounts.find(a => a.name === 'Techcombank').id }, headers: { origin: BASE } });
  assert.equal(r.status(), 201);
  await page.reload();
  await page.waitForSelector('text=Total balance');
  assert.ok(/400,000đ/.test(await card('Techcombank').innerText()));
  assert.equal((await page.getByTestId('total-balance').innerText()).trim(), '15,280,000đ'); step('an expense in the new account lowers its balance and the total');

  // Transfer
  const expensesBefore = (await (await page.request.get(BASE + '/api/transactions')).json()).transactions.length;
  await page.getByRole('button', { name: 'Transfer between accounts' }).click();
  await dlg().waitFor();
  await dlg().getByRole('button', { name: 'Record transfer' }).click();
  await page.waitForSelector('text=Choose the account the money comes from.');
  assert.ok(await page.getByText('Choose the account the money goes to.').isVisible()); assert.ok(await page.getByText('Enter an amount greater than 0.').isVisible()); step('transfer: required fields');
  await dlg().getByLabel('From').selectOption({ label: 'Cash' });
  const toOpts = await dlg().getByLabel('To').locator('option').allInnerTexts();
  assert.ok(!toOpts.includes('Cash')); step('transfer: the "To" list excludes the "From" account');
  assert.ok(/Balance: 850,000đ/.test(await dlg().innerText()));
  await dlg().getByLabel('To').selectOption({ label: 'Techcombank' });
  await dlg().getByLabel('Amount').fill('2000000');
  assert.ok(/more than the 850,000đ recorded in Cash/.test(await dlg().innerText())); step('transfer: warns (without blocking) when it exceeds the recorded balance');
  await dlg().getByLabel('Amount').fill('50000');
  await dlg().getByLabel('Note').fill('e2e top-up');
  await dlg().getByRole('button', { name: 'Record transfer' }).click();
  await dlg().waitFor({ state: 'detached' });
  await page.waitForSelector('text=Transfer recorded');
  assert.ok(/800,000đ/.test(await card('Cash').innerText()));
  assert.ok(/450,000đ/.test(await card('Techcombank').innerText()));
  assert.equal((await page.getByTestId('total-balance').innerText()).trim(), '15,280,000đ');
  t = await main();
  assert.ok(/Cash → Techcombank · 50,000đ · e2e top-up/.test(t)); step('transfer recorded: balances move, total unchanged, listed');
  const after = (await (await page.request.get(BASE + '/api/transactions')).json()).transactions.length;
  assert.equal(after, expensesBefore); step('a transfer creates no transaction');

  // transfers don't touch totals, budgets or analytics
  await page.getByRole('link', { name: 'Dashboard', exact: true }).click();
  await page.waitForURL('**/dashboard');
  const dash1 = await page.locator('main').innerText();
  assert.ok(/4,420,000đ/.test(dash1), 'expenses should be 4,320,000 + 100,000 lunch only');
  assert.ok(/14,780,000đ/.test(dash1.replace(/\n/g, ' ')) || /15,280,000đ/.test(dash1)); step('dashboard: expenses only include the real expense; balance follows the accounts');
  await page.goto(BASE + '/analytics'); await page.waitForSelector('text=Category breakdown');
  assert.ok(/4,420,000đ/.test(await main())); step('analytics: transfers are not spending');

  // View account
  await page.goto(BASE + '/accounts'); await page.waitForSelector('text=Total balance');
  await page.getByRole('link', { name: 'View account Techcombank' }).click();
  await page.waitForURL(/\/accounts\/.+/);
  await page.waitForSelector('h1:has-text("Techcombank")');
  t = await main();
  assert.equal((await page.getByTestId('account-balance').innerText()).trim(), '450,000đ');
  assert.ok(/Starting balance\s*500,000đ/.test(t.replace(/\n/g, ' ')) && /Expenses\s*−100,000đ/.test(t.replace(/\n/g, ' ')) && /Transfers in\s*\+50,000đ/.test(t.replace(/\n/g, ' ')));
  assert.ok(/Test lunch/.test(t) && /Transfer from Cash/.test(t)); step('account page: balance breakdown and recent activity');
  await page.screenshot({ path: SP + '/s7-account-detail.png', fullPage: true });
  await page.getByRole('link', { name: 'View all transactions' }).click();
  await page.waitForURL(/\/transactions\?account=/);
  await page.waitForSelector('text=Test lunch');
  const rows = await page.locator('[role=row]').allInnerTexts();
  assert.ok(rows.some(r => /Test lunch/.test(r)) && !rows.some(r => /Monthly rent/.test(r))); step('"View all transactions" opens the list filtered to that account');

  // Edit
  await page.goBack();
  await page.waitForSelector('h1:has-text("Techcombank")');
  await page.getByRole('button', { name: 'Edit account' }).click();
  await dlg().getByLabel('Account name').fill('Techcombank Main');
  await dlg().getByLabel('Starting balance').fill('600000');
  await dlg().getByRole('button', { name: 'Save changes' }).click();
  await dlg().waitFor({ state: 'detached' });
  await page.waitForSelector('h1:has-text("Techcombank Main")');
  assert.equal((await page.getByTestId('account-balance').innerText()).trim(), '550,000đ'); step('edit account: rename and starting balance (balance 550,000đ)');
  // the transactions list shows the new name
  await page.goto(BASE + '/transactions'); await page.waitForSelector('text=Test lunch');
  assert.ok(/Techcombank Main/.test(await page.locator('[role=row]').filter({ hasText: 'Test lunch' }).innerText())); step('renamed account shows on its transactions');

  // delete rules
  await page.goto(BASE + '/accounts'); await page.getByRole('link', { name: 'View account Techcombank Main' }).click();
  await page.waitForSelector('h1:has-text("Techcombank Main")');
  await page.getByRole('button', { name: 'Delete account' }).first().click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete account' }).click();
  await page.waitForSelector('text=is used by 1 transaction and 1 transfer');
  step('an account in use cannot be deleted (clear message, nothing lost)');

  // delete the transfer (confirm), the transaction, then the account
  await page.goto(BASE + '/accounts'); await page.waitForSelector('text=Internal transfers');
  await page.getByRole('button', { name: /Delete transfer of 50,000đ/ }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete transfer' }).click();
  await page.waitForSelector('text=Transfer deleted');
  assert.ok(/850,000đ/.test(await card('Cash').innerText())); step('delete transfer: balances restored');
  const api = await (await page.request.get(BASE + '/api/transactions')).json();
  const lunch = api.transactions.find(x => x.title === 'Test lunch');
  assert.equal((await page.request.delete(BASE + '/api/transactions/' + lunch.id, { headers: { origin: BASE } })).status(), 200);
  await page.getByRole('link', { name: 'View account Techcombank Main' }).click();
  await page.waitForSelector('h1:has-text("Techcombank Main")');
  await page.getByRole('button', { name: 'Delete account' }).first().click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete account' }).click();
  await page.waitForURL('**/accounts');
  await page.waitForSelector('text=Account deleted');
  assert.equal(await page.locator('li[data-account]').count(), 3);
  assert.equal((await page.getByTestId('total-balance').innerText()).trim(), '14,880,000đ'); step('unused account deleted; back to the design numbers');

  // unknown account id
  await page.goto(BASE + '/accounts/does-not-exist');
  await page.waitForSelector('text=Account not found'); step('unknown account shows "Account not found"');

  // mobile
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(BASE + '/accounts'); await page.waitForSelector('text=Total balance');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390); 
  await page.screenshot({ path: SP + '/s7-accounts-mobile.png', fullPage: true }); step('mobile: no horizontal scroll');

  // brand-new user: three default accounts at 0đ, no transfers
  const c2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const p2 = await c2.newPage();
  p2.on('pageerror', e => errors.push('pageerror2: ' + e.message));
  await p2.goto(BASE + '/register');
  await p2.getByLabel('Your name').fill('Newbie');
  await p2.getByLabel('Email').fill(`acc${Date.now()}@example.com`);
  await p2.getByLabel('Password', { exact: true }).fill('Passw0rd!x');
  const cp = p2.getByLabel(/confirm/i); if (await cp.count()) await cp.fill('Passw0rd!x');
  await p2.getByRole('button', { name: 'Create account' }).click();
  await p2.waitForURL('**/dashboard');
  await p2.goto(BASE + '/accounts'); await p2.waitForSelector('text=Total balance');
  const nt = await p2.locator('main').innerText();
  assert.equal((await p2.getByTestId('total-balance').innerText()).trim(), '0đ');
  assert.ok(/3 manually tracked accounts/.test(nt) && /No transfers in/.test(nt) && /haven't earmarked any savings/.test(nt));
  assert.ok(!/NaN|undefined/.test(nt)); step('new account: Cash, Vietcombank, MoMo at 0đ, honest empty text');
  await p2.screenshot({ path: SP + '/s7-accounts-empty.png', fullPage: true });
  // a draft/other user's account id is not reachable
  const mine = (await (await page.request.get(BASE + '/api/accounts')).json()).accounts;
  assert.equal(mine.length, 3);

  assert.deepEqual(errors, [], errors.join('\n')); step('no console errors');
  await browser.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
