'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const frontend=path.resolve(__dirname,'..'),load=require('node:module').createRequire(path.join(frontend,'package.json'));
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const htmlPath='/__asset_readiness.html',entryPath='/__asset_readiness.js',entryFile=path.join(frontend,'__asset_readiness.js').replaceAll('\\','/');
const html='<!doctype html><html><meta charset="utf-8"><button id="retry">Retry</button><button id="cancel">Cancel</button><script type="module" src="'+entryPath+'"></script></html>';
const entry=[
 "import {request} from '/src/lib/api.ts';",
 "import {waitForAssetReady,watchDraftAsset} from '/src/lib/draftAsset.ts';",
 "import {readyVideoSource} from '/src/lib/videoSource.ts';",
 "import {optimizeUploadedVideo} from '/src/lib/videoUploadOptimization.ts';",
 "const mode=location.search.slice(1),p=window.probe={values:[],result:null,error:null};",
 "const asset={id:mode,state:'processing',metadata:{codec:'synthetic'},size:10};",
 "const read=(id,signal)=>request('/assets/'+id+'/metadata','GET',undefined,signal);",
 "const controller=new AbortController();const accept=value=>{p.result=value.state;};",
 "const fail=e=>{p.error={name:e.name,status:e.status??null};};",
 "const waiting=()=>waitForAssetReady(asset,controller.signal).then(accept,fail);",
 "document.getElementById('cancel').onclick=()=>controller.abort();",
 "document.getElementById('retry').onclick=()=>{p.error=null;void waiting();};",
 "if(mode==='draft'){watchDraftAsset(mode,read,v=>p.values.push(v.state),fail);}",
 "else if(mode==='video-cached'){readyVideoSource({current:asset},()=>{throw Error('duplicate upload')},a=>read(a.id,controller.signal),()=>{throw Error('duplicate stream')}).then(accept,fail);}",
 "else if(mode==='optimizer'){optimizeUploadedVideo(asset,200,undefined,controller.signal).then(accept,fail);}",
 "else void waiting();"
].join('\n');
const cache=new Map();
function state(id){
 if(!cache.has(id))cache.set(id,{id,reads:0,opens:0,closed:0,encoders:0,state:id==='video-cached'?'ready':'processing',streams:new Set()});
 return cache.get(id);
}
function send(res,name,value){if(!res.destroyed)res.write('event: '+name+'\ndata: '+JSON.stringify(value)+'\n\n');}
const fixture={name:'asset-readiness-event-fixture',resolveId(id){if(id===entryPath||id===entryFile)return entryFile;},load(id){if(id===entryFile)return entry;},configureServer(server){server.middlewares.use((req,res,next)=>{
 const u=new URL(req.url,'http://127.0.0.1');
 if(u.pathname===htmlPath){
  server.transformIndexHtml(htmlPath,html).then(body=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(body);},next);return;
 }
 if(!u.pathname.startsWith('/api/v1/'))return next();
 function json(v,status=200){res.statusCode=status;res.setHeader('Content-Type','application/json');res.end(JSON.stringify(v));}
 if(u.pathname==='/api/v1/media/encoders'){state('optimizer').encoders++;return json({workers:[]});}
 const m=/^\/api\/v1\/assets\/(draft|cancel|denied|video-cached|optimizer)\/metadata(\/events)?$/.exec(u.pathname);
 if(!m)return json({error:'unknown synthetic URI'},404);
 const s=state(m[1]);
 if(!m[2]){s.reads++;return json({id:s.id,state:s.state,size:10,metadata:{codec:'synthetic'}});}
 s.opens++;s.streams.add(res);res.on('close',()=>{s.streams.delete(res);s.closed++;});
 res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});res.flushHeaders();
 if(s.id==='denied'&&s.opens===1){send(res,'error',{status:403,error:'synthetic denial'});return;}
 send(res,'job',{id:s.id,status:s.state==='ready'?'completed':'running'});
});}};
const sleep=t=>new Promise(r=>setTimeout(r,t));
async function until(cb,label){for(let n=0;n<125;n++){if(await cb())return;await sleep(45);}throw new Error('missing '+label);}
async function scenario(browser,origin,id){
 const ctx=await browser.newContext({serviceWorkers:'block'}),page=await ctx.newPage(),s=state(id),outside=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():(outside.push(r.request().url()),r.abort()));
 try{
  await page.clock.install();await page.goto(origin+htmlPath+'?'+id);
  if(id==='video-cached'){
   await page.waitForFunction(()=>window.probe?.result==='ready');
   assert.equal(s.reads,1);assert.equal(s.opens,0);
  }else if(id==='denied'){
   await page.waitForFunction(()=>window.probe?.error?.status===403);
   await until(()=>s.streams.size===0,'denied stream closes');
   assert.equal(s.reads,0);assert.equal(s.opens,1);
   await page.clock.fastForward(16000);assert.equal(s.opens,1);
   s.state='ready';await page.getByRole('button',{name:'Retry'}).click();
   await page.waitForFunction(()=>window.probe?.result==='ready');
   assert.equal(s.reads,1);assert.equal(s.opens,2);
  }else{
   await until(()=>s.streams.size===1,'one active stream');
   if(id==='draft')await page.waitForFunction(()=>window.probe?.values[0]==='processing');
   const before=id==='draft'?1:0;assert.equal(s.reads,before);
   await page.clock.fastForward(16000);
   assert.equal(s.reads,before);assert.equal(s.opens,1);
   if(id==='cancel'){
    await page.getByRole('button',{name:'Cancel'}).click();
    await page.waitForFunction(()=>window.probe?.error?.name==='AbortError');
    assert.equal(s.reads,0);
   }else{
    s.state='ready';for(const res of s.streams)send(res,'job',{id,status:'completed'});
    if(id==='draft')await page.waitForFunction(()=>window.probe?.values.join(',')==='processing,ready');
    else{await page.waitForFunction(()=>window.probe?.result==='ready');assert.equal(s.encoders,1);}
    assert.equal(s.reads,before+1);
   }
  }
  await until(()=>s.streams.size===0,'stream cleanup '+id);
  assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);
  console.log('PASS '+id+' metadata GET='+s.reads+' SSE='+s.opens+' active='+s.streams.size);
 }finally{await ctx.close();}
}
(async()=>{
 const vite=path.join(path.dirname(load.resolve('vite/package.json')),'dist','node','index.js');
 const {createServer}=await import(pathToFileURL(vite).href);
 const server=await createServer({root:frontend,configFile:false,plugins:[fixture],server:{host:'127.0.0.1',port:30000+Math.floor(Math.random()*20000),strictPort:false,hmr:false}});
 let browser;
 try{
  await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  for(const id of ['draft','cancel','denied','video-cached','optimizer'])await scenario(browser,origin,id);
 }finally{if(browser)await browser.close();await server.close();}
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
