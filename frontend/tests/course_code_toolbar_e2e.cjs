const assert = require('node:assert/strict');
const {chromium} = require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE || 'playwright');
const origin = process.env.EDITOR_BASE || 'http://127.0.0.1:5217';
async function focusIs(locator) {
 await locator.evaluate(el => new Promise((resolve,reject) => {
  let frames=60;
  function tick(){if(el===document.activeElement)resolve();else if(--frames>0)requestAnimationFrame(tick);
   else reject(new Error('未聚焦 '+(el.getAttribute('aria-label')||el.textContent)));}
  tick();
 }));
}
async function checkTeacherRun(browser,width,readonly,compileError=false){
 const mobile=width<768,page=await browser.newPage({viewport:{width,height:760},isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
 const runRequests=[],jobEvents=[],unexpected=[];
 const stdout='synthetic course run output '+width,stdin='synthetic stdin '+width;
 try{
  await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.origin!==origin)return route.abort();
   if(!url.pathname.startsWith('/api/'))return req.method()==='GET'?route.continue():route.abort();
   if(req.method()==='POST'&&url.pathname==='/api/v1/collections/synthetic/run'){
    runRequests.push(req.postDataJSON());
    return route.fulfill({json:{job_id:'course-toolbar-job-'+width+'-'+runRequests.length}});
   }
   const eventMatch=/^\/api\/v1\/jobs\/course-toolbar-job-(\d+)-(\d+)\/events$/.exec(url.pathname);
   if(req.method()==='GET'&&eventMatch){
    jobEvents.push({method:req.method(),path:url.pathname});
    const result=compileError?{status:'compile_error',diagnostics:[{
     file:'Main.java',line:1,column:1,message:'缺少分号',
    }]}:{status:'completed',stdout};
    return route.fulfill({status:200,contentType:'text/event-stream',headers:{'cache-control':'no-cache'},
     body:'event: job\ndata: '+JSON.stringify({status:'completed',result})+'\n\n'});
   }
   unexpected.push(req.method()+' '+url.pathname);
   return route.fulfill({status:404,json:{error:'unexpected course toolbar request'}});
  });
  await page.routeWebSocket('**/*',socket=>socket.close());
  await page.goto(origin+'/tests/course_code_toolbar_mock.html'+(readonly?'?readonly':''),{waitUntil:'domcontentloaded'});
  const bar=page.locator('.course-code-toolbar'),run=bar.getByRole('button',{name:'运行代码',exact:true});
  if(readonly){
   assert.equal(await run.count(),0,'read-only course code blocks do not offer teacher trial runs');
   assert.deepEqual(runRequests,[]);assert.deepEqual(jobEvents,[]);assert.deepEqual(unexpected,[]);
   console.log('PASS course toolbar teacher run hidden in read-only mode',width);
   return;
  }
  assert.equal(await run.count(),1,'editable course block exposes one teacher run action');
  const fullscreen=page.getByRole('dialog',{name:'代码编辑器全屏模式'});
  if(!compileError){
   await bar.getByRole('button',{name:'全屏编辑',exact:true}).click();
   await fullscreen.waitFor();
  }
  await run.click();
  const runDialog=page.getByRole('dialog',{name:'运行代码',exact:true});
  await runDialog.waitFor();
  assert(await runDialog.evaluate(el=>el instanceof HTMLDialogElement&&el.matches(':modal')));
  assert.equal(await runDialog.getByLabel('入口类名',{exact:true}).inputValue(),'Main');
  await runDialog.getByLabel('运行输入',{exact:true}).fill(stdin);
  await runDialog.getByRole('button',{name:'开始运行',exact:true}).click();
  if(compileError)await runDialog.getByRole('list',{name:'判题诊断',exact:true}).getByText(/缺少分号/).waitFor();
  else {
   await runDialog.getByText(stdout,{exact:true}).waitFor();
   assert(await fullscreen.isVisible(),'run result remains in the full-screen editor');
  }
  await runDialog.getByRole('button',{name:'关闭',exact:true}).click();
  await runDialog.waitFor({state:'hidden'});
  if(compileError){
   if(mobile)await bar.getByRole('button',{name:'更多代码工具',exact:true}).click();
   const diagnostics=bar.getByRole('button',{name:'错误（1）',exact:true});
   await diagnostics.waitFor();
   await diagnostics.click();
   const panel=page.getByRole('region',{name:'当前文件',exact:true});
   await panel.getByRole('list',{name:'当前文件问题',exact:true}).getByText('缺少分号',{exact:true}).waitFor();
   await panel.getByText('来源：运行诊断',{exact:true}).waitFor();
  }else{
   assert(await fullscreen.isVisible(),'closing the run dialog keeps fullscreen editing open');
   await bar.getByRole('button',{name:'退出全屏',exact:true}).click();
   await fullscreen.waitFor({state:'hidden'});
  }

  const expected={
   language:'java',entrypoint:'Main',
   files:[
    {name:'Main.java',content:'// 合成草稿，不执行'},
    {name:'QuiteLongSyntheticName.java',content:'// 第二份草稿，不执行'},
   ],
  };
  assert.equal(runRequests.length,1);
  assert.deepEqual(runRequests[0],{...expected,stdin});
  assert.deepEqual(jobEvents,[{method:'GET',path:'/api/v1/jobs/course-toolbar-job-'+width+'-1/events'}]);
  assert.deepEqual(unexpected,[]);
  console.log('PASS course toolbar teacher '+(compileError?'diagnostics':'run result')+' mobile/desktop',width);
 }finally{await page.close();}
}
(async()=>{
 const b=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH,
  args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-proxy-server']});
 let failed=0;
 try{
  for (const width of [320,390,1440]) for (const readonly of [false,true]) {
   const mobile=width<768;
   const page=await b.newPage({viewport:{width,height:540},isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
   const api=[];
   try{
    await page.route('**/*',r=>{
     const req=r.request(), u=new URL(req.url());
     if(u.pathname.startsWith('/api/')) api.push(req.method()+u.pathname);
     return u.origin===origin&&!u.pathname.startsWith('/api/')&&req.method()==='GET'?r.continue():r.abort();
    });
    await page.routeWebSocket('**/*',socket=>socket.close());
    await page.goto(origin+'/tests/course_code_toolbar_mock.html'+(readonly?'?readonly':''),{waitUntil:'domcontentloaded'});
    const bar=page.locator('.course-code-toolbar');await bar.waitFor();
    const draft=page.getByTestId('draft'), initial=await draft.textContent();
    const before=await bar.evaluate(el=>{
     const r=el.getBoundingClientRect();
     const buttons=[...el.querySelectorAll('button')].filter(b=>b.getClientRects().length).map(b=>Math.round(b.getBoundingClientRect().top-r.top));
     return {height:r.height,buttons,overflow:el.scrollWidth>el.clientWidth};
    });
    assert.equal(before.overflow,false);
    assert.ok(before.height<=56 && Math.max(...before.buttons)-Math.min(...before.buttons)<=6, '课程代码工具栏必须单行，实际 '+JSON.stringify(before));
    const more=bar.getByRole('button',{name:'更多代码工具',exact:true});
    const settings=bar.getByRole('button',{name:'编辑器设置',exact:true}), history=bar.getByRole('button',{name:'代码历史',exact:true});
    const reset=bar.getByRole('button',{name:'重置代码',exact:true});
    const file=bar.getByRole('button',{name:'Main.java',exact:true});
    assert.equal(await file.isEnabled(),true,'read-only mode still allows selecting a source file');
    assert.equal(await bar.getByRole('button',{name:'新建文件',exact:true}).isDisabled(),readonly);
    if (mobile) {
     await more.waitFor();
     const r=await more.boundingBox();
     assert(r.width>=44&&r.height>=44);
     assert.equal(await more.getAttribute('aria-expanded'),'false');
     assert.equal(await settings.isVisible(),false);
     await more.focus();await more.press('Enter');
     assert.equal(await more.getAttribute('aria-expanded'),'true');
     const group=bar.getByRole('group',{name:'代码工具',exact:true});
     assert.equal(await more.getAttribute('aria-controls'),await group.getAttribute('id'));
     const panel=await group.boundingBox();
     assert(panel.x>=0&&panel.x+panel.width<=width&&panel.y>=0&&panel.y+panel.height<=540,'popover panel '+JSON.stringify({panel,viewport:await page.evaluate(()=>[innerWidth,innerHeight,document.documentElement.scrollWidth])}));
     await page.keyboard.press('Tab');await focusIs(readonly?settings:reset);
    } else {
     assert.equal(await more.isVisible(),false);
    }
    const actions=readonly?[[settings,'编辑器设置']]:[[settings,'编辑器设置'],[history,'代码历史'],[reset,'重置代码']];
    assert.equal(await history.count(),readonly?0:1);
    assert.equal(await reset.count(),readonly?0:1);
    for(const [button,title] of actions) {
     const r=await button.boundingBox();assert(r&&r.width>=44&&r.height>=44);
     await button.focus();await button.press('Enter');
     const dialog=bar.getByRole('dialog',{name:title,exact:true});await dialog.waitFor();
     assert(await dialog.evaluate(el=>el instanceof HTMLDialogElement && el.matches(':modal')));
     await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await focusIs(button);
     if(mobile)assert.equal(await more.getAttribute('aria-expanded'),'true');
    }
    if(mobile){
     await page.keyboard.press('Escape');await focusIs(more);
     assert.equal(await more.getAttribute('aria-expanded'),'false');
     assert.equal(await settings.isVisible(),false);
     await more.tap();await settings.waitFor();
     const outside=page.getByRole('button',{name:'工具栏外部',exact:true});
     await outside.tap();assert.equal(await more.getAttribute('aria-expanded'),'false');
    }
    assert.equal(await draft.textContent(),initial);
    assert.deepEqual(api,[]);
    console.log(width,readonly?'readonly':'editable','single row',before.height,'original native dialogs + focus + no draft changes PASS');
   }catch(e){++failed;console.error(width,readonly?'readonly':'editable',e.message);}
   finally{await page.close();}
  }
  for(const width of [390,1440]){
   await checkTeacherRun(b,width,false);
   await checkTeacherRun(b,width,false,true);
   await checkTeacherRun(b,width,true);
  }
 }finally{await b.close();}
 if(failed)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1;});
