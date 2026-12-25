const { chromium } = require('playwright');
const assert = require('assert');
const fs = require('fs');
const { unzipSync, strFromU8 } = require('fflate');
const BASE = 'http://localhost:3000', SP = process.argv[2];
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  const step = s => console.log('✓', s);
  const main = async () => await page.locator('main').innerText();
  const link = n => page.getByRole('link', { name: n, exact: true });

  const login = async (email, pw) => {
    await page.goto(BASE + '/login');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(pw);
    await page.getByRole('button', { name: /log in/i }).click();
    await page.waitForURL('**/dashboard');
  };

  // ---------- a throw-away user for the profile / delete flows ----------
  const mail = `e2e-${Date.now()}@test.dev`;
  await page.goto(BASE + '/register');
  await page.getByLabel('Your name').fill('Tester One');
  await page.getByLabel('Email').fill(mail);
  await page.getByLabel('Password', { exact: true }).fill('Demo1234');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.waitForURL('**/dashboard');
  await link('Settings').click();
  await page.waitForURL('**/settings');
  await page.waitForSelector('text=Save profile');
  let t = await main();
  for (const s of ['Settings', 'Profile', 'Preferences', 'Categories management', 'Manage categories', 'Add, edit or merge categories. Changes affect only your records.', 'Export your data', 'Receipt images are included in a separate folder when available.', 'Delete account', 'Log out', 'Save preferences', 'Export data'])
    assert.ok(t.includes(s), 'missing copy: ' + s);
  assert.equal(await page.getByLabel('Name', { exact: true }).inputValue(), 'Tester One');
  assert.equal(await page.getByLabel('Email', { exact: true }).inputValue(), mail);
  assert.ok(await page.getByLabel('Currency').inputValue() === 'VND' && await page.getByLabel('Language').inputValue() === 'en');
  assert.ok(/VND/.test(await page.getByLabel('Currency').evaluate(e => e.selectedOptions[0].textContent)));
  step('settings page copy + profile/preferences prefilled');
  await page.screenshot({ path: SP + '/set-desktop.png', fullPage: true });

  // profile: validation then save
  await page.getByLabel('Name', { exact: true }).fill('');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await page.waitForSelector('[aria-invalid="true"]');
  step('empty name is rejected inline');
  await page.getByLabel('Name', { exact: true }).fill('Linh Nguyen');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await page.waitForSelector('text=Profile saved');
  await page.getByRole('button', { name: 'Account menu' }).filter({ hasText: 'L' }).waitFor();
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByText('Linh Nguyen', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  step('profile name saved and the shell shows the new first name');

  // email change needs the password
  const newMail = `e2e2-${Date.now()}@test.dev`;
  await page.getByLabel('Email', { exact: true }).fill(newMail);
  await page.getByLabel('Current password').waitFor();
  await page.getByRole('button', { name: 'Save profile' }).click();
  await page.waitForSelector('text=/password/i >> visible=true');
  assert.equal((await page.getByLabel('Email', { exact: true }).inputValue()), newMail);
  await page.getByLabel('Current password').fill('WrongPass9');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await page.waitForSelector("text=That password isn't right.");
  await page.getByLabel('Current password').fill('Demo1234');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await page.getByLabel('Current password').waitFor({ state: 'detached' });
  await page.waitForSelector('text=Use your new email the next time you log in.');
  step('email change: needs password, wrong refused, right accepted');

  // preferences
  await page.getByRole('button', { name: 'Save preferences' }).click();
  await page.waitForSelector('text=Preferences saved');
  step('preferences saved');

  // export (custom range validation, then a real download)
  await page.getByLabel('Date range').selectOption('custom');
  await page.getByLabel('From', { exact: true }).fill('2026-05-01');
  await page.getByLabel('To', { exact: true }).fill('2026-01-01');
  await page.getByRole('button', { name: 'Export data' }).click();
  await page.waitForSelector('text=The start date must be before the end date.');
  step('export refuses a backwards range');
  await page.getByLabel('Date range').selectOption('all');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export data' }).click()]);
  assert.match(dl.suggestedFilename(), /^spendwise-export-\d{4}-\d{2}-\d{2}\.zip$/);
  const zp = SP + '/dl.zip'; await dl.saveAs(zp);
  const files = unzipSync(new Uint8Array(fs.readFileSync(zp)));
  assert.ok(files['transactions.csv'] && files['categories.csv'] && files['README.txt']);
  await page.waitForSelector('text=Export ready');
  step('export downloads a valid ZIP: ' + Object.keys(files).length + ' files');

  // log out
  await page.getByRole('button', { name: 'Log out' }).click();
  await page.waitForURL('**/login');
  await page.goto(BASE + '/settings');
  await page.waitForURL('**/login**');
  step('log out ends the session; /settings now redirects to login');

  // delete account
  await login(newMail, 'Demo1234');
  await link('Settings').click();
  await page.waitForSelector('text=Save profile');
  await page.getByRole('button', { name: 'Delete account' }).click();
  const dlg = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  await dlg.waitFor();
  await dlg.getByRole('button', { name: /delete/i }).click();
  await dlg.getByText('Enter your password to continue.').waitFor();
  await dlg.getByLabel(/password/i).fill('WrongPass9');
  await dlg.getByRole('button', { name: /delete/i }).click();
  await dlg.getByText(/isn't right/).waitFor();
  assert.ok(page.url().includes('/settings'));
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'hidden' });
  step('delete account: empty and wrong password refused, Escape closes');
  await page.getByRole('button', { name: 'Delete account' }).click();
  await dlg.getByLabel(/password/i).fill('Demo1234');
  await dlg.getByRole('button', { name: /delete/i }).click();
  await page.waitForURL('**/login?deleted=1');
  await page.waitForSelector('text=Your account and all its records were deleted.');
  await page.getByLabel('Email').fill(newMail);
  await page.getByLabel('Password', { exact: true }).fill('Demo1234');
  await page.getByRole('button', { name: /log in/i }).click();
  await page.waitForSelector('text=/incorrect|invalid|wrong|isn.t right/i');
  step('account deleted: notice shown, old credentials no longer work');

  // mobile
  const m = await browser.newContext({ viewport: { width: 375, height: 800 } });
  const mp = await m.newPage();
  await mp.goto(BASE + '/login');
  await mp.getByLabel('Email').fill('demo@spendwise.app');
  await mp.getByLabel('Password', { exact: true }).fill('Demo1234');
  await mp.getByRole('button', { name: /log in/i }).click();
  await mp.waitForURL('**/dashboard');
  await mp.goto(BASE + '/settings');
  await mp.waitForSelector('text=Save profile');
  const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(over <= 0, 'horizontal scroll on mobile: ' + over);
  await mp.screenshot({ path: SP + '/set-mobile.png', fullPage: true });
  step('mobile 375px: no horizontal scroll');

  assert.deepEqual(errors, []);
  step('no console errors');
  await browser.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
