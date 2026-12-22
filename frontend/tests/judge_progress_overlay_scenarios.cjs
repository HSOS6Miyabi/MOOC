'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const event=value=>'event: job\ndata: '+JSON.stringify(value)+'\n\n';

function judgeProgressFixture(){
 const streams=new Map();
 return {streams,plugin:{name:'judge-progress-overlay-fixture',configureServer(server){
  server.middlewares.use((request,response,next)=>{
   const match=new URL(request.url,'http://127.0.0.1').pathname.match(/^\/api\/v1\/attempts\/overlay-\d+\/jobs\/(progress-(?:run|grade)-[0-9-]+)\/events$/);
   if(!match)return next();
   response.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
   streams.set(match[1],response);
   response.on('close',()=>{if(streams.get(match[1])===response)streams.delete(match[1]);});
   response.write(event({status:'queued'}));
  });
 }}};
}

async function checkJudgeProgressOverlay(browser,base,width,artifactDir,streams){
 const touch=width<500,page=await browser.newPage({viewport:{width,height:760},isMobile:touch,hasTouch:touch});
 let runs=0,submitted=false,scored=false,jobReads=0;
 const errors=[],actions=[];
 const id='overlay-'+width,grade='progress-grade-'+width,run=()=>['progress-run',width,runs].join('-');
 const toast=page.locator('.judge-progress-toast');
 const workspace=page.locator('.java-editor-focus-mode');
 const enter=page.getByRole('button',{name:'全屏编辑',exact:true});
 const exit=page.getByRole('button',{name:'退出全屏',exact:true});
 const runButton=page.locator('.java-toolbar-run');
 const output=page.locator('.java-answer > .run-output');
 const input=page.locator(touch?'.cm-content':'textarea.inputarea');
 const phase=async state=>{await page.locator('.judge-progress-toast[data-phase="'+state+'"]').waitFor();};
 const stream=id=>{const response=streams.get(id);assert(response,'missing real local event stream for '+id);return response;};
 const bound=async()=>{
  const box=await toast.boundingBox(),b=await toast.getByRole('button').boundingBox();
  assert(box&&b&&box.width<=272&&box.x>=0&&box.x+box.width+8<=width+1&&box.y+box.height<=760&&b.width>=44&&b.height>=44);
  assert(await toast.evaluate(node=>{
   const r=node.getBoundingClientRect(),p=document.elementFromPoint(r.left+12,r.top+12);
   return p!==node&&!node.contains(p)&&!node.closest('[inert]');
  }),'only the close control may cover pointer targets; toast must be in the live fullscreen branch');
 };
 page.on('pageerror',error=>errors.push(error.message));
 try{
  await page.route('**/api/v1/**',route=>{
   const request=route.request(),p=new URL(request.url()).pathname;
   if(/\/jobs\/progress-(run|grade)-[0-9-]+\/events$/.test(p))return route.continue();
   if(/\/jobs\/progress-(run|grade)-[0-9-]+$/.test(p)){jobReads++;return route.fulfill({status:503,json:{}});}
   if(p.endsWith('/run')&&request.method()==='POST'){
    actions.push('run');runs++;
    return route.fulfill({json:{job_id:run(),status:'queued'}});
   }
   if(p.endsWith('/submit')&&request.method()==='POST'){actions.push('submit');submitted=true;return route.fulfill({json:{}});}
   if(p.endsWith('/cancel')){actions.push('cancel');return route.fulfill({status:409,json:{}});}
   if(p.endsWith('/events')||p.endsWith('/grade-events'))return route.fulfill({status:204});
   return route.fulfill({json:{id,title:'合成判题进度',mode:'lab',status:submitted?'submitted':'working',
    deadline:new Date(Date.now()+1e6).toISOString(),config:{single_session:false,require_fullscreen:false},
    questions:[{id:'q1',type:'java',points:10,prompt:'题目',judge_mode:'stdio',entrypoint:'Main',
     starter_files:[{name:'Main.java',content:'class Main {}'}]}],answers:{},judge_jobs:submitted&&!scored?[{question_id:'q1',job_id:grade}]:[],
    grading:scored?{q1:{status:'graded',score:0,verdict:'wrong_answer'}}:{} }});
  });
  await page.goto(base+'/tests/code_editor_mock.html?attempt=1&realId='+id);
  await enter.click();await workspace.waitFor();await runButton.click();await phase('queued');
  // The acknowledgement renders before the stream may attach. This phase must
  // arrive via the open SSE connection, with no snapshot read.
  for(let i=0;i<60&&!streams.has(run());i++)await new Promise(resolve=>setTimeout(resolve,25));
  stream(run()).write(event({status:'running',kind:'java_run',judge_phase:'preparing'}));await phase('preparing');
  assert.equal(await workspace.locator('.judge-progress-toast').count(),1);
  await toast.getByText('判题任务已接单，正在准备',{exact:true}).waitFor();
  assert(!/%/.test(await toast.innerText()));
  await bound();await page.screenshot({path:path.join(artifactDir,'judge-progress-fullscreen-'+width+'.png'),animations:'disabled'});
  await input.focus();
  assert(await input.evaluate(el=>document.activeElement===el));
  const close=toast.getByRole('button',{name:'关闭判题进度'});
  if(touch)await close.tap();else await close.click();
  assert(await input.evaluate(el=>document.activeElement===el),'pointer dismiss must not steal editor focus');
  await toast.waitFor({state:'hidden'});await exit.click();await enter.click();
  assert.equal(await toast.count(),0,'same run must stay dismissed after entering fullscreen again');
  stream(run()).write(event({status:'running',kind:'java_run',judge_phase:'provider_requested'}));
  await runButton.evaluate(el=>el.dataset.runPhase==='provider_requested').then(async value=>{
   if(!value) await page.locator('.java-toolbar-run[data-run-phase="provider_requested"]').waitFor();
  });
  assert.equal(await toast.count(),0);
  stream(run()).end(event({status:'completed',result:{status:'completed',stdout:'synthetic output'}}));
  await page.locator('.java-toolbar-run[data-run-phase="finished"]').waitFor();
  assert.equal(await toast.count(),0);await exit.click();
  await output.getByText('synthetic output',{exact:true}).waitFor();

  // Chromium’s real native Fullscreen API, initiated by a user activation
  // (not a mocked fullscreenElement property).
  await page.evaluate(()=>{
   const button=document.createElement('button');button.textContent='测试系统全屏';
   button.style.cssText='position:fixed;top:0;left:0;z-index:1002';
   button.onclick=()=>{void document.querySelector('.java-answer').requestFullscreen();button.remove();};
   document.body.append(button);
  });
  await page.getByRole('button',{name:'测试系统全屏'}).click();
  await page.waitForFunction(()=>document.fullscreenElement?.classList.contains('java-answer'));
  await runButton.click();await phase('queued');
  assert(await toast.evaluate(el=>document.fullscreenElement.contains(el)));
  for(let i=0;i<60&&!streams.has(run());i++)await new Promise(resolve=>setTimeout(resolve,25));
  stream(run()).end(event({status:'completed',result:{status:'compile_error',diagnostics:[{message:'合成编译错误'}]}}));
  await phase('failed');assert(!/已收到运行结果|已完成/.test(await toast.innerText()));
  await page.evaluate(()=>document.exitFullscreen());await page.waitForFunction(()=>!document.fullscreenElement);
  await output.getByText('合成编译错误',{exact:true}).waitFor();
  // Browser fullscreenElement becomes null before React handles fullscreenchange.
  // Wait for the visible replacement outside the old fullscreen host before focusing it.
  const returnedToast=page.locator('body > .judge-progress-toast[data-phase="failed"]');
  await returnedToast.waitFor({state:'visible'});
  assert.equal(await toast.count(),1,'exactly one visible failed overlay after the portal returns');
  await returnedToast.getByRole('button',{name:'关闭判题进度'}).press('Enter');
  await toast.waitFor({state:'hidden'});

  await page.getByRole('button',{name:'提交作答',exact:true}).click();
  await page.getByRole('button',{name:'确认提交',exact:true}).click();
  await phase('queued');await toast.getByText('自动判题',{exact:true}).waitFor();
  await bound();
  stream(grade).write(event({status:'running',kind:'judge',judge_phase:'scoring'}));
  await phase('scoring');await toast.getByText('正在处理测试结果',{exact:true}).waitFor();
  scored=true;stream(grade).end(event({status:'completed'}));await phase('finished');
  await toast.getByText('判题已结束，可查看评分结果',{exact:true}).waitFor();
  await page.locator('.grade-feedback').getByText('0 / 10',{exact:true}).waitFor();
  await toast.getByRole('button',{name:'关闭判题进度'}).click();await toast.waitFor({state:'hidden'});
  assert.deepEqual(actions,['run','run','submit']);
  assert.equal(jobReads,0,'the overlay must not poll or re-read the job');
  assert.deepEqual(errors,[]);
  console.log('PASS fullscreen judge progress',width,'app + native, per-run dismissal, focus, compile failure, submit scoring, and no extra job reads');
 }finally{await page.close();}
}

module.exports={judgeProgressFixture,checkJudgeProgressOverlay};
