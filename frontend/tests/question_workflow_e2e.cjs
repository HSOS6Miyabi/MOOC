'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const evidence=process.env.SC_QUESTION_EVIDENCE;
const judgeRuntimes=['java:21','java:25','kotlin:21','python:21'];
const examConfig={duration_minutes:60,max_attempts:1,single_session:true,shuffle_questions:true,shuffle_options:true,disable_copy_paste:true,require_fullscreen:true,restrict_browser:true,release_scores:false,allow_late:false,late_until:null,instructions:''};
const program={id:'program',type:'java',prompt:'读入整数再输出它的两倍',points:10,topics:['循环'],difficulty:'medium',attachments:[],language:'java',judge_mode:'stdin',jdk_target:21,entrypoint:'Main',time_limit_ms:3000,memory_limit_mb:512,exact_output:false,starter_files:[],dependencies:[],runtime_files:[],samples:[{input:'PUBLIC_IN',expected:'PUBLIC_OUT'}],tests:[{input:'HIDDEN_IN',expected:'HIDDEN_OUT',weight:2}]};
const choice={id:'choice',type:'single',prompt:'哪一个是偶数？',points:2,options:[{id:'A',text:'2'},{id:'B',text:'3'}],answer:'A',attachments:[]};

async function scenario(browser,origin,width){
 const compact=width<500,context=await browser.newContext({viewport:{width,height:compact?820:900},isMobile:compact,hasTouch:compact,serviceWorkers:'block'});
 const page=await context.newPage(),requests=[],errors=[],messages=[],posts=[],outside=[];
 let releaseData,releaseCancel;const dataGate=new Promise(resolve=>{releaseData=resolve;}),cancelGate=new Promise(resolve=>{releaseCancel=resolve;});
 const dataPosts=[],attachmentPosts=[];let failPolicy=false;
 let attachmentMode='hold',releaseAttachment,releaseAttachmentFailure,releaseAttachmentProcessing;
 const attachmentGate=new Promise(resolve=>{releaseAttachment=resolve;}),attachmentFailureGate=new Promise(resolve=>{releaseAttachmentFailure=resolve;}),attachmentProcessingGate=new Promise(resolve=>{releaseAttachmentProcessing=resolve;});
 page.setDefaultTimeout(14000);
 page.on('pageerror',err=>errors.push(err.message));
 page.on('console',msg=>{if(msg.type()==='error'&&msg.text().includes('not focusable'))messages.push(msg.text());});
 let assessment={id:'assessment-1',title:'合成编程练习',mode:'exam',published:true,can_manage:true,revision:1,config:structuredClone(examConfig),questions:[structuredClone(program),structuredClone(choice)]};
 const capture=async(label)=>{if(evidence)await page.screenshot({path:path.join(evidence,width+'-'+label+'.png'),animations:'disabled'});};
 try{
  await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url()),p=url.pathname,method=req.method();
   if(url.origin!==origin){outside.push(url.origin);return route.abort();}
   if(!p.startsWith('/api/v1/'))return route.continue();
   requests.push(method+' '+p);
   const json=value=>route.fulfill({json:value});
   if(method==='GET'&&p==='/api/v1/classes/class-1/assessments')return json({items:[{...assessment,attempt_count:0,question_count:2}],judge_runtimes:judgeRuntimes});
   if(method==='GET'&&p==='/api/v1/classes/class-1/questions')return json({items:[],judge_runtimes:judgeRuntimes});
   if(method==='GET'&&p==='/api/v1/classes/class-1')return failPolicy?route.fulfill({status:503,json:{error:'Synthetic policy unavailable'}}):json({id:'class-1',upload_max_mib:20});
   if(method==='GET'&&p==='/api/v1/me')return json({upload_max_mib:20});
   if(method==='POST'&&p==='/api/v1/storage/uploads')return json({mode:'proxy'});
   if(method==='POST'&&p==='/api/v1/assets'){
    attachmentPosts.push(req.postDataBuffer().toString());const asset={id:'fixture-attachment-'+attachmentPosts.length,name:'fixture-attachment.txt',state:'ready',media_type:'text/plain',size:24,metadata:{},url:'/api/v1/assets/fixture-attachment'};
    if(attachmentMode==='hold'){await attachmentGate;return route.fulfill({json:asset}).catch(()=>{});}
    if(attachmentMode==='fail'){await attachmentFailureGate;return route.fulfill({status:503,json:{error:'合成附件上传失败'}});}
    return json(attachmentMode==='processing'?{...asset,state:'processing'}:asset);
   }
   if(method==='GET'&&p==='/api/v1/assets/fixture-attachment-3/metadata/events'){
    await attachmentProcessingGate;return route.fulfill({contentType:'text/event-stream',body:'event: job\ndata: '+JSON.stringify({id:'fixture-attachment-3',status:'completed'})+'\n\n'});
   }
   if(method==='GET'&&p==='/api/v1/assets/fixture-attachment-3/metadata')return json({id:'fixture-attachment-3',name:'fixture-attachment.txt',state:'ready',media_type:'text/plain',size:24,metadata:{}});
   if(method==='POST'&&p==='/api/v1/classes/class-1/question-data'){
    const body=req.postDataJSON();dataPosts.push(body);
    if(body.name==='cancel.txt'){await cancelGate;return route.fulfill({json:{id:'cancel-data',name:body.name,size:1}}).catch(()=>{});}
    if(body.name==='success.txt')return json({id:'success-data',name:body.name,size:Buffer.from(body.base64,'base64').length,media_type:'text/plain'});
    await dataGate;return route.fulfill({status:400,json:{error:'合成运行资料上传错误'}});
   }
   if(method==='GET'&&p==='/api/v1/assessments/assessment-1')return json(assessment);
   if(method==='PATCH'&&p==='/api/v1/assessments/assessment-1'){
    const body=req.postDataJSON();posts.push(body);
    if(posts.length===1)return route.fulfill({status:400,json:{error:'合成保存错误：请检查所填内容'}});
    assessment={...assessment,...body,can_manage:true};return json(assessment);
   }
   return route.fulfill({status:404,json:{error:'Unexpected '+method+' '+p}});
  });
  await page.goto(origin+'/tests/assessment_trial_mock.html');
  await page.getByRole('button',{name:'编辑',exact:true}).click();
  const editor=page.locator('.question-editor').first(),other=page.locator('.question-editor').nth(1);
  const tab=name=>editor.getByRole('tab',{name,exact:true});
  const panel=name=>editor.getByRole('tabpanel',{name,exact:true});
  const heading=editor.getByRole('textbox',{name:'题目',exact:true});
  const save=page.getByRole('button',{name:'保存',exact:true});
  await heading.waitFor();
  await editor.evaluate(el=>el.scrollIntoView({block:'start'}));
  assert.equal(await editor.getByRole('tab').count(),3);
  assert.equal(await other.getByRole('tab').count(),0,'simple questions remain linear');
  const initialGeometry=await editor.evaluate(el=>({height:Math.round(el.getBoundingClientRect().height),
   viewport:document.documentElement.clientWidth,content:document.documentElement.scrollWidth,
   exposedControls:Array.from(el.querySelectorAll('input,textarea,select,button')).filter(node=>node.getClientRects().length).length}));
  assert(initialGeometry.content<=width+1&&initialGeometry.viewport===width);
  await capture('prompt');
  for(const label of ['题目与展示','学生代码与样例','判题与用例']){
   const control=tab(label),box=await control.boundingBox();
   assert(box&&box.height>=44&&box.x>=0&&box.x+box.width<=width+1);
   const id=await control.getAttribute('aria-controls');assert(id);
   assert.equal(await page.locator('[id="'+id+'"]').getAttribute('aria-labelledby'),await control.getAttribute('id'));
  }
  assert.equal(await tab('题目与展示').getAttribute('aria-selected'),'true');
  assert(await panel('题目与展示').isVisible());
  assert(!await editor.getByRole('textbox',{name:'标准输入',exact:true}).isVisible());
  assert.equal(await editor.getByText(/题目附件与大小限制/).locator('..').evaluate(el=>el.open),false);
  {
   const disclosure=editor.locator('.form-stage').filter({hasText:'题目附件与大小限制'});
   await disclosure.locator('summary').click();
   const choose=disclosure.getByRole('button',{name:'选择附件',exact:true});
   await page.bringToFront();await choose.waitFor({state:'visible'});await choose.focus();
   await page.waitForFunction(el=>document.hasFocus()&&document.activeElement===el&&!el.disabled,await choose.elementHandle());
   const [native]=await Promise.all([page.waitForEvent('filechooser'),choose.press('Enter')]);
   assert.equal(await native.element().evaluate((el,expected)=>el===expected,await disclosure.getByLabel('选择附件',{exact:true}).elementHandle()),true,'native chooser belongs to ordinary attachment input');
   await Promise.all([page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname.endsWith('/assets')),native.setFiles({name:'fixture-attachment.txt',mimeType:'text/plain',buffer:Buffer.from('plain fixture attachment')})]);
   const cancel=disclosure.getByRole('button',{name:'取消上传',exact:true});await cancel.waitFor();assert(await save.isDisabled());
   const progress=disclosure.getByRole('progressbar',{name:'当前附件处理进度',exact:true});
   assert.equal(await progress.count(),1,'question attachment uses an accessible shared progress bar while active');
   await progress.waitFor();
   assert(await progress.evaluate(el=>{const state=el.closest('.question-attachment-editor').querySelector('[data-question-attachment-status]');const shown=state?.textContent.match(/(\d+)%/);return shown?el.hasAttribute('value')&&Math.round(el.value)===Number(shown[1]):!el.hasAttribute('value');}),'progress reflects actual phase percentage, otherwise indeterminate');
   await tab('学生代码与样例').click();
   await editor.getByRole('progressbar',{name:'当前附件处理进度',exact:true}).waitFor();
   await editor.getByRole('button',{name:'查看附件',exact:true}).click();
   const state=disclosure.getByRole('status').filter({hasText:'fixture-attachment.txt'});await state.waitFor();
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   const geometry=await state.evaluate(el=>{const r=el.getBoundingClientRect();return {focused:document.activeElement===el,hit:el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)),top:r.top,bottom:r.bottom,viewport:innerHeight};});
   assert(geometry.focused&&geometry.hit&&geometry.top>=0&&geometry.bottom<=geometry.viewport+1,'explicit view attachment must reach actual transfer status: '+JSON.stringify(geometry));
   const cancelBox=await cancel.boundingBox();assert(cancelBox&&cancelBox.height>=44&&cancelBox.width>=44);
   assert(await cancel.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));}),'cancel visible after explicit reveal');
   await capture('attachment-reveal-uploading');
   await cancel.click();
   await disclosure.getByText('上传已暂停。',{exact:true}).waitFor();assert.equal(await progress.count(),0,'cancelled transfer leaves no active bar');
   attachmentMode='fail';releaseAttachment();
   const second=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname.endsWith('/assets'));
   await disclosure.getByRole('button',{name:'继续上传剩余附件',exact:true}).click();await second;
   await tab('判题与用例').click();releaseAttachmentFailure();
   await editor.getByText('fixture-attachment.txt：合成附件上传失败',{exact:true}).first().waitFor();
   await editor.getByRole('button',{name:'查看附件',exact:true}).click();
   const failure=disclosure.getByRole('alert').filter({hasText:'合成附件上传失败'});await failure.waitFor();
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   const failGeometry=await failure.evaluate(el=>{const r=el.getBoundingClientRect();return {focused:document.activeElement===el,hit:el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)),top:r.top,bottom:r.bottom,viewport:innerHeight};});
   assert(failGeometry.focused&&failGeometry.hit&&failGeometry.top>=0&&failGeometry.bottom<=failGeometry.viewport+1,'explicit view attachment must reach its own error: '+JSON.stringify(failGeometry));
   await capture('attachment-reveal-failed');
   const recoveryGeometry=await disclosure.locator('.attachment-recovery button').evaluateAll(buttons=>buttons.map(b=>{const r=b.getBoundingClientRect();return [r.width,r.height];}));assert(recoveryGeometry.length>=2&&recoveryGeometry.every(([w,h])=>w>=44&&h>=44),'ordinary attachment recovery targets');
   assert.equal(await progress.count(),0,'failed transfer leaves no active bar');
   attachmentMode='processing';await disclosure.getByRole('button',{name:'继续上传剩余附件',exact:true}).click();
   await disclosure.getByText('正在处理 fixture-attachment.txt',{exact:true}).waitFor();
   await progress.waitFor();assert.equal(await progress.getAttribute('value'),null,'server processing has no invented percentage');
   releaseAttachmentProcessing();
   await disclosure.getByText('附件已上传。',{exact:true}).waitFor();assert.equal(await progress.count(),0,'completed transfer clears the active bar');
   attachmentMode='ok';await disclosure.getByRole('button',{name:'移除附件 fixture-attachment.txt',exact:true}).click();
   assert.equal(attachmentPosts.length,3);for(const bytes of attachmentPosts)assert.match(bytes,/plain fixture attachment/);
   const dropped=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname.endsWith('/assets'));
   await disclosure.locator('.upload-picker').evaluate(el=>{const data=new DataTransfer();data.items.add(new File(['plain fixture attachment'],'fixture-attachment.txt',{type:'text/plain'}));el.dispatchEvent(new DragEvent('dragover',{dataTransfer:data,bubbles:true,cancelable:true}));el.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));});
   await dropped;await disclosure.getByRole('button',{name:'移除附件 fixture-attachment.txt',exact:true}).click();
   assert.equal(attachmentPosts.length,4);assert.match(attachmentPosts[3],/plain fixture attachment/);
   assert.equal(posts.length,0);assert(await save.isEnabled());
   await disclosure.locator('summary').click();
   console.log('PASS ordinary attachment explicit status/error reveal, cancel, retry, drop, no assessment save',width,geometry,failGeometry);
  }
  await heading.fill('修改题干 '+width);
  await tab('题目与展示').focus();await page.keyboard.press('Shift+ArrowRight');
  assert.equal(await tab('题目与展示').getAttribute('aria-selected'),'true','modified arrow not consumed');
  await page.keyboard.press('ArrowRight');
  assert.equal(await tab('学生代码与样例').getAttribute('aria-selected'),'true');
  assert.equal(await tab('学生代码与样例').evaluate(el=>document.activeElement===el),true);
  assert(await panel('学生代码与样例').getByText('公开样例',{exact:true}).isVisible());
  assert(!await editor.getByText('教师依赖源码',{exact:true}).isVisible());
  const sample=editor.getByLabel('样例输入',{exact:true});await sample.fill('PUBLIC_EDIT_'+width);
  await sample.press('ArrowLeft');
  assert.equal(await tab('学生代码与样例').getAttribute('aria-selected'),'true','text editor arrow remains native');
  await editor.evaluate(el=>el.scrollIntoView({block:'start'}));await capture('student');
  {
   const region=panel('学生代码与样例').getByRole('region',{name:'程序运行资料'}),picker=region.getByLabel('添加 TXT / 图片',{exact:true});
   await picker.waitFor({state:'attached'});
   const file=(name,buffer)=>({name,mimeType:'text/plain',buffer});
   await picker.setInputFiles(file('oversized.txt',Buffer.alloc(2*1024*1024+1)));
   await region.getByText(/资料超过当前单文件限制/).waitFor();
   assert.equal(dataPosts.length,0,'oversized preflight sends no request');
   await picker.setInputFiles([file('same.txt',Buffer.from('a')),file('same.txt',Buffer.from('b'))]);
   await region.getByText('该题已使用同名资料：same.txt',{exact:true}).waitFor();
   assert.equal(dataPosts.length,0,'duplicate batch sends no request');
   const uploading=page.waitForRequest(r=>r.method()==='POST'&&r.url().endsWith('/question-data'));
   await picker.setInputFiles(file('synthetic.txt',Buffer.from('synthetic')));
   await uploading;assert(await save.isDisabled());
   await region.getByRole('status').filter({hasText:'synthetic.txt'}).waitFor();
   await tab('题目与展示').click();
   const disclosure=editor.locator('.form-stage').filter({hasText:'题目附件与大小限制'});
   await disclosure.locator('summary').click();
   assert(await disclosure.getByLabel('选择附件',{exact:true}).isDisabled(),'same question attachments cannot start while runtime data is uploading');
   const attachmentTarget=await disclosure.getByRole('button',{name:'选择附件',exact:true}).boundingBox();assert(attachmentTarget&&attachmentTarget.height>=44&&attachmentTarget.width>=44,'attachment chooser target is at least 44px');
   assert(await editor.getByLabel('题型',{exact:true}).isDisabled());
   // A normal focus refresh may fail while an already-authorized upload is in flight.
   // Preserve the valid cached policy; a separate alert must not steal upload focus.
   failPolicy=true;await page.evaluate(()=>window.fixtureRefreshAttachmentPolicy());
   await disclosure.getByRole('alert').filter({hasText:'无法读取附件限制'}).waitFor();
   const assertRuntimeFocus=async(target,label)=>{
    await target.waitFor();await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const metrics=await target.evaluate(el=>{const r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return {focused:document.activeElement===el,focusText:document.activeElement?.textContent?.trim()?.slice(0,100),inViewport:r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth,hit:!!hit&&el.contains(hit),rect:[r.left,r.top,r.width,r.height]};});
    console.log(JSON.stringify({width,focus:label,...metrics}));
    await capture(label);
    assert(metrics.focused&&metrics.inViewport&&metrics.hit,'explicit runtime action must focus and reveal actual state without test scroll: '+JSON.stringify(metrics));
   };
   await editor.getByRole('button',{name:'查看运行资料',exact:true}).click();
   await region.getByRole('alert').filter({hasText:'无法读取资料限制'}).waitFor();
   await assertRuntimeFocus(region.getByRole('status').filter({hasText:'synthetic.txt'}),'runtime-focus-uploading');
   const visibleCancel=region.getByRole('button',{name:'取消运行资料上传',exact:true});await visibleCancel.scrollIntoViewIfNeeded();
   const cancelBox=await visibleCancel.boundingBox();assert(cancelBox&&cancelBox.height>=44&&cancelBox.width>=44,'runtime upload cancel has a 44px target: '+JSON.stringify(cancelBox));
   const visibleStatus=region.getByRole('status').filter({hasText:'synthetic.txt'}),statusBox=await visibleStatus.boundingBox();assert(statusBox&&statusBox.y>=0&&statusBox.y+statusBox.height<=page.viewportSize().height,'runtime upload status visible with cancel: '+JSON.stringify(statusBox));
   const hit=await visibleCancel.evaluate(button=>{const r=button.getBoundingClientRect();const target=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return !!target&&button.contains(target);});assert(hit,'runtime upload cancel is not covered by save footer');
   await capture('runtime-data-uploading');
   await tab('判题与用例').click();releaseData();
   await editor.getByText('合成运行资料上传错误',{exact:true}).first().waitFor();
   await editor.getByRole('button',{name:'查看运行资料',exact:true}).click();
   assert.equal(await tab('学生代码与样例').getAttribute('aria-selected'),'true');assert(await save.isEnabled());
   assert(await region.getByText('合成运行资料上传错误',{exact:true}).isVisible());
   await region.getByRole('status').filter({hasText:'未完成'}).waitFor();
   await assertRuntimeFocus(region.getByRole('alert').filter({hasText:'合成运行资料上传错误'}),'runtime-focus-error');
   failPolicy=false;await region.getByRole('button',{name:'重试',exact:true}).click();
   await region.getByRole('alert').filter({hasText:'无法读取资料限制'}).waitFor({state:'hidden'});
   const cancelling=page.waitForRequest(r=>r.method()==='POST'&&r.url().endsWith('/question-data')&&r.postDataJSON()?.name==='cancel.txt');
   await picker.setInputFiles(file('cancel.txt',Buffer.from('x')));await cancelling;
   await region.getByRole('button',{name:'取消运行资料上传',exact:true}).click();
   await region.getByRole('status').filter({hasText:'已取消运行资料上传'}).waitFor();
   await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent?.trim()==='保存'&&!b.disabled));assert(await save.isEnabled());
   releaseCancel();
   assert.equal(await region.getByText('cancel.txt',{exact:true}).count(),0,'cancelled file is not applied to the question');
   const raw=Buffer.from('original UTF-8\n资料');
   await picker.setInputFiles(file('success.txt',raw));
   await region.getByRole('link',{name:'success.txt',exact:true}).waitFor();
   assert.deepEqual(Buffer.from(dataPosts.find(p=>p.name==='success.txt').base64,'base64'),raw,'runtime data preserves original bytes');
   await capture('runtime-data-completed');
   assert(await save.isEnabled());const saveHit=await save.evaluate(button=>{const r=button.getBoundingClientRect();const target=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return !!target&&button.contains(target);});assert(saveHit,'save remains reachable after upload');
   await region.getByRole('button',{name:'移除 success.txt',exact:true}).click();
   assert.equal(await region.getByRole('link',{name:'success.txt',exact:true}).count(),0);
  }
  await tab('学生代码与样例').focus();await page.keyboard.press('End');
  assert.equal(await tab('判题与用例').getAttribute('aria-selected'),'true');
  await panel('判题与用例').getByText('教师依赖源码',{exact:true}).waitFor();
  if(width===320){
   const details=panel('判题与用例').locator('details').filter({hasText:'运行资源'});
   const summary=details.locator('summary'),time=details.locator('input[min="100"][max="30000"]');
   await summary.click();await time.fill('0');
   assert(await time.evaluate(el=>el.validity.rangeUnderflow));
   await summary.press('Space');assert(!await details.evaluate(el=>el.open));
   await save.click();
   assert.deepEqual(await time.evaluate(el=>[el.closest('details').open,document.activeElement===el]),[true,true]);
   assert.equal(posts.length,0);await time.fill('3000');await summary.press('Space');
  }
  await editor.getByRole('textbox',{name:'标准输入',exact:true}).fill('PRIVATE_EDIT_'+width);
  await editor.getByLabel('输出比较规则',{exact:true}).selectOption('exact');
  const entry=editor.getByLabel('入口类',{exact:true});
  await entry.fill('');await tab('判题与用例').focus();await page.keyboard.press('Home');
  assert.equal(await heading.inputValue(),'修改题干 '+width);
  await save.click();
  await page.waitForFunction(()=>document.activeElement?.closest('[role=tabpanel]')?.dataset?.questionPanel==='judge');
  assert.equal(await entry.evaluate(el=>document.activeElement===el),true,'focused first invalid field in hidden panel');
  assert.equal(await entry.getAttribute('aria-invalid'),'true');
  assert(await editor.getByText('此项必填。',{exact:true}).isVisible());assert.equal(posts.length,0);
  await editor.evaluate(el=>el.scrollIntoView({block:'start'}));await capture('judge-invalid');
  await entry.fill('Main');assert.equal(await entry.getAttribute('aria-invalid'),null);
  await tab('学生代码与样例').click();assert.equal(await sample.inputValue(),'PUBLIC_EDIT_'+width);
  await save.click();await page.getByText('合成保存错误：请检查所填内容',{exact:true}).first().waitFor();
  assert.equal(posts.length,1);assert.equal(await sample.inputValue(),'PUBLIC_EDIT_'+width);
  // Existing global save feedback is unchanged here. Accept both the older
  // viewport message and a separately integrated local assessment message.
  const overlay=page.getByRole('region',{name:'操作错误'});
  if(await overlay.isVisible())await overlay.getByRole('button',{name:'收起提示'}).click();
  await save.click();await page.getByRole('button',{name:'编辑',exact:true}).waitFor();
  assert.equal(posts.length,2);
  const body=posts[1],q=body.questions[0];
  assert.deepEqual(body.config,examConfig);assert.equal(body.published,true);assert.equal(body.mode,'exam');
  assert.equal(q.prompt,'修改题干 '+width);assert.equal(q.samples[0].input,'PUBLIC_EDIT_'+width);
  assert.equal(q.tests[0].input,'PRIVATE_EDIT_'+width);assert.equal(q.tests[0].weight,2);
  assert.equal(q.exact_output,true);assert.deepEqual(body.questions[1],choice);
  if(width===390){
   assessment.questions[0]={...q,language:'python',jdk_target:25,entrypoint:'main.py'};
   await page.getByRole('button',{name:'编辑',exact:true}).click();
   await editor.getByText(/当前配置的判题环境暂不可用/).waitFor();
   assert.equal(await tab('题目与展示').getAttribute('aria-selected'),'true');
   assert(await save.isDisabled());
   await editor.getByRole('button',{name:'查看判题环境',exact:true}).click();
   assert.equal(await tab('判题与用例').getAttribute('aria-selected'),'true');
   assert.equal(await editor.getByLabel('入口脚本',{exact:true}).inputValue(),'main.py');
   assert(await editor.getByText(/当前配置的判题环境暂不可用/).isVisible());
  }
  assert(!requests.some(r=>/\/attempts|\/start|\/trial|\/secure/.test(r)));
  assert.deepEqual(errors,[]);assert.deepEqual(messages,[]);assert.deepEqual(outside,[]);
  const finalWidths=await page.evaluate(()=>[document.documentElement.scrollWidth,document.documentElement.clientWidth]);
  assert(finalWidths[0]<=width+1&&finalWidths[1]===width);
  console.log(JSON.stringify({width,pass:true,submits:posts.length,initialGeometry,finalWidths,invalidFieldFocused:true,examConfigUnchanged:true}));
 }finally{releaseData();releaseCancel();releaseAttachment();releaseAttachmentFailure();releaseAttachmentProcessing();await context.close();}
}

(async()=>{
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-question-workflow-'));
 if(evidence)fs.mkdirSync(evidence,{recursive:true});
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const root=path.resolve(__dirname,'..'),deps=fs.realpathSync(path.join(root,'node_modules'));
 const port=await new Promise((resolve,reject)=>{const probe=net.createServer();probe.on('error',reject);probe.listen(0,'127.0.0.1',()=>{const value=probe.address().port;probe.close(error=>error?reject(error):resolve(value));});});
 const vite=await createServer({configFile:false,root,cacheDir,plugins:[react()],
  optimizeDeps:{entries:['tests/assessment_trial_mock.html']},server:{host:'127.0.0.1',port,strictPort:true,hmr:false,fs:{allow:[root,deps]}}});
 let browser;
 try{
  await vite.listen();
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  for(const width of [1440,320,390])await scenario(browser,'http://127.0.0.1:'+vite.httpServer.address().port,width);
 }finally{if(browser)await browser.close();await vite.close();if(path.dirname(path.resolve(cacheDir))===path.resolve(os.tmpdir())&&path.basename(cacheDir).startsWith('sc-question-workflow-'))fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
