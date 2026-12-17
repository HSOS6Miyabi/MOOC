'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const root=path.resolve(__dirname,'..');
const index=fs.readFileSync(path.join(root,'index.html'),'utf8');
const capability=fs.readFileSync(path.join(root,'public','browser-capability.js'),'utf8');
assert(index.includes('/src/bootstrap.ts'));

async function runCase(browser,recovers){
 let navigations=0,oldLoads=0,newLoads=0;
 const server=http.createServer((req,res)=>{
  const pathname=new URL(req.url,'http://127.0.0.1').pathname;
  res.setHeader('Cache-Control','no-store');
  if(pathname==='/login'){
   navigations++;
   res.setHeader('Content-Type','text/html; charset=utf-8');
   res.end(index.replace('/src/bootstrap.ts',recovers&&navigations>1?'/assets/new.js':'/assets/old.js'));
  }else if(pathname==='/browser-capability.js'){
   res.setHeader('Content-Type','text/javascript; charset=utf-8');res.end(capability);
  }else if(pathname==='/assets/old.js'){
   oldLoads++;
   res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><title>Application fallback</title>');
  }else if(pathname==='/assets/new.js'){
   newLoads++;
   res.setHeader('Content-Type','text/javascript; charset=utf-8');
   res.end("document.getElementById('root').textContent='应用已加载';window.__testBooted=true;");
  }else{res.statusCode=204;res.end();}
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const context=await browser.newContext();
 try{
  const page=await context.newPage();
  const origin='http://127.0.0.1:'+server.address().port;
  await page.goto(origin+'/login',{waitUntil:'commit'});
  if(recovers){
   await page.waitForFunction(()=>window.__testBooted===true);
   assert.equal(await page.locator('#root').innerText(),'应用已加载');
   assert.equal(newLoads,1);
  }else{
   const message=page.locator('.browser-startup[data-stage="error"] #startup-message');
   await message.waitFor();
   assert.equal(await message.innerText(),'应用资源加载失败，请刷新页面重试。');
   await page.waitForTimeout(1000);
   assert.equal(newLoads,0);
  }
  assert.equal(navigations,2,'Exactly one automatic reload');
  assert.equal(oldLoads,recovers?1:2);
  assert(await page.evaluate(()=>Number(sessionStorage.getItem('smartcourse:startup-retry'))>0));
 }finally{
  await context.close();
  await new Promise(resolve=>server.close(resolve));
 }
}

async function main(){
 const browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
 try{
  await runCase(browser,true);
  await runCase(browser,false);
  console.log('PASS stale entry recovers once and repeated failure stops retrying');
 }finally{await browser.close();}
}
main().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
