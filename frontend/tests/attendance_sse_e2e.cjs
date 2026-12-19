'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const frontend=path.resolve(__dirname,'..');
const load=require('node:module').createRequire(path.join(frontend,'package.json'));
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const htmlPath='/__attendance_events.html',entryPath='/__attendance_events.js',entryFile=path.join(frontend,'__attendance_events.js').replaceAll('\\','/');
const entry=[
 "import React from 'react';","import {createRoot} from 'react-dom/client';",
 "import Attendance from '/src/screens/Attendance.tsx';",
 "const cls=location.search.slice(1);",
 "createRoot(document.getElementById('app')).render(React.createElement(Attendance,{classId:cls,manage:cls==='teacher'}));"
].join('\n');
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><main id="app"></main><script type="module" src="'+entryPath+'"></script></html>';
const sessions=new Map();
const now=()=>new Date().toISOString();
function state(cls){
 if(!sessions.has(cls))sessions.set(cls,{listReads:0,detailReads:0,codeReads:0,challenges:0,extra:[],feeds:new Map(),opens:0,closes:0,
 rows:[{id:'alpha',display_name:'Alpha',username:'alpha',student_no:'1',present:false,source:null,updated_at:null,version:1},{id:'bravo',display_name:'Bravo',username:'bravo',student_no:'2',present:false,source:null,updated_at:null,version:1}],
 canSubmit:false,present:false});
 return sessions.get(cls);
}
function activity(cls){
 const s=state(cls);
 return {id:'session',title:'Synthetic attendance',starts_at:new Date(Date.now()-3600000).toISOString(),ends_at:new Date(Date.now()+3600000).toISOString(),code_enabled:true,location_enabled:false,network_enabled:false,version:1,rotation_seconds:7,can_submit:s.canSubmit,present:s.present,source:s.present?'self':null};
}
function data(cls,scope){
 return scope==='detail'?{attendance:activity(cls),items:state(cls).rows,server_time:now()}:{items:[activity(cls)],server_time:now()};
}
function publish(out,kind,value){if(!out.destroyed)out.write('event: '+kind+'\ndata: '+JSON.stringify(value)+'\n\n');}
const code=(digits,version=1)=>({attendance_id:'session',version,code:digits,valid_until:new Date(Date.now()+60000).toISOString(),server_time:now()});
function broadcast(cls,scope,kind,value){
 for(const [out,type] of state(cls).feeds)if(type===scope)publish(out,kind,value);
}
const fixture={name:'attendance-notify-loopback-fixture',resolveId(id){if(id===entryPath||id===entryFile)return entryFile;},load(id){if(id===entryFile)return entry;},configureServer(server){server.middlewares.use((req,res,next)=>{
 const u=new URL(req.url,'http://127.0.0.1');
 if(u.pathname===htmlPath){
  server.transformIndexHtml(htmlPath,html).then(out=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(out);},next);return;
 }
 if(!u.pathname.startsWith('/api/v1/'))return next();
 const m=/^\/api\/v1\/classes\/(teacher|student)\/attendance(?:\/(.*))?$/.exec(u.pathname);
 const json=(v,c=200)=>{res.statusCode=c;res.setHeader('Content-Type','application/json');res.end(JSON.stringify(v));};
 if(!m)return json({error:'unknown synthetic route'},404);
 const [,cls,kind]=m,s=state(cls);
 if(!kind){s.listReads++;return json(data(cls,'list'));}
 if(kind==='session'){s.detailReads++;return json(data(cls,'detail'));}
 if(kind==='session/code'){s.codeReads++;return json({code:'9999',refresh_after_ms:1000});}
 if(kind==='session/challenge'&&req.method==='POST'){
  s.challenges++;s.present=true;return json({present:true});
 }
 if(kind!=='events'){s.extra.push(kind);return json({error:'unexpected write'},404);}
 const id=u.searchParams.get('attendance_id');
 if(id&&cls!=='teacher'){s.extra.push('student private stream');return json({error:'forbidden'},403);}
 const scope=id?'detail':'list';
 s.opens++;s.feeds.set(res,scope);
 res.on('close',()=>{s.feeds.delete(res);s.closes++;});
 res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});res.flushHeaders();
 publish(res,'attendance-'+scope,data(cls,scope));
 if(scope==='detail')publish(res,'attendance-code',code('1234'));
});}};
const sleep=t=>new Promise(r=>setTimeout(r,t));
async function until(cb,why){for(let n=0;n<120;n++){if(await cb())return;await sleep(45);}throw new Error('missing '+why);}
async function scenario(browser,origin,cls){
 const context=await browser.newContext({viewport:{width:cls==='teacher'?1440:390,height:900},serviceWorkers:'block'});const page=await context.newPage(),s=state(cls),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():(errors.push('external request'),r.abort()));
 try{
  await page.clock.install();await page.goto(origin+htmlPath+'?'+cls);
  await until(()=>s.feeds.size===1,'single initial list stream');
  if(cls==='teacher'){
   await page.getByRole('button',{name:'管理',exact:true}).click();
   const pin=page.getByLabel('当前考勤动态码',{exact:true});
   await until(async()=>await pin.textContent()==='1234','initial teacher-only code');
   assert.deepEqual([...s.feeds.values()],['detail']);
   await page.getByRole('switch',{name:'Alpha出勤'}).check();
   s.rows[1]={...s.rows[1],present:true,source:'self',version:2};
   broadcast(cls,'detail','attendance-detail',data(cls,'detail'));
   broadcast(cls,'detail','attendance-code',code('5678'));
   await until(async()=>await pin.textContent()==='5678','rotation delivered by push');
   assert(await page.getByRole('switch',{name:'Alpha出勤'}).isChecked());
   assert.equal(await page.getByRole('switch',{name:'Bravo出勤'}).isChecked(),false);
   await page.getByRole('button',{name:'取消修改'}).click();
   await until(async()=>await page.getByRole('switch',{name:'Bravo出勤'}).isChecked(),'deferred roster after draft');
   assert.equal(await page.getByRole('switch',{name:'Alpha出勤'}).isChecked(),false);
   await page.clock.fastForward(12000);
   assert.deepEqual([s.listReads,s.detailReads,s.codeReads],[1,1,0]);assert.equal(s.opens,2);assert.equal(s.closes,1);
   broadcast(cls,'detail','attendance-unavailable',{status:423,error:'locked'});
   await until(()=>s.feeds.size===0,'revoked stream closed');
   await page.getByRole('button',{name:'重新连接实时考勤'}).waitFor();
   assert.equal(await pin.count(),0);
   await page.clock.fastForward(22000);
   assert.equal(s.opens,2);assert.equal(s.challenges,0);assert.deepEqual([s.listReads,s.detailReads,s.codeReads],[1,1,0]);
   console.log('PASS teacher: single visible stream, pushed code rotation, dirty roster preserved, revoked closes; GET list=1 detail=1 code=0');
  }else{
   await page.getByRole('button',{name:'查看',exact:true}).click();
   assert.equal(await page.getByRole('button',{name:'开始考勤'}).count(),0);
   broadcast(cls,'list','attendance-code',code('1234'));
   s.canSubmit=true;
   broadcast(cls,'list','attendance-list',data(cls,'list'));
   const check=page.getByRole('button',{name:'开始考勤'});
   await check.waitFor();
   assert.equal(await page.getByLabel('当前考勤动态码').count(),0);
   await page.clock.fastForward(12000);
   assert.equal(s.challenges,0);assert.equal(s.listReads,1);assert.equal(s.detailReads,0);assert.equal(s.codeReads,0);
   await check.click();await page.getByRole('heading',{name:'考勤成功，已记录出勤。'}).waitFor();
   assert.equal(s.challenges,1);
   await until(()=>s.listReads===2,'one explicit refresh after check-in success');
   assert.equal(s.opens,1);
   console.log('PASS student: boundary push enables existing user gesture, no roster/code, no periodic GET or automatic challenge');
  }
  assert.deepEqual(s.extra,[]);assert.deepEqual(errors,[]);
 }catch(error){console.error(JSON.stringify({cls,stats:{opens:s.opens,closes:s.closes,list:s.listReads,detail:s.detailReads,roles:[...s.feeds.values()]},pageText:(await page.locator('body').innerText()).slice(0,1000),errors}));throw error;
 }finally{await context.close();}
 await until(()=>s.feeds.size===0,'unmount releases streams');
}
(async()=>{
 const vite=path.join(path.dirname(load.resolve('vite/package.json')),'dist','node','index.js');
 const {createServer}=await import(pathToFileURL(vite).href),react=load('@vitejs/plugin-react');
 const server=await createServer({configFile:false,root:frontend,plugins:[fixture,(react.default||react)()],server:{host:'127.0.0.1',port:30000+Math.floor(Math.random()*20000),strictPort:false,hmr:false}});
 let browser;
 try{
  await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  for(const cls of ['teacher','student'])await scenario(browser,origin,cls);
 }finally{if(browser)await browser.close();await server.close();}
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
