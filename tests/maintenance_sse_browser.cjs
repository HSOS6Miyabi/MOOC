'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'..'),frontend=path.join(root,'frontend');
const load=require('node:module').createRequire(path.join(frontend,'package.json'));
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const entryPath='/__maintenance_fixture.js',entryFile=path.join(frontend,'__maintenance_fixture.js').replaceAll('\\','/');
const entry=[
 "import React from 'react';","import {createRoot} from 'react-dom/client';",
 "import AdminMaintenance from '/src/screens/AdminMaintenance.tsx';",
 "createRoot(document.getElementById('root')).render(React.createElement(AdminMaintenance));"
].join('\n');
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="'+entryPath+'"></script></html>';
function fresh(){return {gets:0,opens:0,closes:0,streams:new Set(),revision:'1',time:'02:00',configured:true};}
const independent=fresh(),main=fresh();
let adminTarget=main;
const sidecar=path.join(root,'deploy','maintenance');
function schedule(s){return {enabled:true,frequency:'daily',time:s.time,timezone:'UTC',weekday:0,revision:s.revision,next_run_at:'2026-12-20T02:00:00Z',last_job_id:null};}
function data(s){return {backups:[],jobs:[],active:[],plan:null,schedule:schedule(s),metrics:{backup_count:0,backup_bytes:0,invalid_count:0,running:0},backup_total:0,job_total:0};}
function send(out,name,value={}){if(!out.destroyed)out.write('event: '+name+'\ndata: '+JSON.stringify(value)+'\n\n');}
function broadcast(s,name,value){for(const r of s.streams)send(r,name,value);}
const fixture={
 name:'maintenance-local-push-fixture',resolveId(id){if(id===entryPath||id===entryFile)return entryFile;},load(id){if(id===entryFile)return entry;},
 configureServer(server){server.middlewares.use((req,res,next)=>{
  const u=new URL(req.url,'http://127.0.0.1');
  const asset={'/standalone':'index.html','/app.js':'app.js','/style.css':'style.css'}[u.pathname];
  if(asset){
   res.setHeader('Content-Type',asset.endsWith('.html')?'text/html; charset=utf-8':asset.endsWith('.js')?'text/javascript; charset=utf-8':'text/css; charset=utf-8');
   res.end(fs.readFileSync(path.join(sidecar,asset)));return;
  }
  if(u.pathname==='/main'){
   server.transformIndexHtml('/main',html).then(out=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(out);},next);return;
  }
  const s=u.pathname.startsWith('/api/v1/admin/maintenance/')?adminTarget:u.pathname.startsWith('/api/')?independent:null;
  if(!s)return next();
  if(u.pathname.endsWith('/state')){
   s.gets++;res.setHeader('Content-Type','application/json');
   res.end(JSON.stringify(s===independent?data(s):{configured:s.configured,connected:s.configured,url:null,...(s.configured?{state:data(s)}:{})}));return;
  }
  if(u.pathname.endsWith('/events')){
   s.opens++;s.streams.add(res);
   res.on('close',()=>{s.streams.delete(res);s.closes++;});
   res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});res.flushHeaders();send(res,'ready');return;
  }
  res.statusCode=404;res.end('Not a synthetic fixture endpoint');
 });}
};
const sleep=t=>new Promise(r=>setTimeout(r,t));
async function until(fn,label){for(let n=0;n<120;n++){if(await fn())return;await sleep(45);}throw new Error('missing '+label);}
async function run(browser,origin,kind,s){
 const ctx=await browser.newContext({viewport:{width:kind==='standalone'?390:1440,height:900},serviceWorkers:'block'});const page=await ctx.newPage();
 const errors=[],outside=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():(outside.push(r.request().url()),r.abort()));
 try{
  await page.clock.install();await page.goto(origin+'/'+kind);
  if(!s.configured){
   await page.getByText('尚未配置主站维护接入',{exact:true}).waitFor();
   await page.clock.fastForward(24000);
   assert.equal(s.opens,0);assert.equal(s.gets,1);
   console.log('PASS unconfigured admin: GET=1, SSE=0');return;
  }
  const field=kind==='standalone'?page.locator('#schedule-time'):page.getByLabel('执行时间',{exact:true});
  await until(async()=>await field.inputValue()==='02:00','initial schedule '+kind);
  await until(()=>s.streams.size===1,'one active SSE '+kind);
  await sleep(260);
  const initialReads=s.gets;assert(initialReads>=1&&initialReads<=2);
  await page.clock.fastForward(24000);
  assert.equal(s.gets,initialReads,'no timed GET while SSE unchanged');
  await field.fill('04:00');
  s.revision='2';s.time='03:00';broadcast(s,'refresh');
  await until(()=>s.gets===initialReads+1,'one real refresh '+kind);
  const conflict=kind==='standalone'?page.locator('#schedule-conflict'):page.getByText('其他管理员已修改计划，请重新加载后再保存。');
  await conflict.waitFor();
  assert.equal(await field.inputValue(),'04:00','keep unsaved schedule on real event');
  assert.equal(s.opens,1);
  if(kind==='main'){
   broadcast(s,'maintenance-unavailable',{status:403});
   await until(()=>s.streams.size===0,'admin access revocation closes');
   assert.equal(await field.count(),0);
   await page.clock.fastForward(12000);
   assert.equal(s.opens,1);
  }
  assert.deepEqual(errors,[]);assert.deepEqual(outside,[]);
  console.log('PASS '+kind+': no timed GET, one push refresh, unsaved schedule intact'+(kind==='main'?', revoked admin closes and clears':''));
 }finally{await ctx.close();}
 await until(()=>s.streams.size===0,'socket cleanup '+kind);
}
(async()=>{
 const vite=path.join(path.dirname(load.resolve('vite/package.json')),'dist','node','index.js');
 const {createServer}=await import(pathToFileURL(vite).href),react=load('@vitejs/plugin-react');
 const server=await createServer({configFile:false,root:frontend,plugins:[fixture,(react.default||react)()],server:{host:'127.0.0.1',port:30000+Math.floor(Math.random()*20000),strictPort:false,hmr:false}});
 let browser;
 try{
  await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  await run(browser,origin,'standalone',independent);
  await run(browser,origin,'main',main);
  adminTarget={...fresh(),configured:false};
  await run(browser,origin,'main',adminTarget);
 }finally{if(browser)await browser.close();await server.close();}
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
