'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createServer}=require('node:http');
const {stripTypeScriptTypes}=require('node:module');
const {setTimeout:delay}=require('node:timers/promises');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const imports=new Map(['accessEvents','attemptGradeEvents'].map(name=>[
 '/'+name+'.js',stripTypeScriptTypes(fs.readFileSync(path.join(__dirname,'../src/lib',name+'.ts'),'utf8')),
]));
const harness=[
 "import {subscribeAccessEvents} from '/accessEvents.js';",
 "import {subscribeAttemptGradeEvents} from '/attemptGradeEvents.js';",
 "const state=window.fixture={access:0,grade:0,errors:0,ended:0,unavailable:0,revoked:0};",
 "const Native=window.EventSource;",
 "window.EventSource=class extends Native {constructor(...args){super(...args);this.addEventListener('error',()=>state.errors++);}};",
 "window.startAccess=()=>{window.stopAccess=subscribeAccessEvents(()=>state.access++,()=>state.ended++);};",
 "window.startGrade=()=>{window.gradeFeed=subscribeAttemptGradeEvents('fixture',()=>state.grade++,()=>state.revoked++,()=>state.unavailable++);};",
].join('\n');

async function main(){
 const streams={access:[],grade:[]};
 const server=createServer((req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1'), pathname=url.pathname;
  const kind=pathname==='/api/v1/access-events'?'access':pathname==='/api/v1/attempts/fixture/updates'?'grade':null;
  if(kind){
   res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});
   res.write(': connected\n\n');streams[kind].push(res);return;
  }
  if(imports.has(pathname)||pathname==='/harness.js'){
   res.writeHead(200,{'content-type':'application/javascript'});res.end(imports.get(pathname)??harness);return;
  }
  if(pathname==='/'){res.writeHead(200,{'content-type':'text/html'});res.end('<!doctype html><script type=module src="/harness.js"></script>');return;}
  res.writeHead(404);res.end();
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 let browser;
 async function until(predicate,label){
  const until=performance.now()+6000;
  while(performance.now()<until){
   if(await predicate())return;
   await delay(20);
  }
  assert.fail(label);
 }
 try{
  const executablePath=process.env.SMARTCOURSE_SSE_CHROMIUM_BIN;
  browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{})});
  const page=await browser.newPage();
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.clock.install();
  await page.goto('http://127.0.0.1:'+server.address().port);
  await until(()=>page.evaluate(()=>!!window.fixture),'harness module did not start');
  const count=key=>page.evaluate(k=>window.fixture[k],key);
  async function connected(kind,n){
   await until(()=>streams[kind].length>=n,kind+' native socket '+n+' did not connect');
   assert.equal(streams[kind].length,n,'unexpected duplicate connection');
   return streams[kind][n-1];
  }
  async function event(stream,name,key,n){
   stream.write('event: '+name+'\ndata: {}\n\n');
   await until(async()=>(await count(key))===n,name+' was not handled by native Chromium EventSource');
  }
  async function drop(stream){
   const before=await count('errors');stream.end();
   await until(async()=>(await count('errors'))===before+1,'native SSE disconnect was not observed');
  }

  await page.evaluate(()=>window.startAccess());
  const access=[350,1000,2500,5000,8000];
  for(let i=0;i<=access.length;i++){
   const stream=await connected('access',i+1);
   await event(stream,'permissions','access',i+1);await drop(stream);
   if(i<access.length)await page.clock.runFor(access[i]);
  }
  await page.clock.runFor(60000);
  assert.equal(streams.access.length,6,'rapid access flaps must not create unbounded sockets');
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  const restored=await connected('access',7);
  await event(restored,'permissions','access',7);
  await event(restored,'session','ended',1);
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));await page.clock.runFor(60000);
  assert.equal(streams.access.length,7,'access revoke must be terminal');

  await page.evaluate(()=>window.startGrade());
  let stream=await connected('grade',1);
  await event(stream,'attempt','grade',1);
  await page.clock.runFor(31000);await drop(stream);await page.clock.runFor(350);
  stream=await connected('grade',2);await event(stream,'attempt','grade',2);
  await page.clock.runFor(31000);await drop(stream);await page.clock.runFor(350);
  stream=await connected('grade',3);await event(stream,'attempt','grade',3);
  await drop(stream);await page.clock.runFor(1000);
  stream=await connected('grade',4);await event(stream,'attempt','grade',4);
  await drop(stream);await page.clock.runFor(2500);
  stream=await connected('grade',5);await event(stream,'attempt','grade',5);
  await drop(stream);
  await until(async()=>(await count('unavailable'))===1,'grade exhaustion not reported');
  await page.clock.runFor(60000);assert.equal(streams.grade.length,5);
  assert.equal(await page.evaluate(()=>window.gradeFeed.reconnect()),true);
  stream=await connected('grade',6);await event(stream,'attempt','grade',6);
  await event(stream,'revoked','revoked',1);
  assert.equal(await page.evaluate(()=>window.gradeFeed.reconnect()),false);
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));await page.clock.runFor(60000);
  assert.equal(streams.grade.length,6,'grade revoke must be terminal');
  assert.deepEqual(errors,[]);
  console.log('Native Chromium EventSource: bounded flaps, stable budget reset, online/manual recovery, and no reconnect after revocation.');
 }finally{
  if(browser)await browser.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
 }
}
main().then(()=>require('./session_lifecycle_e2e.cjs').main()).catch(error=>{console.error(error);process.exitCode=1;});
