'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const root=path.resolve(__dirname,'..'),entry='/__sc_quality_fixture.jsx';
const host='/__sc_quality_fixture',job='17ad8d0d-5f09-46f7-8031-851a92aa4b00';
const fixture=`import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import QualityReview from '/src/components/QualityReview.tsx'; import '/src/style.css';
const query=new QueryClient();createRoot(document.getElementById('root')).render(<QueryClientProvider client={query}><QualityReview attemptId="synthetic" questionId="q1"/></QueryClientProvider>);
`;
function state(){return {held:null,heldReady:null,holdPromise:null,heldDisconnected:false,reads:[],cuts:[],post:0,next503:true,phase:'idle',stream:null,outcome:'completed',recvd:[]};}
let scenario=state();
const qualityText=page=>page.locator(".quality-review").innerText();
const dial=(res,status,body)=>{res.statusCode=status;res.setHeader('content-type','application/json');res.end(JSON.stringify(body));};
const event=(stream,status)=>stream.write('event: job\ndata: '+JSON.stringify({id:job,status})+'\n\n');
const report={id:'fixed-report',created_at:'2026-12-22T00:00:00Z',report:{score:87,model:'fixture-no-network',model_calls:1,call_limit:3,
 dimensions:[{name:'代码正确性',max:45},{name:'代码逻辑',max:40},{name:'代码风格',max:15}],
 rounds:[{score:87,scores:[40,34,13],comment:'合成审阅意见保留。',reasoning:''}]}};
const plugin={name:'quality-fixture',resolveId(id){if(id===entry)return root+entry;},load(id){if(id===root+entry)return fixture;},
 configureServer(server){server.middlewares.use((req,res,next)=>{
  const url=new URL(req.url,'http://127.0.0.1'); const p=url.pathname;
  if(p===host){server.transformIndexHtml(host,'<!doctype html><html lang="zh"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="'+entry+'"></script></body></html>').then(body=>{res.end(body);},next);return;}
  if(p==='/api/v1/attempts/synthetic/quality'&&req.method==='GET'){
   scenario.reads.push(scenario.phase);
   if(scenario.next503){scenario.next503=false;return dial(res,503,{error:'审阅状态暂时不可用'});}
   if((scenario.phase==='queued'||scenario.phase==='running') && scenario.reads.filter(x=>x==='queued'||x==='running').length===2){
    const previous={jobs:[{id:job,status:'running'}],reports:[],max_calls_cap:3,reasoning_efforts:[]};
    scenario.held={res,previous};res.once('close',()=>{scenario.heldDisconnected=!res.writableEnded;});
    scenario.heldReady();return;
   }
   const jobs=scenario.phase==='idle'?[]:[{id:job,status:scenario.phase,...(scenario.phase==='failed'?{error:'合成审阅任务失败'}:{})}];
   return dial(res,200,{jobs,reports:scenario.phase==='completed'?[report]:[],max_calls_cap:3,reasoning_efforts:[]});
  }
  if(p==='/api/v1/attempts/synthetic/quality'&&req.method==='POST'){
   let buf='';req.on('data',c=>buf+=c).on('end',()=>{
    scenario.post++;scenario.recvd.push(JSON.parse(buf));scenario.phase=scenario.outcome==='immediate'?'completed':'queued';dial(res,200,{job_id:job});
   });return;
  }
  if(p==='/api/v1/jobs/'+job+'/events'){
   scenario.cuts.push('connected');res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
   event(res,scenario.phase);scenario.stream=res;
   if(!['controlled','race'].includes(scenario.outcome)){scenario.phase=scenario.outcome;event(res,scenario.phase);res.end();}
   return;
  }
  if(p.startsWith('/api/'))return dial(res,404,{error:'unknown fixture API'});
  next();
 });}};
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const cache=fs.mkdtempSync(path.join(os.tmpdir(),'sc-quality-actual-sse-cache-'));
 const vite=await createServer({root,configFile:false,cacheDir:cache,plugins:[plugin,react()],optimizeDeps:{include:['react','react-dom/client','react/jsx-runtime','@tanstack/react-query','lucide-react','clsx','tailwind-merge']},server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[root,fs.realpathSync(path.join(root,'node_modules'))]}}});
 let browser;
 try{
  await vite.listen();const base='http://127.0.0.1:'+vite.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  scenario=state();scenario.outcome='race';
  scenario.holdPromise=new Promise(resolve=>{scenario.heldReady=resolve;});
  const page=await browser.newPage({viewport:{width:1440,height:850},serviceWorkers:'block'});
  page.setDefaultTimeout(6500);
  await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  const ordered=[];
  let onTerminal;
  const terminal=new Promise(resolve=>{onTerminal=resolve;});
  cdp.on('Network.eventSourceMessageReceived',event=>{
   if(event.eventName!=='job')return;
   const status=JSON.parse(event.data).status;
   ordered.push(status);
   if(status==='completed')onTerminal();
  });
  const bounded=(promise,name)=>Promise.race([promise,new Promise((_,reject)=>{const id=setTimeout(()=>reject(Error(name)),6500);id.unref();})]);
  try{
   await page.goto(base+host);
   const quality=page.locator('.quality-review');
   await quality.getByRole('button',{name:'代码质量审阅',exact:true}).click();
   await quality.getByRole('alert').filter({hasText:'审阅状态暂时不可用'}).waitFor();
   await quality.getByRole('button',{name:'重新读取审阅状态'}).click();
   await page.waitForFunction(()=>!document.querySelector('.quality-review select')?.disabled);
   await quality.getByRole('button',{name:'提交后台审阅'}).click();
   await bounded(scenario.holdPromise,'second historical GET never started');
   await quality.getByText('等待审阅',{exact:true}).waitFor();
   assert(scenario.stream);
   scenario.phase='running';event(scenario.stream,'running');
   await quality.getByText('正在审阅',{exact:true}).waitFor();
   scenario.phase='completed';event(scenario.stream,'completed');scenario.stream.end();
   await bounded(terminal,'Browser did not receive native SSE terminal');
   // Synchronize browser task processing before releasing the already captured stale response.
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   await quality.locator('.review-report').first().waitFor({state:'visible'});
   assert(scenario.heldDisconnected||scenario.held.res.destroyed,'pre-completion GET must be superseded');
   assert.deepEqual(scenario.reads,['idle','idle','queued','queued','completed'],'only one fresh read after the terminal event');
   await quality.locator('.review-report summary').click();
   await quality.getByText('合成审阅意见保留。',{exact:true}).waitFor();
   assert.deepEqual(ordered,['queued','running','completed']);
   assert.equal(scenario.post,1);
   console.log(JSON.stringify({mode:'terminal-review-fresh-history',ordered,readPhases:scenario.reads,
    cancelledOld:scenario.heldDisconnected,reportCount:await quality.locator('.review-report').count(),post:scenario.post}));
  }finally{scenario.held?.res.end();scenario.stream?.end();await cdp.detach().catch(()=>{});await page.close();}
 } finally{
  await browser?.close();await vite.close();fs.rmSync(cache,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
