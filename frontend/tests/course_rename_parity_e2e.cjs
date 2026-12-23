const assert=require('node:assert/strict');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.EDITOR_BASE||'http://127.0.0.1:5299';
assert.equal(new URL(origin).hostname,'127.0.0.1');
const readerKey='smartcourse-reader-code:v1:'+JSON.stringify(['synthetic-rename-user','synthetic-rename-course',1,'synthetic-rename-block']);
const tab=(section,name)=>section.getByRole('button',{name,exact:true});
const nameInput=section=>section.getByLabel('文件名',{exact:true});
async function focused(locator){
 await locator.evaluate(el=>new Promise((resolve,reject)=>{
  let remaining=80;function tick(){if(el===document.activeElement)resolve();else if(--remaining>0)requestAnimationFrame(tick);else reject(new Error('rename focus not restored'))}tick();
 }));
}
async function openF2(section,name){
 const target=tab(section,name);await target.focus();await target.press('F2');await nameInput(section).waitFor();
 assert.equal(await target.getAttribute('aria-pressed'),'true');
}
async function openMenu(section,name){
 const target=tab(section,name);await target.click({button:'right'});await nameInput(section).waitFor();
 assert.equal(await target.getAttribute('aria-pressed'),'true');
}
async function commit(section,value){
 await nameInput(section).fill(value);await nameInput(section).press('Enter');await nameInput(section).waitFor({state:'hidden'});
 await focused(tab(section,value));
}
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-proxy-server']});
 let fail=0;
 try{
  for(const width of [390,1440])for(const readonly of [false,true]){
   const context=await browser.newContext({viewport:{width,height:900},isMobile:width<768,hasTouch:width<768,serviceWorkers:'block'});
   const page=await context.newPage(),api=[];
   try{
    await page.route('**/*',r=>{const req=r.request(),u=new URL(req.url());if(u.pathname.startsWith('/api/'))api.push(req.method()+u.pathname);return u.origin===origin&&!u.pathname.startsWith('/api/')&&req.method()==='GET'?r.continue():r.abort()});
    await page.routeWebSocket('**/*',ws=>ws.close());
    await page.goto(origin+'/tests/course_rename_parity_mock.html'+(readonly?'?readonly':''),{waitUntil:'domcontentloaded'});
    const author=page.locator('#author'),reader=page.locator('#reader');
    await tab(author,'Helper.kt').waitFor();await tab(reader,'Helper.kt').waitFor();
    const initial=await page.getByTestId('author-draft').textContent();
    if(readonly){
     // Readonly permits browsing already-loaded files, never opening mutation controls.
     assert(await tab(author,'Helper.kt').isEnabled());
     assert(await tab(author,'新建文件').isDisabled());
     assert.equal(await tab(author,'Helper.kt').getAttribute('aria-keyshortcuts'),null);
     assert.equal(await author.getByRole('button',{name:'移除 Helper.kt',exact:true}).count(),0);
     for(const section of [author,reader]){
      await tab(section,'Helper.kt').dispatchEvent('keydown',{key:'F2',keyCode:113,bubbles:true,cancelable:true});
      assert.equal(await nameInput(section).count(),0);
     }
     assert.equal(await page.getByTestId('author-draft').textContent(),initial);
     assert.equal(await page.getByTestId('readonly-writes').textContent(),'0');
    }else{
     for(const section of [author,reader]){
      // An IME-owned F2 cannot open the rename prompt or mutate the draft.
      await tab(section,'Helper.kt').focus();
      await tab(section,'Helper.kt').dispatchEvent('keydown',{key:'F2',keyCode:229,isComposing:true,bubbles:true,cancelable:true});
      assert.equal(await nameInput(section).count(),0);
      await openF2(section,'Helper.kt');await nameInput(section).press('Escape');
      await nameInput(section).waitFor({state:'hidden'});await focused(tab(section,'Helper.kt'));
      await tab(section,'folder/Main.java').click();await openMenu(section,'Helper.kt');
      await nameInput(section).fill('folder');await nameInput(section).press('Enter');
      await section.getByRole('alert').waitFor();
      assert.equal(await tab(section,'Helper.kt').count(),1);
      await nameInput(section).press('Escape');await nameInput(section).waitFor({state:'hidden'});
      await openF2(section,'Helper.kt');await commit(section,'HelperRenamed.kt');
      assert.equal(await tab(section,'Helper.kt').count(),0);
     }
     const block=JSON.parse(await page.getByTestId('author-draft').textContent())[0];
     assert.equal(block.entrypoint,'HelperRenamed.kt');
     assert.deepEqual(block.files.map(f=>f.name),['folder/Main.java','HelperRenamed.kt']);
     assert.equal(block.files[1].language,'kotlin');
     const draft=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),readerKey);
     assert.deepEqual(draft.files.map(f=>f.name),['folder/Main.java','HelperRenamed.kt']);
     assert.equal(draft.files[1].language,'kotlin');
     assert.equal('entrypoint' in draft,false);
    }
    assert.deepEqual(api,[]);
    console.log(width,readonly?'readonly':'editable','course F2/IME/context/cancel/ancestor/rename boundaries PASS');
   }catch(e){fail++;console.error(width,readonly?'readonly':'editable',e.message);}
   finally{await context.close();}
  }
 }finally{await browser.close();}
 process.exitCode=fail?1:0;
})().catch(e=>{console.error(e.message);process.exitCode=1});
