const { chromium } = require('playwright');
const assert = require('assert');
const BASE = 'http://localhost:3000', SP = process.argv[2], FAKE = 'http://localhost:8000';
const mode = m => fetch(FAKE + '/__mode', { method: 'POST', body: JSON.stringify({ mode: m }) });
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  const step = s => console.log('✓', s);
  const bal = async () => { await page.goto(BASE + '/dashboard'); return (await page.locator('main').innerText()); };

  await page.goto(BASE + '/login');
  await page.getByLabel('Email').fill('demo@spendwise.app');
  await page.getByLabel('Password', { exact: true }).fill('Demo1234');
  await page.getByRole('button', { name: /log in/i }).click();
  await page.waitForURL('**/dashboard');
  const before = await bal();

  await page.getByRole('link', { name: 'Scan receipt' }).click();
  await page.waitForURL('**/scan-receipt');
  await page.waitForSelector('text=Upload a receipt');
  assert.ok(/Choose receipt/.test(await page.locator('main').innerText()));
  assert.ok(/clearer receipt/i.test(await page.locator('main').innerText()));
  await page.screenshot({ path: SP + '/s2-scan-idle.png' }); step('scan page idle: dropzone + tips');

  // ---- low confidence scan -> review
  await mode('lowconf');
  await page.setInputFiles('input[type=file]', SP + '/receipt-big.png');
  await page.waitForURL(/scan-receipt\/[\w-]+$/, { timeout: 15000 }); step('scan goes straight to the review page');
  await page.waitForSelector('text=Receipt review');
  let txt = await page.locator('main').innerText();
  assert.ok(/Total doesn.t match the sum of items/.test(txt));
  assert.ok(/Extracted total: 75,000/.test(txt) && /Computed total: 65,000/.test(txt) && /Difference: 10,000/.test(txt));
  assert.ok(/Draft not posted/.test(txt)); step('mismatch banner with extracted/computed/difference');
  const confirm = page.getByRole('button', { name: 'Confirm and save' });
  assert.ok(await confirm.isDisabled()); step('Confirm and save disabled while mismatched');
  assert.ok(await page.locator('main img[alt^="Receipt"]').count() >= 1); step('original photo shown');
  await page.screenshot({ path: SP + '/s2-review-mismatch.png', fullPage: true });
  const mid = page.url().split('/').pop();

  // draft is excluded from balance
  const during = await bal();
  assert.equal(before.match(/Balance\s+[\d,.]+/)?.[0], during.match(/Balance\s+[\d,.]+/)?.[0]); step('draft does not change the dashboard balance');

  // list row opens review
  await page.goto(BASE + '/transactions');
  await page.getByText('Phin', { exact: false }).first().count();
  await page.goto(BASE + '/scan-receipt/' + mid);
  await page.waitForSelector('text=Receipt review');

  await page.getByRole('button', { name: 'Zoom receipt' }).click();
  await page.getByRole('dialog').waitFor(); await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached' }); step('zoom modal opens and closes with Escape');

  await page.getByRole('button', { name: 'Add or edit line items' }).click();
  assert.ok(await page.getByLabel('Item 1 name').isVisible()); step('line items become editable');
  await page.getByRole('button', { name: 'Done editing' }).click();
  await page.getByRole('button', { name: 'Use computed total' }).click();
  assert.equal(await page.getByLabel('Extracted total').inputValue(), '65,000');
  assert.ok(!(await page.locator('main').innerText()).includes("Total doesn't match")); step('"Use computed total" fixes the mismatch');
  assert.ok(await confirm.isEnabled());
  await page.getByLabel('Note').fill('Morning coffee');
  await confirm.click();
  await page.waitForURL(/\/transactions\/[\w-]+$/, { timeout: 10000 });
  await page.waitForSelector('text=Receipt confirmed'); step('Confirm and save → detail page + toast');
  await page.screenshot({ path: SP + '/s2-confirmed.png' });
  const after = await bal();
  assert.notEqual(before.match(/Balance\s+[\d,.]+/)?.[0], after.match(/Balance\s+[\d,.]+/)?.[0]); step('balance changed only after confirming');
  await page.goto(BASE + '/scan-receipt/' + mid);
  await page.waitForURL(/\/transactions\/[\w-]+$/); step('confirmed receipt redirects away from review');

  // ---- invalid inputs on a clean scan, then discard
  await mode('ok');
  await page.goto(BASE + '/scan-receipt');
  await page.setInputFiles('input[type=file]', SP + '/receipt-big.png');
  await page.waitForURL(/scan-receipt\/[\w-]+$/, { timeout: 15000 });
  await page.waitForSelector('text=Receipt review');
  assert.ok(await page.getByRole('button', { name: 'Confirm and save' }).isEnabled()); step('consistent receipt can be confirmed straight away');
  await page.getByLabel('Merchant').fill('');
  await page.getByRole('button', { name: 'Confirm and save' }).click();
  assert.ok(/Enter the merchant name/.test(await page.locator('main').innerText())); step('empty merchant is rejected inline');
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  const dlg = page.getByRole('alertdialog'); await dlg.waitFor();
  await page.keyboard.press('Escape'); await dlg.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard receipt' }).click();
  await page.waitForURL('**/scan-receipt', { timeout: 10000 });
  await page.waitForSelector('text=Receipt discarded'); step('discard asks first, then deletes and returns to Scan');

  // ---- unreadable
  await mode('unreadable');
  await page.setInputFiles('input[type=file]', SP + '/receipt-big.png');
  await page.waitForSelector("text=We couldn't read this receipt", { timeout: 15000 });
  await page.screenshot({ path: SP + '/s2-failed.png' });
  assert.ok(await page.getByRole('button', { name: 'Retry upload' }).isVisible());
  step('unreadable → failure state with Retry upload');
  await page.getByRole('button', { name: 'Enter manually' }).click();
  const drawer = page.getByRole('dialog'); await drawer.waitFor();
  assert.ok(/Your file is attached/.test(await drawer.innerText())); step('"Enter manually" opens the drawer with the file attached');
  await page.keyboard.press('Escape');
  await mode('ok');

  // ---- PDF
  await page.goto(BASE + '/scan-receipt');
  await page.setInputFiles('input[type=file]', SP + '/test.pdf');
  await page.waitForSelector('text=/PDF/i');
  txt = await page.locator('main').innerText();
  assert.ok(/enter|manual/i.test(txt)); step('PDF goes to the manual-entry path');
  await page.screenshot({ path: SP + '/s2-pdf.png' });

  // ---- cancel while processing
  await mode('slow');
  await page.goto(BASE + '/scan-receipt');
  await page.setInputFiles('input[type=file]', SP + '/receipt-big.png');
  await page.getByRole('button', { name: 'Cancel scan' }).waitFor({ timeout: 5000 });
  await page.screenshot({ path: SP + '/s2-processing.png' });
  assert.ok(/Reading your receipt/.test(await page.locator('main').innerText()));
  await page.getByRole('button', { name: 'Cancel scan' }).click();
  await page.waitForSelector('text=Upload a receipt');
  await page.waitForTimeout(2500);
  assert.ok(/scan-receipt$/.test(page.url())); step('Cancel scan returns to idle and does not navigate');
  await mode('ok');
  const list = await (await page.request.get(BASE + '/api/transactions')).json();
  const drafts = list.transactions.filter(t => t.status === 'needs_review');
  console.log('  drafts left after cancel:', drafts.map(d => d.title + ' ' + d.amount).join(' | '));

  // ---- not found
  await page.goto(BASE + '/scan-receipt/does-not-exist');
  await page.waitForSelector('text=Receipt not found'); step('unknown id shows not-found');

  // ---- seeded draft row opens review
  await page.goto(BASE + '/transactions');
  const draftRow = page.locator('tr, [role=row]').filter({ hasText: /Needs review|Review/ }).first();
  if (await draftRow.count()) { await draftRow.click(); await page.waitForURL(/scan-receipt\/[\w-]+$/); step('draft row on Transactions opens Receipt review'); await page.screenshot({ path: SP + '/s2-review-seed.png', fullPage: true }); }

  assert.deepEqual(errors, [], errors.join('\n'));
  step('no console errors');
  await browser.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
