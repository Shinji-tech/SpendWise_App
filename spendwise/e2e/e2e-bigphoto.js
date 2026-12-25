const { chromium } = require('playwright');
const assert = require('assert');
const BASE='http://localhost:3000', SP=process.argv[2];
(async()=>{
  const b=await chromium.launch(); const page=await (await b.newContext({viewport:{width:1280,height:900}})).newPage();
  const errors=[]; page.on('pageerror',e=>errors.push(e.message));
  await page.goto(BASE+'/login'); await page.getByLabel('Email').fill('demo@spendwise.app'); await page.getByLabel('Password',{exact:true}).fill('Demo1234');
  await page.getByRole('button',{name:/log in/i}).click(); await page.waitForURL('**/dashboard');
  await page.goto(BASE+'/scan-receipt'); await page.waitForSelector('text=up to 4 MB');
  await page.locator('input[type=file]').setInputFiles(SP+'/big.jpg');
  await page.waitForURL(/scan-receipt\/[0-9a-f-]{36}/,{timeout:60000});
  const id=page.url().split('/').pop();
  const size=await page.evaluate(async id=>{const t=(await (await fetch('/api/transactions/'+id)).json()).transaction; return t.receipt.size;},id);
  console.log('stored receipt size:', (size/1e6).toFixed(2),'MB (original 4.97 MB)');
  assert.ok(size>0 && size<2*1024*1024,'photo should have been shrunk well under the limit');
  console.log('✓ a 5 MB photo was shrunk in the browser and scanned');
  assert.deepEqual(errors,[]); await b.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1)});
