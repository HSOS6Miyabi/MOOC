'use strict';
const assert=require('node:assert/strict');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.EDITOR_BASE||'http://127.0.0.1:5299';
assert.equal(new URL(origin).hostname,'127.0.0.1');
const readerKey='smartcourse-reader-code:v1:'+JSON.stringify(['synthetic-rename-user','synthetic-rename-course',1,'synthetic-rename-block']);
const tab=(s,n)=>s.getByRole('button',{name:n,exact:true});
const remove=(s)=>s.getByRole('button',{name:/^移除\s*Helper\.kt$/});
const undo=s=>s.getByRole('button',{name:'撤销移除',exact:true});
const helper='Helper.kt';
async function removeHelper(p,s,accept){await tab(s,helper).click();let seen=0;p.once('dialog',async d=>{seen++;assert.equal(d.type(),'confirm');if(accept)await d.accept();else await d.dismiss()});await remove(s).click();assert.equal(seen,1);}
async function create(p,s,role,name){await tab(s,role==='author'?'新建文件':'新建').click();const input=s.getByRole('textbox',{name:role==='author'?'文件名':'新文件名',exact:true});await input.fill(name);await input.press('Enter');await tab(s,name).waitFor();}
async function rename(s,name,next){await tab(s,name).focus();await tab(s,name).press('F2');const input=s.getByLabel('文件名',{exact:true});await input.fill(next);await input.press('Enter');await tab(s,next).waitFor();}
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-proxy-server']});
 let failures=0;
 try{for(const width of [390,1440])for(const role of ['reader','author','readonly']){
  const ctx=await browser.newContext({viewport:{width,height:900},isMobile:width<500,hasTouch:width<500,serviceWorkers:'block'}),p=await ctx.newPage();
  const unexpected=[],errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(8500);
  await p.routeWebSocket('**/*',ws=>ws.close());
  await p.route('**/*',r=>{const req=r.request(),u=new URL(req.url());if(u.origin!==origin||u.pathname.startsWith('/api/')||req.method()!=='GET'){unexpected.push('non-fixture request');return r.abort();}return r.continue()});
  try{
   await p.goto(origin+'/tests/course_rename_parity_mock.html'+(role==='readonly'?'?readonly':''));
   const author=p.locator('#author'),reader=p.locator('#reader'),s=role==='author'?author:reader;
   await tab(author,helper).waitFor();await tab(reader,helper).waitFor();
   const snapshot=async()=>JSON.parse(await p.getByTestId('author-draft').textContent())[0];
   const local=async()=>p.evaluate(k=>JSON.parse(localStorage.getItem(k)),readerKey);
   const initial=await snapshot(),original=initial.files[1];
   if(role==='readonly'){
    for(const section of [author,reader]){assert.equal(await remove(section).count(),0);assert.equal(await undo(section).count(),0);}
    assert.deepEqual(await snapshot(),initial);assert.equal(await local(),null);assert.equal(await p.getByTestId('readonly-writes').textContent(),'0');
   }else{
    await removeHelper(p,s,false);assert.equal(await tab(s,helper).count(),1);assert.equal(await undo(s).count(),0);assert.deepEqual(await snapshot(),initial);assert.equal(await local(),null);
    await removeHelper(p,s,true);await tab(s,helper).waitFor({state:'hidden'});
    if(role==='author'){assert.equal((await snapshot()).entrypoint,undefined);assert.equal(await local(),null);}
    else {assert.deepEqual(await snapshot(),initial);assert.deepEqual((await local()).files,[initial.files[0]]);}
    assert.equal(await undo(s).count(),1,'missing immediate undo for removed file');
    await undo(s).click();await tab(s,helper).waitFor();assert.equal(await undo(s).count(),0);
    assert.deepEqual(await snapshot(),initial);assert.equal(await local(),null);
    await removeHelper(p,s,true);
    await create(p,s,role,'helper.kt');
    assert.equal(await undo(s).isDisabled(),true,'case collision must refuse overwrite');
    await rename(s,'helper.kt','Other.kt');
    if(role==='author')await author.getByLabel('入口文件（可选）').selectOption('Other.kt');
    assert.equal(await undo(s).isDisabled(),false);
    await undo(s).click();await tab(s,helper).waitFor();assert.equal(await undo(s).count(),0);
    if(role==='author'){const now=await snapshot();assert.equal(now.entrypoint,'Other.kt');assert.deepEqual(now.files.find(x=>x.name===helper),original);assert.equal(await local(),null);}
    else {assert.deepEqual(await snapshot(),initial);const d=await local();assert.deepEqual(d.files.find(x=>x.name===helper),original);assert.equal('entrypoint' in d,false);}
    await removeHelper(p,s,true);assert.equal(await undo(s).count(),1);
    const reset=tab(s,role==='author'?'重置代码':'恢复原始代码');
    if(role==='author'&&!await reset.isVisible())await tab(s,'更多代码工具').click();
    await reset.click();const dialog=s.getByRole('dialog',{name:role==='author'?'重置代码':'恢复原始代码',exact:true});
    await dialog.getByRole('button',{name:role==='author'?'确认重置':'恢复原样',exact:true}).click();await dialog.waitFor({state:'hidden'});
    assert.equal(await undo(s).count(),0,'history replacement must clear stale immediate undo');
    assert.deepEqual(await snapshot(),initial);assert.equal(await local(),null);
   }
   assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
   console.log(width,role,'remove/cancel/undo/collision/reset and draft isolation PASS');
  }catch(e){failures++;console.error(width,role,e.message);}
  finally{await ctx.close();}
 }}finally{await browser.close();}
 process.exitCode=failures?1:0;
})().catch(e=>{console.error(e.message);process.exitCode=1});
