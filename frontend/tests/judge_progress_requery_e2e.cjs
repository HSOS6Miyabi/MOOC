'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const id='overlay-requery',job='synthetic-requery-grade';
const endpoint='/api/v1/attempts/'+id+'/jobs/'+job,streamPath=endpoint+'/events',teacherEndpoint='/api/v1/jobs/'+job,teacherStream=teacherEndpoint+'/events';
const event=value=>'event: job\ndata: '+JSON.stringify(value)+'\n\n';
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const root=path.resolve(__dirname,'..'),deps=fs.realpathSync(path.join(root,'node_modules')),cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-grade-requery-'));
 const port=await new Promise((resolve,reject)=>{const s=net.createServer();s.on('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});
 let current,connections=0,broken=false,reads=0;
 const mock={name:'local-grade-requery',configureServer(server){server.middlewares.use((req,res,next)=>{
  if(req.url!==streamPath&&req.url!==teacherStream)return next();connections++;
  if(broken){res.writeHead(503);return res.end();}
  current=res;res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});res.write(event({status:'running',kind:'judge',judge_phase:'preparing'}));
 });}};
 const vite=await createServer({configFile:false,root,cacheDir,plugins:[mock,react()],optimizeDeps:{entries:['tests/code_editor_mock.html','tests/judge_progress_requery_fixture.html']},server:{host:'127.0.0.1',port,strictPort:true,hmr:false,fs:{allow:[root,deps]}}});
 let browser;
 try{
  await vite.listen();const origin='http://127.0.0.1:'+port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server']});
  const ctx=await browser.newContext({viewport:{width:390,height:760},isMobile:true,hasTouch:true,serviceWorkers:'block'}),page=await ctx.newPage(),unexpected=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  try{
   await page.route('**/*',r=>{
    const req=r.request(),u=new URL(req.url()),p=u.pathname;
    if(u.origin!==origin){unexpected.push('off-origin');return r.abort();}
    if(!p.startsWith('/api/'))return r.continue();
    if(p===streamPath)return r.continue();
    if(p===endpoint){reads++;return r.fulfill({status:503,json:{error:'合成状态读取暂不可用'}});}
    if(p.endsWith('/grade-events')||p.endsWith('/events'))return r.fulfill({status:204});
    if(req.method()!=='GET'){unexpected.push(req.method()+p);return r.abort();}
    return r.fulfill({json:{id,title:'合成判题状态重查',mode:'lab',status:'submitted',deadline:new Date(Date.now()+1e6).toISOString(),config:{single_session:false,require_fullscreen:false},
     questions:[{id:'q1',type:'java',points:10,prompt:'题目',judge_mode:'stdio',entrypoint:'Main',starter_files:[{name:'Main.java',content:'class Main {}'}]}],answers:{},judge_jobs:[{question_id:'q1',job_id:job}],grading:{}}});
   });
   await page.goto(origin+'/tests/code_editor_mock.html?attempt=1&realId='+id);
   const toast=page.locator('.judge-progress-toast'),inline=page.locator('.judge-task');
   await toast.getByText('判题任务已接单，正在准备',{exact:true}).waitFor();
   assert.equal(connections,1);assert.equal(reads,0);
   await toast.getByRole('button',{name:'关闭判题进度'}).click();await toast.waitFor({state:'hidden'});
   broken=true;current.end();
   const retry=inline.getByRole('button',{name:'重新查询判题状态'});
   await retry.waitFor({timeout:30000});
   assert.equal(reads,1,'real dropped stream performs only one recovery GET');assert.equal(await toast.count(),0,'same dismissed job stays closed while connection is unavailable');
   broken=false;const before=connections;await retry.click();
   await inline.getByText('自动判题：判题任务已接单，正在准备',{exact:true}).waitFor();
   assert.equal(connections,before+1);assert.equal(await toast.count(),0,'reconnecting the same dismissed automatic judge job must not reopen the toast');
   current.write(event({status:'running',kind:'judge',judge_phase:'scoring'}));await inline.getByText('自动判题：正在处理测试结果',{exact:true}).waitFor();
   assert.equal(await toast.count(),0);assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
   console.log('PASS same dismissed synthetic job stays closed through interrupted stream, explicit status requery, and new phase; actual retry request count unchanged');
  }finally{await ctx.close();}
  const teacher=await browser.newContext({viewport:{width:1440,height:760},serviceWorkers:'block'}),teacherPage=await teacher.newPage(),writes=[],unexpectedTeacher=[];
  try{
   await teacherPage.route('**/*',r=>{
    const req=r.request(),u=new URL(req.url()),p=u.pathname;
    if(u.origin!==origin){unexpectedTeacher.push('off-origin');return r.abort();}
    if(!p.startsWith('/api/'))return r.continue();
    if(p===teacherStream)return r.continue();
    if(p===teacherEndpoint+'/retry'&&req.method()==='POST'){writes.push(p);return r.fulfill({json:{}});}
    unexpectedTeacher.push(req.method()+p);return r.abort();
   });
   await teacherPage.goto(origin+'/tests/judge_progress_requery_fixture.html');
   const toast=teacherPage.locator('.judge-progress-toast'),task=teacherPage.locator('.judge-task');
   await toast.getByText('判题任务已接单，正在准备',{exact:true}).waitFor();
   await toast.getByRole('button',{name:'关闭判题进度'}).click();await toast.waitFor({state:'hidden'});
   current.end(event({status:'failed',kind:'judge'}));const retry=task.getByRole('button',{name:'重试判题',exact:true});await retry.waitFor();
   assert.equal(await toast.count(),0,'dismissal survives actual terminal phase');
   const before=connections;await retry.click();
   await toast.getByText('判题任务已接单，正在准备',{exact:true}).waitFor();
   assert.equal(connections,before+1);assert.deepEqual(writes,[teacherEndpoint+'/retry']);assert.deepEqual(unexpectedTeacher,[]);
   console.log('PASS successful synthetic new execution with the same job ID reopens progress exactly once; terminal old execution stayed dismissed');
  }finally{await teacher.close();}
 }finally{current?.end();await browser?.close();await vite.close();if(path.dirname(cacheDir)===os.tmpdir()&&path.basename(cacheDir).startsWith('sc-grade-requery-'))fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
