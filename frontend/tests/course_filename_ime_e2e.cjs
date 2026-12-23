'use strict';
const assert=require('node:assert/strict');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.EDITOR_BASE||'http://127.0.0.1:5299';
assert.equal(new URL(origin).hostname,'127.0.0.1');
const readerKey='smartcourse-reader-code:v1:'+JSON.stringify(['synthetic-rename-user','synthetic-rename-course',1,'synthetic-rename-block']);
const tab=(s,n)=>s.getByRole('button',{name:n,exact:true});
async function ime(input,key){
 const result=await input.evaluate((el,key)=>{
  // Chrome exposes legacy 229 during some IME completion key events even after
  // isComposing becomes false. Do not synthesize a normal Enter/Escape here.
  const e=new KeyboardEvent('keydown',{key,keyCode:229,isComposing:false,bubbles:true,cancelable:true});
  el.dispatchEvent(e);return {code:e.keyCode,composing:e.isComposing};
 },key);
 assert.deepEqual(result,{code:229,composing:false});
}
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-proxy-server']});
 let failures=0;
 try{for(const width of [390,1440])for(const role of ['reader','author']){
  const ctx=await browser.newContext({viewport:{width,height:900},isMobile:width<500,hasTouch:width<500,serviceWorkers:'block'}),p=await ctx.newPage();
  const unexpected=[],errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(8500);
  await p.routeWebSocket('**/*',ws=>ws.close());
  await p.route('**/*',r=>{const req=r.request(),u=new URL(req.url());if(u.origin!==origin||u.pathname.startsWith('/api/')||req.method()!=='GET'){unexpected.push('non-fixture request');return r.abort();}return r.continue()});
  try{
   await p.goto(origin+'/tests/course_rename_parity_mock.html');
   const author=p.locator('#author'),reader=p.locator('#reader'),s=role==='author'?author:reader;
   await tab(author,'Helper.kt').waitFor();await tab(reader,'Helper.kt').waitFor();
   const snap=()=>p.getByTestId('author-draft').textContent(),local=()=>p.evaluate(k=>localStorage.getItem(k),readerKey);
   const initial=await snap(),original=tab(s,'Helper.kt'),rename=s.getByLabel('文件名',{exact:true});
   await original.focus();await original.press('F2');await rename.waitFor();
   await rename.fill('HelperIme.kt');await ime(rename,'Enter');
   assert.equal(await rename.count(),1,'IME-owned Enter must not submit filename');
   assert.equal(await tab(s,'HelperIme.kt').count(),0);
   assert.equal(await snap(),initial);assert.equal(await local(),null);
   await ime(rename,'Escape');assert.equal(await rename.count(),1,'IME-owned Escape must not dismiss filename');
   await rename.press('Enter');await tab(s,'HelperIme.kt').waitFor();
   assert.equal(await rename.count(),0);
   if(role==='author'){assert.equal(JSON.parse(await snap())[0].entrypoint,'HelperIme.kt');assert.equal(await local(),null);}
   else{assert.equal(await snap(),initial);assert.equal(JSON.parse(await local()).files[1].name,'HelperIme.kt');}
   const changed=await snap(),changedLocal=await local();
   const add=tab(s,role==='author'?'新建文件':'新建');await add.click();
   const create=s.getByLabel(role==='author'?'文件名':'新文件名',{exact:true});await create.waitFor();
   await create.fill('PendingIme.kt');await ime(create,'Enter');assert.equal(await create.count(),1);
   assert.equal(await tab(s,'PendingIme.kt').count(),0);
   await ime(create,'Escape');assert.equal(await create.count(),1);
   await create.press('Escape');await create.waitFor({state:'hidden'});
   await p.waitForFunction(e=>document.activeElement===e,await add.elementHandle());
   assert.equal(await snap(),changed);assert.equal(await local(),changedLocal);
   assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
   console.log(width,role,'IME-owned rename/create Enter and Escape, real commit/cancel PASS');
  }catch(e){failures++;console.error(width,role,e.message);}
  finally{await ctx.close();}
 }}finally{await browser.close();}
 process.exitCode=failures?1:0;
})().catch(e=>{console.error(e.message);process.exitCode=1});
