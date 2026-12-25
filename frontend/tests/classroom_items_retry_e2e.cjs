'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const classId='class-a',course={id:'fixture-course-retry',name:'合成课程集',kind:'course',owner_id:'local-teacher',description:'',published:true,allow_download:false};
const resource={...course,id:'fixture-files-retry',name:'合成资料集',kind:'resource'};
const item={id:'lesson-for-retry',title:'成功后读取的合成章节',chapter:'第一章',type:'document',kind:'content',position:1,revision:1,content_revision:1,reading_seconds:60,completion_ratio:.9,description:'',asset_id:null,body_markdown:'合成测试，不执行任何代码'};

const classroomId='fixture-class',ownershipLabel='课程专属 · 随教学班回收',sharedLabel='共享集合';
const exclusive={id:'fixture-exclusive',name:'合成专属课程',kind:'course',description:'仅当前合成班',published:true,owner_id:'fixture-owner',exclusive_class_id:classroomId,allow_download:true};
const shared={...exclusive,id:'fixture-shared',name:'合成共享课程',exclusive_class_id:null};
const files={...shared,id:'fixture-shared-resource',name:'合成共享资料',kind:'resource'};
const newlyAvailable={...shared,id:'fixture-shared-refresh',name:'刷新后可关联课程'};
const resourceItem={...item,id:'fixture-directory-item',title:'合成目录资料',chapter:'实验讲义'};
const assetId='00000000-0000-4000-8000-000000000101';
const publishedItem={...item,id:'fixture-merged-lesson',title:'合成专属章节',blocks:[
 {id:'intro',kind:'markdown',markdown:'仅合成章节正文'},
 {id:'attachment',kind:'attachment',title:'课程普通附件',asset_id:assetId}
]};
async function collectionPresentation(browser,origin,width,theme){
 const mobile=width<500,ctx=await browser.newContext({viewport:{width,height:900},isMobile:mobile,hasTouch:mobile,colorScheme:theme,serviceWorkers:'block'});
 const page=await ctx.newPage(),reads=[],mutations=[],unexpected=[],errors=[];let availableReads=0;
 page.on('pageerror',e=>errors.push(e.message));
 try{
  await ctx.routeWebSocket('**/*',ws=>{
   const url=new URL(ws.url());
   if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname))unexpected.push('off-origin websocket');
   ws.close(); // Even Vite's local WebSocket cannot connect in this fixture.
  });
  await page.route('**/*',route=>{
   const req=route.request(),u=new URL(req.url()),p=u.pathname,j=json=>route.fulfill({json});
   if(u.origin!==origin){unexpected.push('off-origin');return route.abort();}
   if(!p.startsWith('/api/v1/'))return route.continue();
   if(req.method()!=='GET'){mutations.push(req.method());return route.abort();}
   if(p==='/api/v1/classes/'+classroomId+'/features')return j({modules:[{id:'content',enabled:true}]});
   if(p==='/api/v1/classes/'+classroomId)return j({id:classroomId,name:'合成课堂',description:'',archived:false,owner_id:'fixture-owner',my_role:'teacher'});
   if(p==='/api/v1/classes/'+classroomId+'/collections')return j({items:[exclusive,shared,files]});
   if(p==='/api/v1/collections'){availableReads++;return j({items:availableReads===1?[shared,files]:[shared,files,newlyAvailable]});}
   if(p==='/api/v1/assets/'+assetId+'/metadata')return j({id:assetId,name:'合成原始说明.txt',state:'ready',media_type:'text/plain',size:23,metadata:{}});
   const m=/^\/api\/v1\/collections\/(fixture-exclusive|fixture-shared|fixture-shared-resource)\/items$/.exec(p);
   if(m){
    assert.equal(u.searchParams.get('class_id'),classroomId,'collection scope unchanged');
    reads.push({id:m[1],item:u.searchParams.get('item_id')});
    return j({items:m[1]===exclusive.id?[publishedItem]:m[1]===files.id?[resourceItem]:[]});
   }
   unexpected.push(p);return route.fulfill({status:404,json:{error:'route not in synthetic scope'}});
  });
  await page.goto(origin+'/tests/classroom_theme_mock.html?theme='+theme);
  const dedicatedCard=page.locator('button.class-card').filter({hasText:exclusive.name});
  await dedicatedCard.getByText(ownershipLabel,{exact:true}).waitFor();
  const sharedCard=page.locator('button.class-card').filter({hasText:shared.name});
  await sharedCard.getByText(sharedLabel,{exact:true}).waitFor();
  assert.equal(reads.length,0,'teacher collection overview does not automatically enter');
  const create=page.locator('summary').filter({hasText:'创建课程专属集合'}),link=page.locator('summary').filter({hasText:'关联共享集合'});
  const createDetails=create.locator('..'),linkDetails=link.locator('..');
  assert.equal(await createDetails.evaluate(details=>details.open),false,'exclusive collection details start collapsed');
  assert.equal(await linkDetails.evaluate(details=>details.open),false,'shared collection details start collapsed');
  await create.focus();await page.keyboard.press('Enter');
  assert.equal(await createDetails.evaluate(details=>details.open),true,'exclusive collection details open with the keyboard');
  assert.equal(await linkDetails.evaluate(details=>details.open),false,'opening one detail leaves the other collapsed');
  await link.click();
  assert.equal(await linkDetails.evaluate(details=>details.open),true,'shared collection details open independently');
  const [cardAt,createAt,linkAt]=await Promise.all([dedicatedCard.boundingBox(),createDetails.boundingBox(),linkDetails.boundingBox()]);
  assert(cardAt&&createAt&&linkAt&&cardAt.y+cardAt.height<=createAt.y&&createAt.y<linkAt.y);
  await page.getByRole('status').filter({hasText:'暂无可关联的共享集合。'}).waitFor();
  assert.equal(await page.getByLabel('共享集合',{exact:true}).count(),0,'no selector is shown when every available collection is already linked');
  const refresh=page.getByRole('button',{name:'刷新共享集合',exact:true});
  const availableRead=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/v1/collections');
  await refresh.click();await availableRead;assert.equal(availableReads,2,'refresh reads the shared collection directory again');
  const sharedSelector=page.getByLabel('共享集合',{exact:true});
  await sharedSelector.waitFor();
  assert.equal(await sharedSelector.locator('option').filter({hasText:newlyAvailable.name}).count(),1,'a newly available shared collection becomes selectable after refresh');
  assert.equal(await refresh.isEnabled(),true,'refresh is available again after the request completes');
  assert(await page.getByRole('button',{name:'创建专属集合',exact:true}).isDisabled(),'empty synthetic author form is not submitted');
  const integrate=page.getByRole('button',{name:'整合显示课程集',exact:true});
  const preferenceKey='smartcourse:merged:fixture-owner:'+classroomId;
  assert.equal(await integrate.getAttribute('aria-pressed'),'false','default preference keeps the collection cards');
  assert.equal(await page.evaluate(key=>localStorage.getItem(key),preferenceKey),null,'a new user and class start in card view');
  await integrate.focus();await page.keyboard.press('Enter');
  assert.equal(await integrate.getAttribute('aria-pressed'),'true');
  assert.equal(await page.evaluate(key=>localStorage.getItem(key),preferenceKey),'true','merged view is stored for this user and class');
  const e=page.getByRole('region',{name:exclusive.name,exact:true}),s=page.getByRole('region',{name:shared.name,exact:true}),r=page.getByRole('region',{name:files.name,exact:true});
  const chapter=e.getByRole('button',{name:/合成专属章节/});
  await chapter.waitFor();await s.getByText('暂无课程章节',{exact:true}).waitFor();
  await r.getByRole('navigation',{name:'资料目录',exact:true}).getByRole('button',{name:'打开目录 实验讲义',exact:true}).waitFor();
  const resourceEntry=page.getByRole('button',{name:'查看资料集 '+files.name,exact:true});
  await resourceEntry.waitFor();
  assert.deepEqual(reads.map(r=>r.id).sort(),[exclusive.id,shared.id,files.id].sort());
  assert.equal(await e.getByText(ownershipLabel,{exact:true}).isVisible(),true,'integrated dedicated group must retain ownership meaning');
  assert.equal(await s.getByText(sharedLabel,{exact:true}).isVisible(),true,'integrated shared group must retain ownership meaning');
  assert.equal(await r.getByText(sharedLabel,{exact:true}).isVisible(),true,'integrated resource directory retains ownership meaning');
  const folder=r.getByRole('button',{name:'打开目录 实验讲义',exact:true});
  await folder.click();await r.getByRole('button',{name:'合成目录资料',exact:true}).waitFor();
  await r.getByRole('button',{name:'根目录',exact:true}).click();
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'collection ownership text must fit viewport');
  const artifacts=process.env.SMARTCOURSE_COLLECTION_ARTIFACT_DIR;
  if(artifacts){fs.mkdirSync(artifacts,{recursive:true});await page.getByRole('region',{name:'课程与资料集合'}).screenshot({path:path.join(artifacts,'integrated-'+width+'-'+theme+'.png')});}
  await page.reload();
  await chapter.waitFor();await s.getByText('暂无课程章节',{exact:true}).waitFor();
  await r.getByRole('navigation',{name:'资料目录',exact:true}).getByRole('button',{name:'打开目录 实验讲义',exact:true}).waitFor();
  assert.equal(await integrate.getAttribute('aria-pressed'),'true','the user and class preference survives reload');
  await resourceEntry.click();
  await page.getByRole('button',{name:'← 全部集合',exact:true}).waitFor();
  const selectedResources=page.getByRole('navigation',{name:'资料目录',exact:true});
  const selectedFolder=selectedResources.getByRole('button',{name:'打开目录 实验讲义',exact:true});
  const returnButton=page.getByRole('button',{name:'← 全部集合',exact:true});
  // A pending resource-directory focus callback must not steal the user's next keyboard focus.
  await selectedFolder.evaluate(folder=>{folder.focus();folder.click();const back=[...document.querySelectorAll('button')].find(button=>button.textContent?.trim()==='← 全部集合');if(!back)throw new Error('missing collection return');back.focus();});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert(await returnButton.evaluate(button=>document.activeElement===button),'directory focus must not override the next focused control');
  await selectedResources.getByRole('button',{name:'合成目录资料',exact:true}).waitFor();
  await page.getByRole('button',{name:'← 全部集合',exact:true}).press('Enter');
  await chapter.waitFor();await s.getByText('暂无课程章节',{exact:true}).waitFor();
  await r.getByRole('navigation',{name:'资料目录',exact:true}).getByRole('button',{name:'打开目录 实验讲义',exact:true}).waitFor();
  assert.equal(await integrate.getAttribute('aria-pressed'),'true','returning from a resource directory retains integrated presentation');
  await chapter.focus();await page.keyboard.press('Enter');
  const attachment=page.locator('[data-course-block="attachment"]');
  const download=attachment.getByRole('link',{name:'下载附件：合成原始说明.txt（第 2 个内容块）',exact:true});
  await download.waitFor();assert.equal(await download.getAttribute('href'),'/api/v1/assets/'+assetId+'?proxy=1');
  assert.equal(await attachment.locator('iframe,video,audio,embed,img').count(),0,'ordinary attachment stays download-only');
  assert(reads.some(r=>r.id===exclusive.id&&r.item===publishedItem.id),'ordinary reader kept class and item scope');
  await page.getByRole('button',{name:/全部集合/}).press('Enter');
  await chapter.waitFor();await s.getByText('暂无课程章节',{exact:true}).waitFor();
  await e.getByText(ownershipLabel,{exact:true}).waitFor();
  assert.equal(await integrate.getAttribute('aria-pressed'),'true','explicit return retains integrated presentation');
  assert(await e.getByRole('button',{name:'进入课程集 '+exclusive.name}).evaluate(el=>document.activeElement===el),'keyboard return restores the same collection entry');
  assert.deepEqual([...new Set(reads.map(r=>r.id))].sort(),[exclusive.id,shared.id,files.id].sort(),'merged navigation only reads the visible course and resource collections');
  assert.deepEqual(mutations,[]);assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
  console.log('PASS teacher',width,theme,'ownership in list and integrated view, separate creation and sharing, read-only ordinary attachment, restored collection focus');
 }finally{await ctx.close();}
}

async function integratedTargetRetry(browser,origin){
 const ctx=await browser.newContext({viewport:{width:390,height:820},hasTouch:true,isMobile:true,serviceWorkers:'block'});
 const page=await ctx.newPage(),reads=[],unexpected=[],errors=[];
 const other={...course,id:'fixture-integrated-other',name:'第二合成课程集'};
 const first={...item,id:'fixture-integrated-first',title:'非目标合成章节'};
 const target={...item,id:'fixture-integrated-target',title:'保留目标合成章节'};
 let finishRetry;const retryGate=new Promise(resolve=>{finishRetry=resolve;});
 page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url()),p=u.pathname,cls='/api/v1/classes/'+classId,j=json=>route.fulfill({json});
   if(u.origin!==origin){unexpected.push('off-origin');return route.abort();}
   if(!p.startsWith('/api/v1/'))return route.continue();
   if(req.method()!=='GET'){unexpected.push(req.method()+p);return route.abort();}
   if(p===cls+'/features')return j({modules:[{id:'content',enabled:true}]});
   if(p===cls)return j({id:classId,name:'合成课堂',description:'',owner_id:'fixture-reader',my_role:'teacher',archived:false});
   if(p===cls+'/collections')return j({items:[course,other,resource]});
   if(p==='/api/v1/collections')return j({items:[course,other,resource]});
   if(p==='/api/v1/collections/'+other.id+'/items')return j({items:[]});
   if(p==='/api/v1/collections/'+resource.id+'/items')return j({items:[]});
   if(p==='/api/v1/collections/'+course.id+'/items'){
    const id=u.searchParams.get('item_id');assert.equal(u.searchParams.get('class_id'),classId);reads.push(id);
    if(!id&&reads.filter(x=>x===null).length===2)return route.fulfill({status:503,json:{error:'合成目标章节暂不可用'}});
    if(!id&&reads.filter(x=>x===null).length===3)await retryGate;
    return j({items:[first,target]});
   }
   unexpected.push(p);return route.fulfill({status:404,json:{error:'outside fixture'}});
  });
  await page.goto(origin+'/tests/classroom_items_retry_fixture.html?teacher');
  await page.getByRole('button',{name:'整合显示课程集',exact:true}).click();
  const region=page.getByRole('region',{name:course.name,exact:true});
  await region.getByRole('button',{name:/保留目标合成章节/}).click();
  await page.getByText('合成目标章节暂不可用',{exact:true}).waitFor();
  assert.deepEqual(reads,[null,null],'index read and explicit chapter open used the same collection');
  assert.equal(await page.locator('html').getAttribute('data-route-callbacks'),'0','failed target is not committed to history');
  const retry=page.getByRole('button',{name:'重新读取课程章节',exact:true});
  assert(await retry.isVisible(),'integrated chapter failure must retain its exact target and offer retry');
  await retry.focus();await page.keyboard.press('Enter');
  await page.waitForFunction(()=>document.querySelector('.learning-layout [role=status]')?.textContent?.includes('正在读取'));
  assert(await retry.isDisabled(),'one pending target retry');
  await page.keyboard.press('Enter');await page.waitForTimeout(150);assert.deepEqual(reads,[null,null,null]);
  finishRetry();
  await page.getByRole('heading',{name:target.title,exact:true}).waitFor();
  assert.equal(await page.getByRole('heading',{name:first.title,exact:true}).count(),0);
  assert.equal(new URL(page.url()).searchParams.get('item'),target.id);
  assert.equal(await page.locator('html').getAttribute('data-route-callbacks'),'1','target committed exactly once after retry succeeds');
  assert.equal(await retry.count(),0);
  assert.equal(await page.getByText('合成目标章节暂不可用',{exact:true}).count(),0);
  assert(reads.every(id=>id===null||id===target.id),'no wrong target reads');
  assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
  console.log('PASS integrated chapter 503 retry preserved the exact target and committed history once');
 }finally{finishRetry();await ctx.close();}
}

(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const root=path.resolve(__dirname,'..'),deps=fs.realpathSync(path.join(root,'node_modules')),cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-classroom-items-retry-'));
 const port=await new Promise((resolve,reject)=>{const server=net.createServer();server.on('error',reject);server.listen(0,'127.0.0.1',()=>{const p=server.address().port;server.close(error=>error?reject(error):resolve(p));});});
 const vite=await createServer({configFile:false,root,cacheDir,plugins:[react()],optimizeDeps:{entries:['tests/classroom_items_retry_fixture.html','tests/classroom_theme_mock.html']},server:{host:'127.0.0.1',port,strictPort:true,hmr:false,fs:{allow:[root,deps]}}});
 let browser;
 try{
  await vite.listen();const origin='http://127.0.0.1:'+vite.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM||process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server']});
  for(const width of [320,390,1440])for(const theme of ['light','dark'])await collectionPresentation(browser,origin,width,theme);
  const missing=[];
  for(const [width,denied,manual] of [[320,false,false],[390,false,false],[1440,false,false],[390,true,false],[390,false,true]]){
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
     if(p===cls+'/collections')return j({items:manual?[course,{...course,id:'fixture-other-course-retry',name:'第二合成课程集'},resource]:[course,resource]});
     if(p==='/api/v1/collections/'+course.id+'/items'){
      reads.push(p+u.search);assert.equal(u.search,'?class_id='+classId,'existing class scope unchanged');
      if(reads.length===1)return r.fulfill({status:denied?403:503,json:{error:denied?'合成资源未授权':'合成章节暂不可用'}});
      if(reads.length===2){await retryGate;return j({items:[item]});}
     }
     unexpected.push(['GET',p]);return r.fulfill({status:404,json:{message:'outside fixture'}});
    });
    await page.goto(origin+'/tests/classroom_items_retry_fixture.html');
    if(manual)await page.getByRole('button',{name:'合成课程集 共享集合 进入课程集',exact:true}).click();
    const failed=page.getByText(denied?'合成资源未授权':'合成章节暂不可用',{exact:true}),back=page.getByRole('button',{name:/全部集合/});
    const list=page.getByRole('navigation',{name:'课程章节'});
    await back.waitFor();await failed.waitFor();await list.getByText('暂无课程章节',{exact:true}).waitFor();
    assert.equal(reads.length,1);
    const baselineHistory=await page.evaluate(()=>history.length);
    const baselineCallbacks=manual?1:0;
    assert.equal(await page.locator('html').getAttribute('data-route-callbacks'),String(baselineCallbacks),'only explicit collection entry emits a route');
    await page.waitForTimeout(450);
    assert.equal(reads.length,1,'do not retry without a user action');
    const retry=page.getByRole('button',{name:'重新读取课程章节',exact:true});
    if(denied){assert.equal(await retry.count(),0,'403 alone must not offer the new transient-error action');assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);console.log('PASS synthetic 403 retains the original failure without retry or another read');continue;}
    if(!await retry.isVisible()){
     missing.push([width,manual?'manual':'auto']);
     console.log('RED '+width+' '+(manual?'manual':'auto-enter')+' 503 shows the error and empty selected list; no retry action or second request');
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
    assert.equal(await page.locator('html').getAttribute('data-route-callbacks'),String(baselineCallbacks),'same-scope retry must not emit a route');
    await back.click();
    await page.getByRole('button',{name:/合成资料集.*查看资料集/}).waitFor();
    assert.equal(await list.count(),0);assert.equal(reads.length,2,'explicit return does not repeat default auto-entry');
    assert.equal(await page.locator('html').getAttribute('data-route-callbacks'),String(baselineCallbacks+1),'ordinary explicit return still emits one route');
    assert.equal(await page.evaluate(()=>history.length),baselineHistory+1);
    assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
    console.log('PASS '+width+' single collection 503 causes one keyboard retry with unchanged scope; same collection recovers in card view');
   }finally{finishRetry();await ctx.close();}
  }
  await integratedTargetRetry(browser,origin);
  assert.deepEqual(missing,[],'auto-entered and manually opened collections must offer a retry on transient read failure');
 }finally{await browser?.close();await vite.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
