const assert=require('node:assert/strict');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.EDITOR_BASE||'http://127.0.0.1:5299';
assert.equal(new URL(origin).hostname,'127.0.0.1');
async function focused(locator){
 await locator.evaluate(el=>new Promise((resolve,reject)=>{
  let remaining=80;function tick(){if(el===document.activeElement)resolve();else if(--remaining>0)requestAnimationFrame(tick);else reject(new Error('fullscreen exit did not return focus to the toggle'))}tick();
 }));
}
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-proxy-server']});
 let fail=0;
 try{
 for(const width of [390,1440])for(const role of ['author','reader']){
  const context=await browser.newContext({viewport:{width,height:900},isMobile:width<768,hasTouch:width<768,serviceWorkers:'block'});
  const page=await context.newPage(),api=[];
  try{
   await page.route('**/*',r=>{const req=r.request(),u=new URL(req.url());if(u.pathname.startsWith('/api/'))api.push(req.method()+u.pathname);return u.origin===origin&&!u.pathname.startsWith('/api/')&&req.method()==='GET'?r.continue():r.abort()});
   await page.routeWebSocket('**/*',ws=>ws.close());
   await page.goto(origin+'/tests/course_rename_parity_mock.html',{waitUntil:'domcontentloaded'});
   const section=page.locator('#'+role),other=page.locator('#'+(role==='author'?'reader':'author'));
   await section.getByRole('button',{name:'folder/Main.java',exact:true}).waitFor();
   await other.getByRole('button',{name:'folder/Main.java',exact:true}).waitFor();
   const initial=await page.getByTestId('author-draft').textContent();
   const toggle=section.getByRole('button',{name:'全屏编辑',exact:true});
   await toggle.scrollIntoViewIfNeeded();await toggle.click();
   const full=section.locator('.java-editor-focus-mode');await full.waitFor();
   assert.equal(await full.getAttribute('aria-modal'),'true');
   assert(await other.evaluate(el=>el.inert||!!el.closest('[inert]')));
   const tab=section.getByRole('button',{name:'folder/Main.java',exact:true});
   await tab.focus();await tab.press('F2');
   const prompt=section.getByLabel('文件名',{exact:true});await prompt.waitFor();
   await prompt.press('Escape');await prompt.waitFor({state:'hidden'});assert.equal(await full.count(),1);
   await focused(tab);
   const editor=full.locator('.desktop-code-editor textarea.inputarea,.desktop-code-editor .native-edit-context,.cm-editor .cm-content').first();
   await editor.waitFor({state:'attached'});await editor.focus();
   await page.keyboard.press('Escape');await full.waitFor({state:'hidden'});
   await focused(toggle);
   assert.equal(await other.evaluate(el=>el.inert||!!el.closest('[inert]')),false);
   assert.equal(await page.getByTestId('author-draft').textContent(),initial);
   assert.equal(await page.evaluate(()=>localStorage.length),0);
   assert.deepEqual(api,[]);
   console.log(width,role,'Escape closes rename first, exits full screen, restores focus and inert state PASS');
  }catch(e){fail++;console.error(width,role,e.message);}
  finally{await context.close();}
 }
 }finally{await browser.close();}
 process.exitCode=fail?1:0;
})().catch(e=>{console.error(e.message);process.exitCode=1});
