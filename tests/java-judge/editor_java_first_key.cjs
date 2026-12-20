const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE);
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto('http://127.0.0.1:5279/fixture');
  await page.waitForFunction(()=>!document.querySelector('#code')?.disabled);
  await page.evaluate(()=>window.fixtureFocus());
  const start=Date.now();
  await page.keyboard.press('l');
  await page.waitForFunction(()=>document.querySelector('#result')?.textContent==='length');
  assert.equal(errors.length,0,errors.join('; '));
  assert.equal(await page.locator('#code').inputValue(),'class Probe { int f(){ return "fixture".l; } }');
  const elapsed=Number(await page.locator('#result').getAttribute('data-ms'));
  assert(Number.isFinite(elapsed)&&elapsed>0);
  process.stdout.write(JSON.stringify({first_key_to_gateway_hint_ms:elapsed,browser_total_ms:Date.now()-start}));
 }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
