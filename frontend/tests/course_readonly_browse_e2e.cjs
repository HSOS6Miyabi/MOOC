'use strict';
const assert=require('node:assert/strict');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.EDITOR_BASE||'http://127.0.0.1:5299';
assert.equal(new URL(origin).hostname,'127.0.0.1');
const tab=(s,n)=>s.getByRole('button',{name:n,exact:true});
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-proxy-server']});
 let failures=0;
 try{for(const width of [390,1440])for(const role of ['reader','author']){
  const ctx=await browser.newContext({viewport:{width,height:900},isMobile:width<500,hasTouch:width<500,serviceWorkers:'block'}),p=await ctx.newPage();
  const unexpected=[],errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(8500);
  await p.routeWebSocket('**/*',ws=>ws.close());
  await p.route('**/*',r=>{const req=r.request(),u=new URL(req.url());if(u.origin!==origin||u.pathname.startsWith('/api/')||req.method()!=='GET'){unexpected.push('non-fixture request');return r.abort();}return r.continue()});
  try{
   await p.goto(origin+'/tests/course_rename_parity_mock.html?readonly');
   const s=p.locator('#'+role),other=p.locator('#'+(role==='author'?'reader':'author'));
   await tab(s,'folder/Main.java').waitFor();await tab(other,'folder/Main.java').waitFor();
   const initial=await p.getByTestId('author-draft').textContent();
   const original=tab(s,'folder/Main.java'),alternate=tab(s,'Helper.kt');
   assert.equal(await original.getAttribute('aria-pressed'),'true');
   assert.equal(await alternate.isEnabled(),true,'authorized readonly file tab must be browsable');
   await alternate.click();assert.equal(await alternate.getAttribute('aria-pressed'),'true');
   const editor=s.locator('[data-code-editor-engine]').first(),content=editor.locator('.cm-content,.monaco-editor .view-lines').first();
   await content.waitFor();
   await p.waitForFunction(e=>e.textContent.includes('synthetic')&&e.textContent.includes('Kotlin')&&e.textContent.includes('source'),await content.elementHandle());
   const old=await content.textContent();
   await content.click();await p.keyboard.type('UNAUTHORIZED EDIT');assert.equal(await content.textContent(),old);
   assert.equal(await alternate.getAttribute('aria-keyshortcuts'),null);
   await alternate.focus();await alternate.press('F2');
   await alternate.click({button:'right'});assert.equal(await s.getByLabel('文件名',{exact:true}).count(),0);
   assert.equal(await s.getByRole('button',{name:/^移除\s*Helper\.kt$/}).count(),0);
   assert.equal(await s.getByRole('button',{name:'撤销移除',exact:true}).count(),0);
   const add=s.getByRole('button',{name:/^新建(?:文件)?$/});if(await add.count())assert.equal(await add.isDisabled(),true);
   assert.equal(await s.getByRole('button',{name:'代码历史',exact:true}).count(),0);
   if(role==='author')assert.equal(await s.getByLabel('入口文件（可选）').isDisabled(),true);
   await original.click();assert.equal(await original.getAttribute('aria-pressed'),'true');
   await p.waitForFunction(e=>e.textContent.includes('synthetic')&&e.textContent.includes('course')&&e.textContent.includes('source'),await content.elementHandle());
   assert.equal(await tab(other,'folder/Main.java').getAttribute('aria-pressed'),'true');
   assert.equal(await p.getByTestId('author-draft').textContent(),initial);assert.equal(await p.getByTestId('readonly-writes').textContent(),'0');assert.equal(await p.evaluate(()=>localStorage.length),0);
   assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
   console.log(width,role,'readonly file selection / visible source / mutation lock PASS');
  }catch(e){failures++;console.error(width,role,e.message);}
  finally{await ctx.close();}
 }}finally{await browser.close();}
 process.exitCode=failures?1:0;
})().catch(e=>{console.error(e.message);process.exitCode=1});
