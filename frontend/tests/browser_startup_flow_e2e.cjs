'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5173';
const screenshotDirectory=path.resolve(__dirname,'..','..','.playwright-mcp');
let checks=0;

function check(value,message){assert(value,message);checks++;console.log('[check] '+message);}

function makeGate(name,afterRelease,order){
  let reached,release;
  const arrived=new Promise(resolve=>{reached=resolve;});
  const pending=new Promise(resolve=>{release=resolve;});
  return {
    arrived,
    release,
    async intercept(route){order.push(name);reached();await pending;return afterRelease(route);}
  };
}

async function progressPercent(page){
  return page.locator('.startup-track').evaluate(track=>{
    const bar=getComputedStyle(track,'::after'),trackWidth=parseFloat(getComputedStyle(track).width),barWidth=parseFloat(bar.width);
    return Math.round(barWidth/trackWidth*100);
  });
}

async function inspectSplash(page,expectedPercent,expectedMessage,expectedStage){
  const splash=page.locator('.browser-startup');
  await splash.waitFor({state:'visible'});
  await page.waitForFunction(expected=>{
    const track=document.querySelector('.startup-track');
    if(!track)return false;
    const trackWidth=parseFloat(getComputedStyle(track).width),barWidth=parseFloat(getComputedStyle(track,'::after').width);
    return Math.round(barWidth/trackWidth*100)===expected;
  },expectedPercent);
  check(await splash.getAttribute('data-stage')===expectedStage,'startup stage is '+(expectedStage||'initial'));
  check(await progressPercent(page)===expectedPercent,`startup progress is ${expectedPercent}%`);
  const message=page.locator('.browser-startup > p');
  check(await message.innerText()===expectedMessage,`startup message is ${expectedMessage}`);
  check(await message.evaluate(element=>getComputedStyle(element).fontSize)==='13px','startup message uses 13px type');
  const heading=page.getByRole('heading',{name:'正在加载智慧课程平台',exact:true});
  check(await heading.count()===1&&await heading.isVisible(),'startup heading remains visible to assistive technology');
  const clipping=await heading.evaluate(element=>{
    const style=getComputedStyle(element),rect=element.getBoundingClientRect();
    return style.position==='absolute'&&style.overflow==='hidden'&&style.clipPath.includes('inset')&&rect.width<=1&&rect.height<=1;
  });
  check(clipping,'startup heading is visually clipped');
  const image=page.locator('.browser-startup img');
  check((await image.getAttribute('src'))?.endsWith('.svg')===true,'startup image uses an SVG asset');
  // The splash can paint before the favicon has finished decoding on cold starts.
  await image.evaluate(element=>element.decode());
  check(await image.evaluate(element=>element.complete&&element.naturalWidth>0),'startup SVG image loaded');
}

async function runProgressFlow(browser,{pathname,width,height,scheme,storageKey,screenshotName}){
  const context=await browser.newContext({viewport:{width,height},colorScheme:scheme});
  const page=await context.newPage();
  page.setDefaultTimeout(20000);
  await page.addInitScript(({key,theme})=>localStorage.setItem(key,JSON.stringify(theme)),{
    key:storageKey,
    theme:scheme==='light'
      ?{background:'#f6f8fc',foreground:'#182b43',scheme:'light'}
      :{background:'#07111f',foreground:'#edf5ff',scheme:'dark'}
  });

  const order=[];
  const capabilityGate=makeGate('browser-capability.js',route=>route.continue(),order);
  const entryGate=makeGate('main.tsx',route=>route.continue(),order);
  const apiGate=makeGate('API',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'test gate released'})}),order);
  let brandingPaused=false;
  const faviconResponse=page.waitForResponse(response=>new URL(response.url()).pathname==='/favicon.svg');

  await page.route('**/browser-capability.js',route=>capabilityGate.intercept(route));
  await page.route('**/src/main.tsx*',route=>entryGate.intercept(route));
  await page.route('**/api/v1/**',async route=>{
    const url=new URL(route.request().url()),pathname=url.pathname;
    const json=(status,value)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(value)});
    if(pathname==='/api/v1/auth/branding'){
      if(!brandingPaused){brandingPaused=true;return apiGate.intercept(route);}
      return json(503,{error:'test gate released'});
    }
    if(pathname==='/api/v1/auth/options')return json(200,{cas:false,ldap:false,local:true,providers:[]});
    if(pathname==='/api/v1/me')return json(401,{error:'未登录'});
    return json(200,{});
  });

  try{
    await page.goto(origin+pathname,{waitUntil:'commit'});
    await page.locator('.browser-startup').waitFor({state:'visible'});
    await capabilityGate.arrived;
    await inspectSplash(page,24,'正在检查浏览器兼容性…',null);
    const icon=await faviconResponse;
    check((icon.headers()['content-type']||'').includes('image/svg+xml'),'startup SVG response has the SVG content type');
    check(await page.evaluate(()=>document.documentElement.style.colorScheme)===scheme,`startup uses ${scheme} color scheme`);

    capabilityGate.release();
    await entryGate.arrived;
    await page.locator('.browser-startup[data-stage="app"]').waitFor({state:'visible'});
    await inspectSplash(page,58,'正在加载应用…','app');

    entryGate.release();
    await apiGate.arrived;
    await page.locator('.browser-startup[data-stage="workspace"]').waitFor({state:'visible'});
    await inspectSplash(page,86,'正在准备教学空间…','workspace');
    check(order.join(',')==='browser-capability.js,main.tsx,API','startup waits in browser capability, main entry, and API order');
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'startup view has no horizontal overflow');
    await page.screenshot({path:path.join(screenshotDirectory,screenshotName),fullPage:true,animations:'disabled'});
    console.log('[screenshot] '+path.join(screenshotDirectory,screenshotName));
  }finally{
    apiGate.release();
    await context.close();
  }
}

async function runFailureFlow(browser){
  const context=await browser.newContext({viewport:{width:1440,height:900},colorScheme:'light'});
  const page=await context.newPage();
  page.setDefaultTimeout(20000);
  let entryBlocked=false;
  await page.route('**/src/main.tsx*',async route=>{entryBlocked=true;return route.abort('failed');});
  try{
    await page.goto(origin+'/login',{waitUntil:'domcontentloaded'});
    const splash=page.locator('.browser-startup[data-stage="error"]');
    await splash.waitFor({state:'visible'});
    check(entryBlocked,'main.tsx request was blocked');
    check(await page.getByRole('heading',{name:'应用加载失败',exact:true}).isVisible(),'blocked main entry shows the failure heading');
    check(await page.locator('#startup-message').innerText()==='请检查网络连接并刷新页面。','blocked main entry shows the retry message');
    check(await page.locator('.startup-track').evaluate(element=>getComputedStyle(element).display)==='none','failure state hides the progress track');
    await page.screenshot({path:path.join(screenshotDirectory,'browser-startup-failure-desktop.png'),fullPage:true,animations:'disabled'});
    console.log('[screenshot] '+path.join(screenshotDirectory,'browser-startup-failure-desktop.png'));
  }finally{
    await context.close();
  }
}

async function main(){
  fs.mkdirSync(screenshotDirectory,{recursive:true});
  const browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  try{
    await runProgressFlow(browser,{pathname:'/login',width:1440,height:900,scheme:'light',storageKey:'smartcourse.surface.login',screenshotName:'browser-startup-desktop-light.png'});
    await runProgressFlow(browser,{pathname:'/',width:393,height:852,scheme:'dark',storageKey:'smartcourse.surface.home',screenshotName:'browser-startup-mobile-dark.png'});
    await runFailureFlow(browser);
    console.log('[result] '+checks+' checks passed');
  }finally{
    await browser.close();
  }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
