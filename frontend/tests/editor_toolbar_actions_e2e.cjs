'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const rect=locator=>locator.boundingBox();
const hiddenText='private worker stack and hidden input';
const safeDiagnostic='找不到变量 total';
async function currentPhase(page,phase){
 await page.locator('.java-toolbar-run[data-run-phase="'+phase+'"]').waitFor({state:'visible'});
}
async function checkFilePanel(page,toolbar,output,width){
 const add=toolbar.locator('.java-new-file');
 assert(await add.evaluate(el=>el.parentElement.classList.contains('code-tabs')&&el===el.parentElement.lastElementChild));
 await add.scrollIntoViewIfNeeded();await add.click();
 const workspace=page.locator('.java-file-workspace').first(),field=workspace.getByLabel('新文件名',{exact:true});
 const pop=workspace.getByRole('dialog',{name:'创建 Java 文件'});
 await pop.waitFor();assert(await field.evaluate(el=>el===document.activeElement));
 const ar=await rect(add),pr=await rect(pop),view=page.viewportSize();
 assert(ar&&pr&&pr.x>=0&&pr.x+pr.width<=view.width+1&&pr.y>=0&&pr.y+pr.height<=view.height+1);
 assert(Math.min(Math.abs(pr.y-ar.y-ar.height),Math.abs(pr.y+pr.height-ar.y))<=16,'not anchored to add control');
 await page.screenshot({path:path.join(output,'toolbar-'+width+'-file-panel.png'),animations:'disabled'});
 await field.fill('src/wrong.txt');await field.press('Enter');
 await pop.getByRole('alert').filter({hasText:'有效的 .java'}).waitFor();
 assert(await field.evaluate(el=>el===document.activeElement));
 await field.fill('Main.java');await field.press('Enter');
 await pop.getByRole('alert').filter({hasText:'同名文件已存在'}).waitFor();
 await field.press('Escape');await pop.waitFor({state:'hidden'});
 assert(await add.evaluate(el=>el===document.activeElement));
 await add.press('Enter');await field.waitFor();
 await pop.getByRole('button',{name:'取消',exact:true}).click();await pop.waitFor({state:'hidden'});
 assert(await add.evaluate(el=>el===document.activeElement));
 await add.press('Enter');await field.fill('src/Helper.java');await field.press('Enter');
 await pop.waitFor({state:'hidden'});
 const newTab=toolbar.getByRole('button',{name:'src/Helper.java',exact:true});
 await newTab.waitFor();assert.equal(await newTab.getAttribute('aria-pressed'),'true');
 await page.waitForFunction(()=>document.activeElement?.getAttribute('title')==='src/Helper.java');
 // A narrow scroll strip must not cap the file group below its own controls.
 const groupFits=await newTab.evaluate(el=>{
  const group=el.parentElement.getBoundingClientRect(),children=Array.from(el.parentElement.querySelectorAll(':scope>button'),button=>button.getBoundingClientRect());
  return children.every((r,i)=>r.left>=group.left-1&&r.right<=group.right+1&&(i===0||r.left>=children[i-1].right-1));
 });
 assert(groupFits,'File, rename and remove controls remain inside their own tab group');
 if(width<500){
  await workspace.locator('.cm-content').fill('class Helper {}');
  const remove=toolbar.getByRole('button',{name:'移除src/Helper.java',exact:true});
  await page.evaluate(()=>{const original=window.confirm;window.__cancelledHelperRemoval=0;window.confirm=()=>{window.__cancelledHelperRemoval++;window.confirm=original;return false;};});
  await remove.click();
  assert.equal(await page.evaluate(()=>window.__cancelledHelperRemoval),1,'A real pointer click reaches the remove control');
  assert.equal(await newTab.count(),1,'Cancel retains the file');
  assert((await workspace.locator('.cm-content').innerText()).includes('class Helper {}'));
 }
}
async function checkStudent(browser,base,w,output,jobStreams){
 const touch=w<500,page=await browser.newPage({viewport:{width:w,height:780},isMobile:touch,hasTouch:touch});
 const runs=[],errors=[];let release,postAwaiting=false,reads=0;
 const currentJob=()=>jobStreams.get('student-job-'+w+'-'+runs.length);
 let gate=new Promise(resolve=>{release=resolve;});
 page.on('pageerror',e=>errors.push(e.message));
 const initial={id:'mock-attempt',title:'发布实验室',mode:'lab',status:'working',deadline:new Date(Date.now()+1e6).toISOString(),
  config:{single_session:false,require_fullscreen:false},questions:[{id:'q1',type:'java',points:5,entrypoint:'Main',judge_mode:'stdio',
   starter_files:[{name:'Main.java',content:'class Main {}'},{name:'VeryLongSupplementaryFileForToolbarNavigation.java',content:''}],
   samples:[{input:'sample-input',expected:'sample-output'}]}],answers:{}};
 try{
  await page.route('**/api/v1/**',async route=>{
   const req=route.request(),p=new URL(req.url()).pathname;
   if(req.method()==='POST'&&p.endsWith('/run')){
    runs.push(req.postDataJSON());postAwaiting=true;await gate;
    return route.fulfill({json:{job_id:'student-job-'+w+'-'+runs.length}});
   }
   if(/\/jobs\/student-job-\d+-\d+\/events$/.test(p))return route.continue();
   if(/\/jobs\/student-job-\d+-\d+$/.test(p)){reads++;return route.fulfill({status:404,json:{}});}
   return route.fulfill({json:p.endsWith('/events')?{}:initial});
  });
  await page.goto(base+'/tests/code_editor_mock.html?attempt=1');
  const bar=page.locator('.java-files-toolbar').first(),inside=bar.locator('.java-toolbar-run'),outside=page.locator('.java-primary-run');
  const sample=page.getByRole('button',{name:'运行样例',exact:true});
  await inside.waitFor();assert(await outside.isVisible()&&await sample.isVisible());
  await checkFilePanel(page,bar,output,w);
  const info=bar.locator('.java-toolbar-button-text').last(),decor=bar.locator('.java-file-type-icon').first();
  assert.equal(await info.isVisible(),!touch);assert.equal(await decor.isVisible(),!touch);
  if(!touch){
   await page.locator('.java-answer').evaluate(el=>{el.style.maxWidth='465px';});
   await info.waitFor({state:'hidden'});await decor.waitFor({state:'hidden'});
  }
  const custom='custom-input';await page.getByPlaceholder('输入公开样例或自己的调试数据').fill(custom);
  await inside.click();await currentPhase(page,'submitting');assert(await outside.isDisabled());
  await outside.press('Enter');assert.equal(runs.length,1);assert(postAwaiting);
  release();await currentPhase(page,'queued');assert(await inside.isDisabled()&&await outside.isDisabled());
  assert(currentJob(),'student must receive queued over the live SSE stream');
  currentJob().write(jobEvent({status:'running'}));await currentPhase(page,'worker_claimed');assert(!/正在编译|[0-9]+%/.test(await inside.getAttribute('title')));
  const success={status:'completed',result:{status:'completed',stdout:'sample-output'}};
  currentJob().end(jobEvent(success));
  await page.locator('.java-answer > .run-output').getByText('sample-output',{exact:true}).waitFor();
  assert.equal(runs[0].stdin,custom);assert.equal(runs[0].files.at(-1).name,'src/Helper.java');
  gate=new Promise(resolve=>{release=resolve;});
  await outside.click();assert(await inside.isDisabled());await inside.press('Enter');assert.equal(runs.length,2);release();
  await currentPhase(page,'queued');
  // Enter fullscreen while the shared outside-originated run is still awaiting a result.
  await bar.getByRole('button',{name:'全屏编辑',exact:true}).click();
  const fullscreen=page.getByRole('dialog',{name:'代码编辑器全屏模式'});await fullscreen.waitFor();
  if(!touch){await info.waitFor({state:'visible'});await decor.waitFor({state:'visible'});}
  currentJob().end(jobEvent({status:'completed',result:{status:'compile_error',stderr:hiddenText,stdout:hiddenText,
   output_hidden:true,output_policy:'student-safe-v1',diagnostics:[{file:'Main.java',line:1,column:8,message:safeDiagnostic}]}}));
  const feedback=fullscreen.getByRole('region',{name:'运行结果提示'});
  await feedback.getByText(safeDiagnostic).waitFor();
  assert.equal(await page.getByText(hiddenText,{exact:true}).count(),0);
  const fb=await rect(feedback);assert(fb&&fb.x>=0&&fb.x+fb.width<=w+1&&fb.y>=0&&fb.y+fb.height<=780);
  await page.screenshot({path:path.join(output,'toolbar-'+w+'-error.png'),animations:'disabled'});
  const close=feedback.getByRole('button',{name:'关闭运行提示'});await close.focus();await page.keyboard.press('Escape');
  await feedback.waitFor({state:'hidden'});assert(await fullscreen.isVisible());
  await page.keyboard.press('Escape');await fullscreen.waitFor({state:'hidden'});
  assert(await page.locator('.java-answer > .run-output').getByText(safeDiagnostic).isVisible());
  await sample.click();
  await currentPhase(page,'queued');currentJob().end(jobEvent(success));
  await page.locator('.java-answer > .run-output').getByText('预期输出',{exact:true}).waitFor();
  assert.equal(runs.length,3);assert.equal(runs[2].stdin,'sample-input');assert.deepEqual(errors,[]);
  assert.equal(reads,0,'healthy student streams must not read job snapshots');
  console.log('PASS student',w,'anchored filename, shared guard, real status, safe fullscreen error, preserved sample');
 }finally{release?.();await page.close();}
}
const jobEvent=value=>'event: job\ndata: '+JSON.stringify(value)+'\n\n';
async function checkTeacher(browser,base,w,teacherStreams){
 const touch=w<500,page=await browser.newPage({viewport:{width:w,height:780},isMobile:touch,hasTouch:touch});
 const posts=[],jobId='teacher-job-'+w;
 let reads=0;
 try{
  await page.route('**/api/v1/**',route=>{
   const req=route.request(),p=new URL(req.url()).pathname;
   if(req.method()==='POST'&&p.endsWith('/trial')){posts.push(req.postDataJSON());return route.fulfill({json:{job_id:jobId}});}
   if(p.endsWith('/jobs/'+jobId+'/events'))return route.continue();
   if(p.endsWith('/jobs/'+jobId))reads++;
   return route.fulfill({status:404,json:{}});
  });
  await page.goto(base+'/tests/java_run_layout_mock.html?mode=junit');
  const bar=page.locator('.java-files-toolbar').first(),inside=bar.getByRole('button',{name:'运行 JUnit 测试',exact:true});
  const main=page.locator('.java-primary-run');
  assert.equal((await main.innerText()).trim(),'运行');
  assert.equal((await inside.locator('.java-toolbar-button-text').textContent()).trim(),'运行');
  await bar.getByRole('button',{name:'全屏编辑',exact:true}).click();
  await inside.press('Enter');await currentPhase(page,'queued');
  const stream=teacherStreams.get(jobId);
  assert(stream,'teacher must receive queued over the live SSE stream');
  stream.write(jobEvent({status:'running'}));await currentPhase(page,'worker_claimed');assert(!/正在编译/.test(await inside.getAttribute('title')));
  stream.end(jobEvent({status:'completed',result:{verdict:'wrong_answer',score:4,max_score:5,
   details:{started:2,passed:1},diagnostics:[{message:'公开测试未通过'}]}}));
  const panel=page.getByRole('region',{name:'运行结果提示'});await panel.getByText('测试样例未通过',{exact:true}).waitFor();
  assert.equal(reads,0,'healthy teacher job stream must not read a job snapshot');
  assert.equal(posts.length,1);assert.equal(posts[0].run_question,'q1');assert(posts[0].async_id);
  await bar.getByRole('button',{name:'退出全屏',exact:true}).click();
  await page.locator('.java-answer > .run-output').getByText(/4 \/ 5/).waitFor();
  console.log('PASS teacher JUnit',w,'uses trial and genuine queue/worker, safe result in both views');
 }finally{await page.close();}
}
async function checkTeacherFileTemplates(browser,base){
 const page=await browser.newPage({viewport:{width:390,height:780},isMobile:true,hasTouch:true});
 try{
  await page.route('**/api/v1/**',route=>route.fulfill({json:{upload_max_mib:32}}));
  await page.goto(base+'/tests/java_run_layout_mock.html?author=1');
  const current=()=>page.getByTestId('question-fixture').textContent().then(JSON.parse);
  await page.getByRole('tab',{name:'学生代码与样例',exact:true}).click();
  const starter=page.locator('[data-source-kind="starter_files"]');
  const addStarter=starter.getByRole('button',{name:'添加初始源码'});
  await addStarter.tap();
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
  const width=await page.evaluate(()=>window.innerWidth);assert.equal(width,390);
  const field=starter.getByLabel('新文件名');
  await field.waitFor();assert.equal(await field.inputValue(),'pkg/Main.java');
  assert.equal((await current()).starter_files.length,0,'opening does not create a file');
  await field.press('Enter');
  let q=await current();assert.equal(q.starter_files[0].name,'pkg/Main.java');
  assert.match(q.starter_files[0].content,/package pkg;[\s\S]*public class Main/);
  await page.getByRole('tab',{name:'判题与用例',exact:true}).click();
  const tests=page.locator('[data-source-kind="junit"]');
  const addTest=tests.getByRole('button',{name:'添加 JUnit 文件'});
  await addTest.focus();
  await page.keyboard.press('Enter');
  const name=tests.getByLabel('新文件名');
  await name.fill('custom/Checker.java');await name.press('Enter');
  q=await current();assert.equal(q.junit[0].name,'custom/Checker.java');
  assert.match(q.junit[0].content,/package custom;[\s\S]*public class Checker[\s\S]*@Test/);
  console.log('PASS teacher toolbar keyboard, named starter and JUnit templates with class/package preserved');
 }finally{await page.close();}
}
(async()=>{
 const cache=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-toolbar-actions-vite-'));
 const output=path.resolve(process.env.SMARTCOURSE_EDITOR_ARTIFACT_DIR||cache);fs.mkdirSync(output,{recursive:true});
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const teacherStreams=new Map();
 const teacherStreamFixture={name:'editor-job-event-fixture',configureServer(server){
  server.middlewares.use((req,res,next)=>{
   const match=new URL(req.url,'http://127.0.0.1').pathname.match(/^\/api\/v1\/(?:attempts\/[^/]+\/)?jobs\/(teacher-job-\d+|student-job-\d+-\d+)\/events$/);
   if(!match)return next();
   res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
   teacherStreams.set(match[1],res);
   res.on('close',()=>{if(teacherStreams.get(match[1])===res)teacherStreams.delete(match[1]);});
   res.write(jobEvent({status:'queued'}));
  });
 }};
 const vite=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir:cache,plugins:[teacherStreamFixture,react()],
  optimizeDeps:{entries:['tests/code_editor_mock.html','tests/java_run_layout_mock.html']},server:{host:'127.0.0.1',port:0,hmr:false}});
 let browser;
 try{
  await vite.listen();const base='http://127.0.0.1:'+vite.httpServer.address().port;
  browser=await chromium.launch({headless:true,...(process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE?{executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE}:{})});
  if(process.env.SMARTCOURSE_TOOLBAR_AUTHOR_ONLY!=='1'){
   for(const width of [1440,320])await checkStudent(browser,base,width,output,teacherStreams);
   for(const width of [1440,390])await checkTeacher(browser,base,width,teacherStreams);
  }
  await checkTeacherFileTemplates(browser,base);
 }finally{await browser?.close();await vite.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
