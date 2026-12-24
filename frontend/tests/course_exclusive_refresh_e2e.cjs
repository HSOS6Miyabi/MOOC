'use strict';
const assert=require('node:assert/strict');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.EDITOR_BASE||'http://127.0.0.1:5299';
assert.equal(new URL(origin).hostname,'127.0.0.1');
const classId='fixture-class',cls='/api/v1/classes/'+classId,endpoint=cls+'/collections';
const shared={id:'fixture-existing-shared',name:'合成既有共享集合',kind:'resource',published:true,owner_id:'fixture-owner',exclusive_class_id:null,description:'合成旧集合'};
const external={...shared,id:'fixture-other-exclusive',name:'合成其他班专属集合',exclusive_class_id:'fixture-other-class'};
const linkable={...shared,id:'fixture-linkable-shared',name:'合成可关联共享课程',kind:'course'};
const created={...shared,id:'fixture-new-exclusive',name:'合成新专属课程集',kind:'course',published:false,exclusive_class_id:classId,description:'合成新说明'};
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-proxy-server']});
 let failures=0;
 try{for(const width of [390,1440])for(const status of [503,403]){
  const ctx=await browser.newContext({viewport:{width,height:900},isMobile:width<500,hasTouch:width<500,serviceWorkers:'block'}),p=await ctx.newPage();
  const unexpected=[],errors=[],posts=[],reads=[];let made=false,failed=false,availableReads=0,allowRetry;const gate=new Promise(r=>{allowRetry=r;});
  p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(8500);
  await p.routeWebSocket('**/*',ws=>ws.close());
  await p.route('**/*',async r=>{
   const req=r.request(),u=new URL(req.url()),path=u.pathname,method=req.method(),j=json=>r.fulfill({json});
   if(u.origin!==origin){unexpected.push('off-origin');return r.abort();}
   if(!path.startsWith('/api/'))return method==='GET'?r.continue():r.abort();
   if(method==='GET'&&path===cls+'/features')return j({modules:[{id:'content',enabled:true}]});
   if(method==='GET'&&path===cls)return j({id:classId,name:'合成课堂',description:'',archived:false,owner_id:'fixture-owner',my_role:'teacher'});
   if(method==='GET'&&path==='/api/v1/collections'){
    availableReads++;
    return j({items:availableReads===1?[shared,external]:[shared,external,linkable]});
   }
   if(method==='POST'&&path===endpoint){
    posts.push(req.postDataJSON());
    if(made){unexpected.push('duplicate create');return r.abort();}
    made=true;return j({id:created.id});
   }
   if(method==='GET'&&path===endpoint){
    reads.push(method);
    if(!made)return j({items:[shared]});
    if(!failed){failed=true;return r.fulfill({status,json:{message:'合成目录刷新失败',error:'合成目录刷新失败'}});}
    if(status===403){unexpected.push('retry denied directory');return r.abort();}
    await gate;return j({items:[shared,created]});
   }
   unexpected.push(method+' '+path);return r.abort();
  });
  try{
   await p.goto(origin+'/tests/classroom_theme_mock.html');
   const old=p.locator('button.class-card').filter({hasText:shared.name}),fresh=p.locator('button.class-card').filter({hasText:created.name});
   await old.waitFor();
   const createSummary=p.locator('summary').filter({hasText:'创建课程专属集合'}),linkSummary=p.locator('summary').filter({hasText:'关联共享集合'});
   const createDetails=createSummary.locator('..'),linkDetails=linkSummary.locator('..');
   assert.equal(await createDetails.evaluate(details=>details.open),false,'exclusive creation starts collapsed');
   assert.equal(await linkDetails.evaluate(details=>details.open),false,'shared linking starts collapsed');
   await linkSummary.click();
   await p.getByRole('status').filter({hasText:'暂无可关联的共享集合。'}).waitFor();
   assert.equal(await p.getByLabel('共享集合',{exact:true}).count(),0,'linked and other-class exclusive collections are not offered');
   assert.equal(availableReads,1);
   const refreshShared=p.getByRole('button',{name:'刷新共享集合',exact:true});
   const availableRead=p.waitForResponse(response=>new URL(response.url()).pathname==='/api/v1/collections');
   await refreshShared.click();await availableRead;
   const options=p.getByLabel('共享集合',{exact:true}).locator('option');
   await p.waitForFunction(name=>Array.from(document.querySelectorAll('select[aria-label="共享集合"] option')).some(option=>option.textContent?.includes(name)),linkable.name);
   assert.equal(availableReads,2,'manual refresh rereads available shared collections');
   assert.equal(await options.filter({hasText:external.name}).count(),0,'other exclusive collections remain unavailable to link');
   assert.equal(await options.filter({hasText:linkable.name}).count(),1,'newly available shared collections become linkable');
   await createSummary.click();
   await p.getByLabel('专属集合名称').fill(created.name);
   await p.getByLabel('专属集合类型').selectOption('course');
   await p.getByLabel('专属集合介绍').fill(created.description);
   await p.getByRole('button',{name:'创建专属集合',exact:true}).click();
   await p.getByRole('status').filter({hasText:'已创建课程专属集合'}).waitFor();
   assert.deepEqual(posts,[{create_exclusive:true,name:created.name,kind:'course',description:created.description}]);
   assert.equal(failed,true);assert.equal(await old.isVisible(),true);assert.equal(await fresh.count(),0,'must not invent a collection before confirmed read');
   assert.equal(await p.getByLabel('专属集合名称').inputValue(),'');
   const retry=p.getByRole('button',{name:'重新读取课程与资料',exact:true});
   const before=reads.length;
   await p.waitForTimeout(200);assert.equal(reads.length,before,'no automatic retry or duplicate create');
   if(status===403){
    assert.equal(await retry.count(),0,'403 must not offer transient retry');
   }else{
    assert.equal(await retry.count(),1,'acknowledged create with refresh 503 must expose GET-only retry');
    await retry.focus();await p.keyboard.press('Enter');
    await p.waitForFunction(()=>!document.querySelector('button')||![...document.querySelectorAll('button')].some(b=>b.textContent.includes('重新读取课程与资料')&&!b.disabled));
    await p.keyboard.press('Enter');assert.equal(posts.length,1);assert.equal(reads.length,before+1);
    assert.equal(await old.isVisible(),true);assert.equal(await fresh.count(),0);
    allowRetry();await fresh.waitFor();
    assert.match(await fresh.innerText(),/课程专属/);
    assert.equal(await retry.count(),0);assert.equal(posts.length,1);assert.equal(reads.length,before+1);
   }
   assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
   console.log(width,status,'confirmed create / stale directory / no POST replay / correct retry policy PASS');
  }catch(e){failures++;console.error(width,status,e.message);}
  finally{allowRetry();await ctx.close();}
 }}finally{await browser.close();}
 process.exitCode=failures?1:0;
})().catch(e=>{console.error(e.message);process.exitCode=1});
