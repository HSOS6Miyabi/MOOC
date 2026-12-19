'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const frontend=path.resolve(__dirname,'..');
const load=require('node:module').createRequire(path.join(frontend,'package.json'));
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const pagePath='/__job_sse_fixture.html',entryPath='/__job_sse_fixture.js';
const entryFile=path.join(frontend,'__job_sse_fixture.js').replaceAll('\\','/');
const stats=new Map();
const entry=[
 "import {connectJobEvents,watchJobStatus,waitForJobEvents} from '/src/lib/jobStatus.ts';",
 "const mode=new URLSearchParams(location.search).get('case'),endpoint='/jobs/'+mode+'?ticket=fake%2Bticket';",
 "const p=window.jobProbe={values:[],result:null,error:null};",
 "const onValue=j=>p.values.push([j.status,j.progress]);",
 "const onError=e=>{p.error={name:e.name,message:e.message,status:e.status??null};};",
 "const ctl=new AbortController(); p.abort=()=>ctl.abort();",
 "if(mode==='quiet'){p.stop=watchJobStatus({connect:(job,error)=>connectJobEvents(endpoint,job,error),",
 "read:()=>Promise.reject(new Error('quiet fixture unexpectedly performed a GET')),streamTimeoutMs:250,timeoutMs:5000,",
 "onValue:j=>{onValue(j);if(j.status==='completed')p.result=j;},onUnavailable:onError});}",
 "else{waitForJobEvents(endpoint,{signal:ctl.signal,onValue,timeoutMs:20000}).then(j=>{p.result=j;},onError);}"
].join('\n');
const html='<!doctype html><html><head><meta charset="utf-8"><title>Local SSE fixture</title></head><body><script type="module" src="'+entryPath+'"></script></body></html>';
const fixture={name:'smartcourse-local-job-sse-fixture',resolveId(id){if(id===entryPath||id===entryFile)return entryFile;},
 load(id){if(id===entryFile)return entry;},
 configureServer(server){server.middlewares.use((req,res,next)=>{
  const url=new URL(req.url,'http://127.0.0.1');
  if(url.pathname===pagePath){
   server.transformIndexHtml(pagePath,html).then(body=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(body);},next);
   return;
  }
  const match=/^\/api\/v1\/jobs\/(retry|quiet|exhaust|cancel|locked)(\/events)?$/.exec(url.pathname);
  if(!match)return next();
  const [,mode,isStream]=match;
  const state=stats.get(mode)||{streams:0,gets:0,active:0,closed:0,queries:[]};stats.set(mode,state);
  state.queries.push([!!isStream,url.search]);
  if(!isStream){
   state.gets++;
   res.setHeader('Content-Type','application/json');res.end(JSON.stringify({status:'completed',progress:1,via:'single-recovery'}));return;
  }
  state.streams++;
  if(mode==='exhaust'){
   res.statusCode=503;res.end('synthetic unavailable');return;
  }
  state.active++;
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'});
  res.flushHeaders();
  const timers=[];
  res.on('close',()=>{
   state.active--;state.closed++;
   for(const timer of timers){clearTimeout(timer);clearInterval(timer);}
  });
  const write=(j,type='job')=>{if(!res.destroyed)res.write('event: '+type+'\ndata: '+JSON.stringify(j)+'\n\n');};
  if(mode==='locked'){
   write({error:'安全考试期间任务状态推送已停止'},'error');return;
  }
  write({status:'running',progress:0,execution_ms:state.streams*500});
  if(mode==='cancel')return;
  if(mode==='quiet'){
   timers.push(setInterval(()=>{if(!res.destroyed)res.write(': keep-alive\n\n');},60));
   timers.push(setTimeout(()=>write({status:'completed',progress:1,via:'healthy-sse'}),1000));return;
  }
  if(state.streams===1){
   timers.push(setTimeout(()=>write({status:'running',progress:0,execution_ms:9999}),35));
   timers.push(setTimeout(()=>res.destroy(),90));
  }else{
   timers.push(setTimeout(()=>write({status:'running',progress:.5,execution_ms:10000}),35));
   timers.push(setTimeout(()=>write({status:'completed',progress:1,via:'reconnected-sse'}),90));
  }
 });}};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(cb,why){for(let i=0;i<120;i++){if(cb())return;await sleep(40);}throw new Error('missing '+why);}
async function run(browser,base,mode){
 const ctx=await browser.newContext({serviceWorkers:'block'});const page=await ctx.newPage();const external=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():(external.push(r.request().url()),r.abort()));
  await page.goto(base+pagePath+'?case='+mode);
  if(mode==='quiet'||mode==='cancel'){
   await page.waitForFunction(()=>window.jobProbe?.values.length===1);
   if(mode==='quiet'){
    await sleep(420);
    assert.equal(stats.get(mode).streams,1);assert.equal(stats.get(mode).gets,0);
    assert.deepEqual(await page.evaluate(()=>window.jobProbe.values),[['running',0]]);
   }else await page.evaluate(()=>window.jobProbe.abort());
  }
  await page.waitForFunction(()=>!!(window.jobProbe?.result||window.jobProbe?.error),{},{timeout:24000});
  const out=await page.evaluate(()=>({values:window.jobProbe.values,result:window.jobProbe.result,error:window.jobProbe.error}));
  await until(()=>stats.get(mode)?.active===0,mode+' closed HTTP stream');
  const s=stats.get(mode);
  if(mode==='retry'){
   assert.deepEqual(out.values,[['running',0],['running',.5],['completed',1]]);
   assert.equal(out.result.via,'reconnected-sse');assert.equal(s.streams,2);assert.equal(s.gets,0);assert.equal(s.closed,2);
  }else if(mode==='quiet'){
   assert.deepEqual(out.values,[['running',0],['completed',1]]);
   assert.equal(out.result.via,'healthy-sse');assert.equal(s.streams,1);assert.equal(s.gets,0);assert.equal(s.closed,1);
  }else if(mode==='exhaust'){
   assert.deepEqual(out.values,[['completed',1]]);
   assert.equal(out.result.via,'single-recovery');assert.equal(s.streams,6);assert.equal(s.gets,1);
  }else if(mode==='cancel'){
   assert.equal(out.error.name,'AbortError');assert.equal(s.streams,1);assert.equal(s.gets,0);assert.equal(s.closed,1);
  }else{
   assert.equal(out.error.status,423);assert.equal(s.streams,1);assert.equal(s.gets,0);assert.equal(s.closed,1);
  }
  await sleep(320);
  assert.deepEqual(stats.get(mode).queries,Array.from({length:s.streams},()=>[true,'?ticket=fake%2Bticket']).concat(s.gets?[[false,'?ticket=fake%2Bticket']]:[]));
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log('PASS '+mode+' SSE='+s.streams+' recoveryGET='+s.gets+' active='+s.active);
 }finally{await ctx.close();}
}
(async()=>{
 const vite=path.join(path.dirname(load.resolve('vite/package.json')),'dist','node','index.js');
 const {createServer}=await import(pathToFileURL(vite).href);
 const server=await createServer({configFile:false,root:frontend,plugins:[fixture],server:{host:'127.0.0.1',port:0,strictPort:true,hmr:false}});
 let browser;
 try{
  await server.listen();
  const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  for(const mode of ['retry','quiet','cancel','locked','exhaust'])await run(browser,origin,mode);
 }finally{if(browser)await browser.close();await server.close();}
})().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
