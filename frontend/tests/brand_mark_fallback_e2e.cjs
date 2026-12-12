'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5173';
const screenshot=path.resolve(__dirname,'..','..','.playwright-mcp','brand-mark-fallback.png');
let checks=0;

function check(value,message){assert(value,message);checks++;console.log('[check] '+message);}

async function main(){
 fs.mkdirSync(path.dirname(screenshot),{recursive:true});
 const browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
 const context=await browser.newContext({viewport:{width:1440,height:900}}),page=await context.newPage();
 page.setDefaultTimeout(15000);
 const errors=[],svgResponses=[];
 page.on('pageerror',error=>errors.push(error.message));
 page.on('response',response=>{if(new URL(response.url()).pathname==='/favicon.svg')svgResponses.push(response.headers()['content-type']||'');});
 await page.route('**/invalid-brand-logo-for-test.avif',route=>route.abort('failed'));
 try{
  await page.goto(`${origin}/tests/brand_mark_fallback_mock.html`,{waitUntil:'domcontentloaded'});
  for(const [scenario,label] of [
   ['blank-full','空白 Logo 测试平台'],['blank-short','空白测试'],
   ['failed-full','自定义 Logo 测试平台'],['failed-short','自定义测试']
  ]){
   const card=page.locator(`.branding-qa-card[data-case="${scenario}"]`),image=card.locator('img.site-logo'),brandName=card.locator('.site-brand-name');
   await page.waitForFunction(element=>element?.getAttribute('src')==='/favicon.svg'&&element.complete&&element.naturalWidth>0,await image.elementHandle());
   check(await image.getAttribute('src')==='/favicon.svg',scenario+' uses the default SVG path');
   check(await image.evaluate(element=>element.complete&&element.naturalWidth>0),scenario+' default SVG loaded');
   check(await brandName.innerText()===label,scenario+' retains the selected brand name');
  }
  check(svgResponses.some(value=>value.includes('image/svg+xml')),'default branding asset has SVG response content type');
  check(errors.length===0,'branding fixture has no browser exceptions: '+errors.join('; '));
  await page.screenshot({path:screenshot,fullPage:true,animations:'disabled'});
  console.log('[screenshot] '+screenshot);
  console.log('[result] '+checks+' checks passed');
 }finally{
  await context.close();
  await browser.close();
 }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
