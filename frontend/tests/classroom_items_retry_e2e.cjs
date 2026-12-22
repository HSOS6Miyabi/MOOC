'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const classId='class-a',course={id:'fixture-course-retry',name:'合成课程集',kind:'course',owner_id:'local-teacher',description:'',published:true,allow_download:false};
const resource={...course,id:'fixture-files-retry',name:'合成资料集',kind:'resource'};
const item={id:'lesson-for-retry',title:'成功后读取的合成章节',chapter:'第一章',type:'document',kind:'content',position:1,revision:1,content_revision:1,reading_seconds:60,completion_ratio:.9,description:'',asset_id:null,body_markdown:'合成测试，不执行任何代码'};
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const root=path.resolve(__dirname,'..'),deps=fs.realpathSync(path.join(root,'node_modules')),cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-classroom-items-retry-'));
 const port=await new Promise((resolve,reject)=>{const server=net.createServer();server.on('error',reject);server.listen(0,'127.0.0.1',()=>{const p=server.address().port;server.close(error=>error?reject(error):resolve(p));});});
 const vite=await createServer({configFile:false,root,cacheDir,plugins:[react()],optimizeDeps:{entries:['tests/classroom_items_retry_fixture.html']},server:{host:'127.0.0.1',port,strictPort:true,hmr:false,fs:{allow:[root,deps]}}});
 let browser;
 try{
  await vite.listen();const origin='http://127.0.0.1:'+vite.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM||process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server']});
  const missing=[];
  for(const [width,denied] of [[320,false],[390,false],[1440,false],[390,true]]){
   const touch=width<500,ctx=await browser.newContext({viewport:{width,height:820},hasTouch:touch,isMobile:touch,serviceWorkers:'block'});
   const page=await ctx.newPage(),reads=[],unexpected=[],errors=[];
   let finishRetry;
   const retryGate=new Promise(resolve=>{finishRetry=resolve;});
   page.on('pageerror',e=>errors.push(e.message));
   try{
    await page.route('**/*',async r=>{
     const req=r.request(),u=new URL(req.url()),p=u.pathname,j=json=>r.fulfill({json}),cls='/api/v1/classes/'+classId;
     if(u.origin!==origin||req.method()!=='GET'){unexpected.push([req.method(),p]);return r.abort();}
     if(!p.startsWith('/api/'))return r.continue();
     if(p===cls+'/features')return j({modules:[{id:'content',enabled:true}]});
     if(p===cls)return j({id:classId,name:'合成课堂',description:'',owner_id:'local-teacher',my_role:'student',archived:false});
     if(p===cls+'/collections')return j({items:[course,resource]});
     if(p==='/api/v1/collections/'+course.id+'/items'){
      reads.push(p+u.search);assert.equal(u.search,'?class_id='+classId,'existing class scope unchanged');
      if(reads.length===1)return r.fulfill({status:denied?403:503,json:{error:denied?'合成资源未授权':'合成章节暂不可用'}});
      if(reads.length===2){await retryGate;return j({items:[item]});}
     }
     unexpected.push(['GET',p]);return r.fulfill({status:404,json:{message:'outside fixture'}});
    });
    await page.goto(origin+'/tests/classroom_items_retry_fixture.html');
    const failed=page.getByText(denied?'合成资源未授权':'合成章节暂不可用',{exact:true}),back=page.getByRole('button',{name:/全部集合/});
    const list=page.getByRole('navigation',{name:'课程章节'});
    await back.waitFor();await failed.waitFor();await list.getByText('暂无课程章节',{exact:true}).waitFor();
    assert.equal(reads.length,1);
    const baselineHistory=await page.evaluate(()=>history.length);
    assert.equal(await page.locator('html').getAttribute('data-route-callbacks'),'0','automatic default entry does not emit a route');
    await page.waitForTimeout(450);
    assert.equal(reads.length,1,'do not retry without a user action');
    const retry=page.getByRole('button',{name:'重新读取课程章节',exact:true});
    if(denied){assert.equal(await retry.count(),0,'403 alone must not offer the new transient-error action');assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);console.log('PASS synthetic 403 retains the original failure without retry or another read');continue;}
    if(!await retry.isVisible()){
     missing.push(width);
     console.log('RED '+width+' exact auto-enter 503 shows the error and empty selected list; no retry action or second request');
     continue;
    }
    await retry.focus();await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.querySelector('.learning-layout [role=status]')?.textContent?.includes('正在读取'));
    assert.equal(await retry.isDisabled(),true,'retry must be disabled while the same request is pending');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    assert.equal(reads.length,2,'no extra pending retry is sent');
    finishRetry();
    await list.getByRole('button',{name:/成功后读取的合成章节/}).waitFor();
    assert.equal(await failed.count(),0);assert.equal(await retry.count(),0);
    assert.deepEqual(reads,[reads[0],reads[0]],'same class and collection path, no poll or alternate endpoint');
    assert.equal(await page.evaluate(()=>history.length),baselineHistory,'default and retry must not write new route history');
    assert.equal(await page.locator('html').getAttribute('data-route-callbacks'),'0','same-scope retry must not emit a route');
    await back.click();
    await page.getByRole('button',{name:/合成资料集.*查看资料集/}).waitFor();
    assert.equal(await list.count(),0);assert.equal(reads.length,2,'explicit return does not repeat default auto-entry');
    assert.equal(await page.locator('html').getAttribute('data-route-callbacks'),'1','ordinary explicit return still emits one route');
    assert.equal(await page.evaluate(()=>history.length),baselineHistory+1);
    assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
    console.log('PASS '+width+' single collection 503 causes one keyboard retry with unchanged scope; same collection recovers, resources still separate');
   }finally{finishRetry();await ctx.close();}
  }
  assert.deepEqual(missing,[],'auto-entered collection must provide a visible manual retry on a failed chapters read');
 }finally{await browser?.close();await vite.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
