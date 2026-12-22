'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {judgeProgressFixture,checkJudgeProgressOverlay}=require('./judge_progress_overlay_scenarios.cjs');
const firstSample='sample-1\n'+'input line\n'.repeat(90);
const samples=Array.from({length:4},(_,i)=>({input:'sample-'+(i+1)+'\n'+'input line\n'.repeat(90),expected:'expected-'+(i+1)+'\n'+'output line\n'.repeat(90)}));
const timestamp='2026-12-19T06:00:00+00:00';

async function requireBefore(a,b){
 const node=await b.elementHandle();
 assert(node&&await a.evaluate((left,right)=>!!(left.compareDocumentPosition(right)&Node.DOCUMENT_POSITION_FOLLOWING),node),
 'required elements have the wrong DOM/tab order');
 await node.dispose();
}
async function keyboardToRun(page,main){
 const resize=page.getByRole('separator').first();
 await resize.focus();
 let found=false;
 for(let i=0;i<12;i++){
  await page.keyboard.press('Tab');
  const text=await page.evaluate(()=>document.activeElement?.textContent?.trim());
  assert(text!=='运行样例','Tab reached a sample before the primary run action');
  if(await main.evaluate(el=>document.activeElement===el)){found=true;break;}
 }
 assert(found,'main run button not reachable from editor with Tab');
}
async function checkNearResult(main,result,sample){
 await result.waitFor();
 await requireBefore(main,result);
 await requireBefore(result,sample);
 const button=await main.boundingBox(),output=await result.boundingBox(),samples=await sample.boundingBox();
 assert(button&&output&&samples&&output.y>=button.y+button.height-1&&output.y-button.y-button.height<135&&samples.y+1>=output.y+output.height,
 'output must follow the main button without the public examples in between');
}
async function student(browser,base,width,artifactDir){
 const mobile=width<500,page=await browser.newPage({viewport:{width,height:mobile?720:730},hasTouch:mobile,isMobile:mobile});
 const runs=[];const errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.route('**/api/v1/**',route=>{
   const request=route.request(),url=new URL(request.url()).pathname;
   if(request.method()==='POST'&&url.endsWith('/run')){
    runs.push(request.postDataJSON());return route.fulfill({json:{job_id:'student-'+runs.length}});
   }
   const m=url.match(/\/jobs\/student-(\d+)(\/events)?$/);
   if(m){
    const data={status:'completed',result:{status:'completed',stdout:'student-output-'+m[1]}};
    return m[2]?route.fulfill({contentType:'text/event-stream',body:'event: job\ndata: '+JSON.stringify(data)+'\n\n'}):route.fulfill({json:data});
   }
   return route.fulfill({json:{
    id:'mock-attempt',title:'Student run layout',mode:'lab',status:'working',can_manage:false,
    deadline:new Date(Date.now()+3600000).toISOString(),config:{single_session:false,require_fullscreen:false},
    questions:[{id:'q1',type:'java',points:10,prompt:'Run controls',judge_mode:'stdio',entrypoint:'Main',starter_files:[{name:'Main.java',content:'class Main {}'}],samples}],answers:{}
   }});
  });
  await page.goto(base+'/tests/code_editor_mock.html?attempt=1');
  const main=page.locator('.java-primary-run');
  const first=page.getByRole('button',{name:'运行样例',exact:true}).first();
  const publicSamples=page.locator('.java-answer .public-samples');
  const result=page.locator('.java-answer > .run-output');
  const editor=page.locator(mobile?'.cm-content':'textarea.inputarea');
  await editor.waitFor({state:'attached'});
  await main.waitFor();
  assert.equal(await page.getByRole('button',{name:'运行样例',exact:true}).count(),4);
  await requireBefore(main,first);
  await keyboardToRun(page,main);
  await page.getByPlaceholder('输入公开样例或自己的调试数据').fill('custom-input');
  await main.focus();
  await page.keyboard.press('Enter');
  await result.getByText('student-output-1').waitFor();
  await checkNearResult(main,result,publicSamples);
  assert.equal(runs[0].stdin,'custom-input');
  assert.equal(runs[0].question_id,'q1');
  assert.equal(await result.getByText('预期输出',{exact:true}).count(),0);
  await result.scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(artifactDir,'student-'+width+'-run-before-samples.png'),animations:'disabled'});
  await first.focus();
  await page.keyboard.press('Enter');
  await result.getByText('student-output-2').waitFor();
  assert.equal(runs[1].stdin,firstSample);
  assert.equal(runs[1].question_id,'q1');
  await result.getByText('预期输出',{exact:true}).waitFor();
  assert((await result.innerText()).includes('expected-1'));
  await checkNearResult(main,result,publicSamples);
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
}
async function teacher(browser,base,width,mode,artifactDir){
 const mobile=width<500,page=await browser.newPage({viewport:{width,height:mobile?720:730},hasTouch:mobile,isMobile:mobile});
 const posts=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
 const junit=mode==='junit';
 try{
  await page.addInitScript(()=>{sessionStorage.setItem('sc-trial-ticket:layout-assessment:q1',JSON.stringify({job:'historical',at:Date.now()}));});
  await page.route('**/api/v1/**',route=>{
   const request=route.request(),url=new URL(request.url()).pathname;
   if(request.method()==='POST'&&url.endsWith('/trial')){
    posts.push(request.postDataJSON());return route.fulfill({json:{job_id:'current-'+posts.length}});
   }
   const event=value=>route.fulfill({contentType:'text/event-stream',body:'event: job\ndata: '+JSON.stringify(value)+'\n\n'});
   if(url.endsWith('/jobs/historical/events'))return event({
    status:'completed',...(junit?{updated_at:timestamp}:{}),
    result:{status:'completed',stdout:'previous-trial-output',verdict:'accepted',score:21,max_score:25,details:{started:2,passed:2}}
   });
   if(url.endsWith('/jobs/current-1/events'))return event({
    status:'completed',result:{status:'completed',stdout:'new-trial-output',verdict:'accepted',score:24,max_score:25,details:{started:3,passed:3}}
   });
   if(url.endsWith('/jobs/current-2/events'))return event({status:'failed',error:'可见的试运行错误'});
   if(/\/jobs\/(historical|current-\d+)$/.test(url))assert.fail('teacher result must not poll its job');
   return route.fulfill({status:404,json:{}});
  });
  await page.goto(base+'/tests/java_run_layout_mock.html?mode='+mode);
  const result=page.locator('.java-answer > .run-output');
  const historyButton=page.getByRole('button',{name:'查看上次试运行结果',exact:true});
  const main=page.locator('.java-primary-run');
  const sample=page.locator('.java-answer .public-samples');
  const editor=page.locator(mobile?'.cm-editor':'.desktop-code-editor');
  const input=editor.locator(mobile?'.cm-content':'textarea.inputarea');
  await input.waitFor({state:'attached'});
  await requireBefore(main,page.getByRole('button',{name:'运行样例',exact:true}).first());
  await keyboardToRun(page,main);
  await historyButton.scrollIntoViewIfNeeded();
  const before=await page.evaluate(()=>window.scrollY);
  await historyButton.click();
  const history=result.locator('.run-result-history');
  await history.waitFor();
  assert((await history.textContent()).includes('上次运行'));
  assert.equal(await history.locator('time').count(),junit?1:0);
  if(junit)assert.equal(await history.locator('time').getAttribute('datetime'),timestamp);
  assert((await history.getAttribute('title')).includes('未与当前源码核对'));
  assert.equal(posts.length,0,'viewing a past job is a read, not another execution');
  const after=await page.evaluate(()=>window.scrollY);
  assert(Math.abs(before-after)<=2,'history result should not force a scroll jump');
  assert.equal(await page.getByText('已读取上次试运行结果，不代表当前源码。',{exact:true}).count(),0);
  assert.equal(await result.getByText('代码已修改',{exact:true}).count(),0);
  await checkNearResult(main,result,sample);
  await result.scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(artifactDir,'teacher-'+mode+'-history.png'),animations:'disabled'});
  await input.focus();
  await page.keyboard.press('Control+End');
  const edit='// history-probe';
  await page.keyboard.type(edit);
  await result.getByText('代码已修改',{exact:true}).waitFor();
  // Monaco groups undo by typing boundaries; remove precisely the characters we inserted.
  for(const _ of edit)await page.keyboard.press('Backspace');
  await result.getByText('代码已修改',{exact:true}).waitFor({state:'hidden'});
  await page.keyboard.type(edit);
  await result.getByText('代码已修改',{exact:true}).waitFor();
  await main.scrollIntoViewIfNeeded();
  await result.scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(artifactDir,'teacher-'+mode+'-history-edited.png'),animations:'disabled'});
  await main.focus();
  await page.keyboard.press('Enter');
  await result.getByText(junit?/24 \/ 25 分/:'new-trial-output').waitFor();
  assert.equal(posts[0].run_question,'q1');
  assert(posts[0].answers.q1.files[0].content.includes('// history-probe'),'new trial submitted the edited source');
  assert.equal(await result.locator('.run-result-history,.run-result-dirty').count(),0);
  assert.equal(await result.locator('time').count(),0);
  await checkNearResult(main,result,sample);
  await result.scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(artifactDir,'teacher-'+mode+'-current.png'),animations:'disabled'});
  await main.click();
  await page.getByText('可见的试运行错误',{exact:true}).waitFor();
  await requireBefore(main,page.getByText('可见的试运行错误',{exact:true}));
  await requireBefore(page.getByText('可见的试运行错误',{exact:true}),sample);
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
}
const junitVerdict='测试样例未通过',sampleFailed='有测试样例未通过。';
const legacyJUnitReason='有测试断言未通过。隐藏测试的断言内容不会显示。';
const privateCanary='SYNTHETIC_PRIVATE_TEST_DETAIL';
const wrongAnswer=message=>({code:'wrong_answer',message});
async function junitFailurePresentation(browser,base,width,artifactDir){
 const mobile=width<500,page=await browser.newPage({viewport:{width,height:780},hasTouch:mobile,isMobile:mobile});
 const historical={status:'completed',result:{status:'graded',verdict:'wrong_answer',score:0,max_score:3,
  details:{started:3,passed:0},diagnostics:[wrongAnswer(legacyJUnitReason)]}};
 const current={status:'completed',result:{...historical.result,stdout:privateCanary,stderr:privateCanary,
  diagnostics:[wrongAnswer(sampleFailed)]}};
 let runs=0;
 try{
  await page.addInitScript(()=>sessionStorage.setItem('sc-trial-ticket:layout-assessment:q1',JSON.stringify({job:'old-sample',at:Date.now()})));
  await page.route('**/api/v1/**',route=>{
   const req=route.request(),url=new URL(req.url()).pathname;
   if(req.method()==='POST'&&url.endsWith('/trial')){runs++;return route.fulfill({json:{job_id:'latest-sample'}});}
   const result=url.endsWith('/jobs/old-sample/events')?historical:url.endsWith('/jobs/latest-sample/events')?current:null;
   if(result)return route.fulfill({contentType:'text/event-stream',body:'event: job\ndata: '+JSON.stringify(result)+'\n\n'});
   return route.fulfill({status:404,json:{}});
  });
  await page.goto(base+'/tests/java_run_layout_mock.html?mode=junit');
  const result=page.locator('.java-answer > .run-output');
  await page.getByRole('button',{name:'查看上次试运行结果',exact:true}).click();
  await result.getByText(sampleFailed,{exact:true}).waitFor();
  assert.match(await result.locator('.run-result-heading').innerText(),/测试样例未通过 · 0 \/ 3 分/);
  assert(!/测试断言|隐藏测试/.test(await result.innerText()));
  assert.equal(runs,0,'opening stored results must not launch a job');
  await page.locator('.java-toolbar-run').click();
  const feedback=page.getByRole('region',{name:'运行结果提示'});
  await feedback.getByText(junitVerdict,{exact:true}).waitFor();
  await feedback.getByText(sampleFailed,{exact:true}).waitFor();
  await result.getByText(sampleFailed,{exact:true}).waitFor();
  assert(!/测试断言|隐藏测试/.test((await result.innerText())+(await feedback.innerText())));
  assert.equal(await page.getByText(privateCanary,{exact:true}).count(),0);
  assert.equal(runs,1);
  await page.screenshot({path:path.join(artifactDir,'junit-sample-failure-'+width+'.png'),animations:'disabled'});
  console.log('PASS live and stored JUnit verdicts',width);
 }finally{await page.close();}
}
const legacyStdioReason='有测试的输出不符合要求。隐藏测试的输入和期望输出不会显示。';
const stdioFailureCopy='有测试样例的输出不符合要求。';
async function stdioFailurePresentation(browser,base){
 const incorrect=[];
 for(const width of [1440,390,320]){
  const page=await browser.newPage({viewport:{width,height:780},hasTouch:width<500,isMobile:width<500,serviceWorkers:'block'});
  const posts=[],outside=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
  try{
   await page.addInitScript(()=>sessionStorage.setItem('sc-trial-ticket:layout-assessment:q1',JSON.stringify({job:'old-stdio',at:Date.now()})));
   await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==base){outside.push(url.origin);return route.abort();}
    if(!url.pathname.startsWith('/api/'))return route.continue();
    if(req.method()==='POST'&&url.pathname.endsWith('/trial')){posts.push(req.postDataJSON());return route.fulfill({json:{job_id:'current-stdio-'+posts.length}});}
    const id=url.pathname.match(/\/jobs\/(old-stdio|current-stdio-[12])\/events$/)?.[1];
    if(id){
     const reason=id==='current-stdio-2'?stdioFailureCopy:legacyStdioReason;
     const result={status:'completed',result:{status:'graded',verdict:'wrong_answer',score:0,max_score:3,
      stdout:'PUBLIC_STDIO_'+id,diagnostics:[wrongAnswer(reason),{code:'compile_error',message:'合成原诊断保持原样'}]}};
     return route.fulfill({contentType:'text/event-stream',body:'event: job\ndata: '+JSON.stringify(result)+'\n\n'});
    }
    return route.fulfill({status:404,json:{}});
   });
   await page.goto(base+'/tests/java_run_layout_mock.html?mode=stdio');
   const result=page.locator('.java-answer > .run-output'),list=result.getByRole('list',{name:'判题诊断'});
   const sample=page.locator('.java-answer .public-samples').locator('.run-output').first();
   async function check(id){
    await result.getByText('PUBLIC_STDIO_'+id,{exact:true}).waitFor();
    await list.getByText('合成原诊断保持原样',{exact:true}).waitFor();
    const copy=(await list.locator('li').first().innerText()).trim();
    if(copy!==stdioFailureCopy)incorrect.push({width,id,rendered:copy});
    await sample.getByText('输入',{exact:true}).waitFor();await sample.getByText('预期输出',{exact:true}).waitFor();
    assert.match(await sample.locator('pre').first().innerText(),/^sample-1/);
    assert.match(await sample.locator('pre').last().innerText(),/^expected-1/);
   }
   await page.getByRole('button',{name:'查看上次试运行结果',exact:true}).click();
   await check('old-stdio');
   await result.getByText('上次运行',{exact:false}).waitFor();assert.equal(posts.length,0);
   for(let i=1;i<=2;i++){
    await sample.getByRole('button',{name:'运行样例',exact:true}).click();
    await check('current-stdio-'+i);
    await result.getByText('预期输出',{exact:true}).waitFor();
    assert.match(await result.locator('pre').last().innerText(),/^expected-1/);
    assert.equal(posts[i-1].stdin,firstSample);
   }
   assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   console.log('PASS ordinary stdio history and two current responses reached, public I/O and unrelated diagnostic unchanged at',width);
  }finally{await page.close();}
 }
 assert.deepEqual(incorrect,[],'standard output verdict copy on historical, rolling and current payloads');
}
async function studentGradeFailureCopy(browser,base){
 const page=await browser.newPage({viewport:{width:390,height:780},hasTouch:true,isMobile:true});
 const diagnostic=(code,message)=>({code,message});
 const timeoutReason='程序达到时间或内存限制。请检查循环、递归及内存使用。';
 const grade={
  q1:{status:'graded',verdict:'wrong_answer',score:0,diagnostics:[wrongAnswer(legacyJUnitReason)],details:{privateExpected:privateCanary}},
  q2:{status:'graded',verdict:'compile_error',score:0,diagnostics:[diagnostic('compile_error','编译器原文（合成）'),diagnostic('compile_error',legacyJUnitReason)]},
  q3:{status:'graded',verdict:'time_or_memory_limit',score:0,diagnostics:[diagnostic('time_or_memory_limit',timeoutReason)]},
  q4:{status:'graded',verdict:'wrong_answer',score:0,diagnostics:[wrongAnswer(legacyStdioReason)]},
 };
 try{
  await page.route('**/api/v1/**',route=>route.fulfill({json:{id:'mock-attempt',title:'Synthetic grade result',mode:'lab',
   status:'submitted',can_manage:false,deadline:new Date(Date.now()+3600000).toISOString(),config:{single_session:false,require_fullscreen:false},
   questions:Object.keys(grade).map(id=>({id,type:'java',prompt:id,points:3,judge_mode:id==='q4'?'stdio':'junit'})),answers:{},grading:grade,score:0}}));
  await page.goto(base+'/tests/code_editor_mock.html?attempt=1');
  const item=id=>page.locator('[data-question-id="'+id+'"] .grade-feedback');
  await item('q1').getByText(junitVerdict,{exact:true}).waitFor();
  await item('q1').getByText(sampleFailed,{exact:true}).waitFor();
  await item('q4').getByRole('list',{name:'判题诊断'}).getByText(stdioFailureCopy,{exact:true}).waitFor();
  assert(!/隐藏测试/.test(await item('q4').innerText()));
  assert(!/测试断言|隐藏测试/.test(await item('q1').innerText()));
  for(const text of ['编译错误','编译器原文（合成）',legacyJUnitReason])await item('q2').getByText(text,{exact:true}).waitFor();
  for(const text of ['达到时间或内存限制',timeoutReason])await item('q3').getByText(text,{exact:true}).waitFor();
  assert.equal(await page.getByText(privateCanary,{exact:true}).count(),0);
  assert.equal(await page.getByText('查看判题详情',{exact:true}).count(),0);
  console.log('PASS student grade: JUnit and stdio history, unchanged compiler/limit, private details absent');
 }finally{await page.close();}
}
// The floating lab question navigator must never cover save/submit, including pending imports.
async function assertImportFooter(page,width,artifactDir,tag){
 const submit=page.getByRole('button',{name:'提交作答',exact:true});await submit.scrollIntoViewIfNeeded();
 await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
 const layout=await page.evaluate(()=>{
  const nav=document.querySelector('.lab-mobile-nav'),buttons=[...document.querySelectorAll('.attempt-submit-row .actions button')];
  const box=e=>{const r=e.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height};};
  const visible=e=>{const s=getComputedStyle(e),r=box(e);return s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0&&r.top<innerHeight&&r.bottom>0;};
  const n=nav&&visible(nav)?box(nav):null;
  const intersects=(a,b)=>a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;
  return {viewport:[innerWidth,innerHeight],nav:n,buttons:buttons.map(b=>{const r=box(b),hit=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);return {label:b.textContent,rect:r,hit:!!hit&&b.contains(hit),overlap:!!n&&intersects(n,r)};})};
 });
 assert.equal(layout.buttons.length,2,`both save/submit actions present: ${JSON.stringify(layout)}`);
 assert(layout.buttons.every(({rect,hit,overlap})=>rect.left>=0&&rect.right<=layout.viewport[0]+1&&rect.top>=0&&rect.bottom<=layout.viewport[1]+1&&hit&&!overlap),`footer actions are visible and unobstructed at ${width}px: ${JSON.stringify(layout)}`);
 await page.screenshot({path:path.join(artifactDir,'student-import-'+width+'-footer-'+tag+'.png'),animations:'disabled'});
}
// Native normal import UI, cancellation, same-file retry, and protected-mode absence.
async function studentImport(browser,base,width,artifactDir,restricted=false){
 const mobile=width<500,page=await browser.newPage({viewport:{width,height:mobile?820:850},hasTouch:mobile,isMobile:mobile});
 const starter={name:'Main.java',content:'class Main {}'},imported={name:'Main.java',content:'class Main { /* IMPORTED_FIXTURE */ }'};
 let answers={q1:{files:[starter]}},version=1,imports=0,confirm=false,release,holdNext=false,releaseNext,failNext=false;
 const gate=new Promise(resolve=>{release=resolve;}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('dialog',d=>confirm?d.accept():d.dismiss());
 const info=()=>({id:'mock-attempt',title:'Student import layout',mode:restricted?'exam':'lab',status:'working',can_manage:false,
  deadline:new Date(Date.now()+3600000).toISOString(),version,config:{single_session:false,require_fullscreen:false},
  questions:[{id:'q1',type:'java',points:10,prompt:'Import code',judge_mode:'stdin',entrypoint:'Main',starter_files:[starter],samples:[]}],answers});
 try{
  await page.route('**/api/v1/**',async route=>{
   const request=route.request(),url=new URL(request.url()).pathname;
   if(request.method()==='PATCH'&&url.endsWith('/answers')){answers={...answers,...request.postDataJSON().answers};return route.fulfill({json:{version:++version}});}
   if(request.method()==='POST'&&url.endsWith('/import-code')){
    imports++;
    assert(request.postDataBuffer()?.includes(Buffer.from('Main.java')),'multipart file name is preserved');
    if(imports===1)await gate;
    if(holdNext){holdNext=false;await new Promise(resolve=>{releaseNext=resolve;});}
    if(failNext){failNext=false;return route.fulfill({status:503,json:{error:'合成导入失败'}});}
    return route.fulfill({json:{files:[imported]}}).catch(()=>{});
   }
   return route.fulfill({json:info()});
  });
  if(!restricted)await page.addInitScript(()=>{
   const Native=ResizeObserver,active=new Set();let created=0;
   window.ResizeObserver=class extends Native{
    targets=new Set();
    observe(target,options){super.observe(target,options);this.targets.add(target);if(!active.has(this)&&[...this.targets].some(e=>e.classList.contains('java-file-workspace'))&&[...this.targets].some(e=>e.classList.contains('java-workspace-editor-stage'))){active.add(this);created++;}}
    unobserve(target){super.unobserve(target);this.targets.delete(target);if(this.targets.size<2)active.delete(this);}
    disconnect(){super.disconnect();this.targets.clear();active.delete(this);}
   };
   window.__ordinaryImportObserverState=()=>({active:active.size,created});
   // Bounded diagnostics for this ordinary synthetic fixture only; never record DOM text or input values.
   const focusEvents=[],ids=new WeakMap();let nextId=0;
   const describeFocus=el=>{if(!(el instanceof Element))return null;if(!ids.has(el))ids.set(el,++nextId);return {
    id:ids.get(el),tag:el.tagName,classes:typeof el.className==='string'?el.className.slice(0,96):'',connected:el.isConnected,disabled:!!el.disabled
   };};
   const captureFocus=(kind,target)=>{focusEvents.push({at:Math.round(performance.now()),kind,target:describeFocus(target),active:describeFocus(document.activeElement),documentFocused:document.hasFocus(),visibility:document.visibilityState});if(focusEvents.length>48)focusEvents.shift();};
   document.addEventListener('focusin',event=>captureFocus('focusin',event.target));
   document.addEventListener('focusout',event=>captureFocus('focusout',event.target));
   window.addEventListener('focus',()=>captureFocus('window-focus',null));window.addEventListener('blur',()=>captureFocus('window-blur',null));
   window.__ordinaryImportFocusEvidence=expected=>({documentFocused:document.hasFocus(),visibility:document.visibilityState,expected:describeFocus(expected),active:describeFocus(document.activeElement),exact:!!expected&&document.activeElement===expected,currentPickers:[...document.querySelectorAll('.java-import-actions .upload-picker-button')].slice(0,4).map(describeFocus),events:focusEvents.slice()});
  });
  await page.goto(base+'/tests/code_editor_mock.html?attempt=1');
  const editor=page.locator(mobile?'.cm-content':'.monaco-editor .view-lines').first();
  await editor.waitFor({state:'attached'});
  const picker=page.getByLabel('导入 .java / ZIP',{exact:true});
  if(restricted){
   assert.equal(await picker.count(),0,'restricted exam keeps file import unavailable');
   assert.equal(imports,0);
   await page.screenshot({path:path.join(artifactDir,'restricted-import-'+width+'.png'),animations:'disabled'});
   assert.deepEqual(errors,[]);return;
  }
  await picker.waitFor({state:'attached'});
  if(mobile){
   await page.evaluate(()=>{const e=document.querySelector('.lab-layout');window.scrollTo(0,Math.max(0,e.getBoundingClientRect().top+scrollY+40));});
   const navigator=page.getByRole('button',{name:/切换题目/});await navigator.waitFor({state:'visible'});
   const n=await navigator.boundingBox();assert(n&&n.y>=0&&n.y+n.height<=820&&n.width<=width,'mobile floating navigator stays reachable while reading');
   const sheet=page.getByRole('dialog',{name:'选择实验题目'});
   await navigator.click();await sheet.waitFor();
   await sheet.evaluate(d=>{window.__ordinaryNavClosed=false;d.addEventListener('close',()=>{window.__ordinaryNavClosed=true;},{once:true});});
   await sheet.getByRole('button',{name:'关闭',exact:true}).click();await page.waitForFunction(()=>window.__ordinaryNavClosed===true);
   assert(await navigator.evaluate(el=>document.activeElement===el),'ordinary navigation close restores the original trigger');
   await navigator.press('Enter');await sheet.waitFor();
   await sheet.evaluate(d=>{window.__ordinaryNavClosed=false;d.addEventListener('close',()=>{window.__ordinaryNavClosed=true;},{once:true});});
   await page.keyboard.press('Escape');await page.waitForFunction(()=>window.__ordinaryNavClosed===true);
   assert(await navigator.evaluate(el=>document.activeElement===el),'ordinary navigation Escape restores the original trigger');
   await navigator.press('Enter');await sheet.waitFor();
   await page.evaluate(()=>{const d=document.querySelector('.lab-question-nav dialog'),trigger=document.querySelector('.lab-mobile-nav');
    window.__ordinaryNavClosed=false;d.addEventListener('close',()=>{window.__ordinaryNavClosed=true;},{once:true});d.close();trigger.blur();
   });
   await page.waitForFunction(()=>window.__ordinaryNavClosed===true);
   assert(await navigator.evaluate(el=>document.activeElement===el),'ordinary navigation restores the trigger if no other control owns focus');
   await navigator.press('Enter');await sheet.waitFor();
   // Native close restores focus synchronously, but its close event is delivered later.
   // Keep the new ordinary picker focus when the user moves there during that gap.
   await page.evaluate(()=>{const d=document.querySelector('.lab-question-nav dialog'),target=document.querySelector('.java-import-actions .upload-picker-button');
    window.__ordinaryNavFocusRace=null;let immediate=false;
    d.addEventListener('close',()=>requestAnimationFrame(()=>{window.__ordinaryNavFocusRace={immediate,final:document.activeElement===target,activeClass:typeof document.activeElement?.className==='string'?document.activeElement.className:''};}),{once:true});
    d.close();target.focus();immediate=document.activeElement===target;
   });
   await page.waitForFunction(()=>window.__ordinaryNavFocusRace!==null);
   const navRace=await page.evaluate(()=>window.__ordinaryNavFocusRace);
   await page.screenshot({path:path.join(artifactDir,'student-import-'+width+'-nav-close-focus.png'),animations:'disabled'});
   assert(navRace.immediate&&navRace.final,'late ordinary navigation close must not steal the picker focus: '+JSON.stringify(navRace));
  }
  const fixture={name:'Main.java',mimeType:'text/plain',buffer:Buffer.from(imported.content)};
  const chooseButton=page.getByRole('button',{name:'导入 .java / ZIP',exact:true});
  async function chooseNative(file){
   await page.bringToFront();await chooseButton.waitFor({state:'visible'});
   await page.waitForFunction(el=>el.isConnected&&!el.disabled,await chooseButton.elementHandle());
   await chooseButton.focus();const expected=await chooseButton.elementHandle();
   try{await page.waitForFunction(el=>document.hasFocus()&&el.isConnected&&document.activeElement===el&&!el.disabled,expected);}
   catch(error){
    try{console.error('ORDINARY_IMPORT_FOCUS_EVIDENCE '+JSON.stringify({width,evidence:await page.evaluate(el=>window.__ordinaryImportFocusEvidence(el),expected)}));}
    catch{try{console.error('ORDINARY_IMPORT_FOCUS_EVIDENCE '+JSON.stringify({width,expectedUnavailable:true,evidence:await page.evaluate(()=>window.__ordinaryImportFocusEvidence(null))}));}catch{console.error('ORDINARY_IMPORT_FOCUS_EVIDENCE unavailable');}}
    try{await page.screenshot({path:path.join(artifactDir,'ordinary-import-focus-failed-'+width+'.png'),animations:'disabled',timeout:5000});}catch{console.error('ordinary import focus screenshot unavailable');}
    throw error;
   }
   const [native]=await Promise.all([page.waitForEvent('filechooser'),chooseButton.press('Enter')]);
   assert.equal(await native.element().evaluate((el,expected)=>el===expected,await picker.elementHandle()),true,'native chooser belongs to ordinary source import input');
   await native.setFiles(file);
   await page.waitForFunction(el=>el.value==='',await picker.elementHandle());
  }
  async function requireFocus(target){await page.waitForFunction(el=>document.activeElement===el,await target.elementHandle());}
  async function requireChooserVisible(){await page.waitForFunction(el=>{const r=el.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));},await chooseButton.elementHandle());}
  await chooseNative(fixture);
  assert.equal(imports,0,'declining source replacement sends no request');
  confirm=true;
  const pending=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname.endsWith('/import-code'));
  await chooseNative(fixture);await pending;
  await page.getByRole('status').filter({hasText:'正在导入 1 个文件'}).waitFor();
  assert(await picker.isDisabled());
  assert(await page.getByRole('button',{name:'运行代码',exact:true}).first().isDisabled());
  assert(await page.getByRole('button',{name:'全屏编辑',exact:true}).isDisabled(),'cancel remains reachable during import');
  assert(!(await editor.innerText()).includes('IMPORTED_FIXTURE'));
  const cancel=page.getByRole('button',{name:'取消导入',exact:true});
  await cancel.scrollIntoViewIfNeeded();
  const bounds=await cancel.boundingBox();
  assert(bounds&&bounds.height>=43&&bounds.x>=0&&bounds.x+bounds.width<=width+1);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await page.screenshot({path:path.join(artifactDir,'student-import-'+width+'-pending.png'),animations:'disabled'});
  await assertImportFooter(page,width,artifactDir,'pending');
  // Preserve pointer actionability, then use the keyboard for the single cancellation and focus recovery.
  await cancel.scrollIntoViewIfNeeded();await cancel.click({trial:true});
  await cancel.focus();await page.keyboard.press('Space');
  await page.getByText('已取消导入，原源码保留。',{exact:true}).waitFor();
  release();
  assert(!(await editor.innerText()).includes('IMPORTED_FIXTURE'));
  await requireFocus(chooseButton);await requireChooserVisible();
  await page.waitForFunction(()=>{const s=window.__ordinaryImportObserverState();return s.created>=1&&s.active===0;},null,{timeout:3000});
  await page.waitForFunction(()=>{const input=document.querySelector('input[aria-label="导入 .java / ZIP"]');return input&&!input.disabled;});
  await chooseNative(fixture);
  await page.getByText('源码已导入。',{exact:true}).waitFor();
  await page.waitForFunction(()=>[...document.querySelectorAll('.cm-content,.monaco-editor .view-lines')].some(el=>el.textContent?.includes('IMPORTED_FIXTURE')));
  assert.equal(imports,2,'same file can be reselected after cancellation');
  // Successful upload remounts the workspace; its replacement chooser is still the logical focus target.
  await requireFocus(chooseButton);await requireChooserVisible();
  await page.screenshot({path:path.join(artifactDir,'student-import-'+width+'-focus.png'),animations:'disabled'});
  // A legitimate failed retry retains the imported source and restores only the initiating chooser.
  failNext=true;await chooseNative(fixture);await page.getByText('合成导入失败',{exact:true}).waitFor();await requireFocus(chooseButton);await requireChooserVisible();
  assert((await editor.innerText()).includes('IMPORTED_FIXTURE'));
  await page.getByPlaceholder('输入公开样例或自己的调试数据').focus();
  await page.waitForFunction(()=>window.__ordinaryImportObserverState().active===0);
  // Deliberately moving to a separate ordinary input must survive completion and workspace remount.
  holdNext=true;releaseNext=undefined;await chooseNative(fixture);
  await page.getByRole('status').filter({hasText:'正在导入 1 个文件'}).waitFor();
  for(let i=0;i<100&&!releaseNext;i++)await new Promise(resolve=>setTimeout(resolve,50));assert.equal(typeof releaseNext,'function');
  const outside=page.getByPlaceholder('输入公开样例或自己的调试数据');await outside.focus();await requireFocus(outside);releaseNext();
  await page.getByText('源码已导入。',{exact:true}).waitFor();await page.waitForFunction(el=>!el.disabled,await chooseButton.elementHandle());
  await requireFocus(outside);assert.equal(imports,4);
  assert.equal(await page.evaluate(()=>window.__ordinaryImportObserverState().active),0);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await page.screenshot({path:path.join(artifactDir,'student-import-'+width+'-completed.png'),animations:'disabled'});
  await assertImportFooter(page,width,artifactDir,'completed');
  assert.deepEqual(errors,[]);
 }finally{release();releaseNext?.();await page.close();}
}

async function main(){
 const {createServer}=await import('vite');
 const {default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-run-layout-vite-'));
 const artifactDir=path.resolve(process.env.SMARTCOURSE_EDITOR_ARTIFACT_DIR||cacheDir);
 fs.mkdirSync(artifactDir,{recursive:true});
 const judgeProgress=judgeProgressFixture();
 const vite=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,plugins:[judgeProgress.plugin,react()],
  optimizeDeps:{entries:['tests/code_editor_mock.html','tests/java_run_layout_mock.html']},server:{host:'127.0.0.1',port:0,hmr:false}});
 let browser;
 try{
  await vite.listen();
  const base='http://127.0.0.1:'+vite.httpServer.address().port;
  browser=await chromium.launch({headless:true,...(process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE?
                                               {executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE}:{})});
  for(const width of [1440,390])await junitFailurePresentation(browser,base,width,artifactDir);
  await studentGradeFailureCopy(browser,base);
  await stdioFailurePresentation(browser,base);
  await student(browser,base,1440,artifactDir);console.log('PASS student desktop ordering and sample');
  await student(browser,base,390,artifactDir);console.log('PASS student mobile ordering and sample');
  for(const width of [1440,320,390]){await studentImport(browser,base,width,artifactDir);await studentImport(browser,base,width,artifactDir,true);}
  console.log('PASS normal/secure import controls on desktop and both mobile widths');
  await teacher(browser,base,1440,'junit',artifactDir);console.log('PASS teacher desktop JUnit history and fresh run');
  await teacher(browser,base,390,'stdio',artifactDir);
  for(const width of [1440,320,390])await checkJudgeProgressOverlay(browser,base,width,artifactDir,judgeProgress.streams);
  console.log('PASS 4 real browser scenarios: ordered student mains and sample actions, teacher JUnit/stdio history, edits, fresh run, and visible error. Artifacts: '+artifactDir);
 }finally{if(browser)await browser.close();await vite.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1});
