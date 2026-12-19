'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const widgetSource=`
import React from 'react';
import {createRoot} from 'react-dom/client';
import VideoUpload from '/src/components/VideoUpload';
import {optimizeUploadedVideo} from '/src/lib/videoUploadOptimization';
const optimizeProgress=[];
const optimizePhases=[];
window.probe={optimizeProgress,optimizePhases,done:null,error:null,chosen:null,
 startAuto(){void optimizeUploadedVideo({id:'source',state:'ready',size:300,media_type:'video/mp4',url:'/api/v1/assets/source',metadata:{codec:'h264'}},1000,
 p=>optimizeProgress.push(p),undefined,p=>optimizePhases.push(p)).then(v=>window.probe.done=v).catch(e=>window.probe.error=e.message);}};
createRoot(document.querySelector('#root')).render(React.createElement(VideoUpload,{onAsset:asset=>window.probe.chosen=asset,onBusy(){}}));
`;
const html=`<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/__video_sse_fixture.tsx"></script></html>`;
const frame=value=>'event: job\ndata: '+JSON.stringify(value)+'\n\n';
const source={id:'source',state:'ready',size:300,media_type:'video/mp4',metadata:{codec:'h264'},url:'/api/v1/assets/source'};
const output={id:'output',state:'ready',size:120,media_type:'video/mp4',metadata:{codec:'h265'},url:'/api/v1/assets/output'};

(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const root=path.resolve(__dirname,'..'),dependencies=fs.realpathSync(path.join(root,'node_modules'));
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-video-sse-'));
 const streams=new Map(),closed=new Set();
 let issued=0,jobReads=0,cancelled=0,uploadPosts=0;
 let releaseCancel;
 const cancellation=new Promise(resolve=>{releaseCancel=resolve;});
 const modulePath=path.join(root,'tests','__video_sse_fixture.tsx');
 const virtual={
  name:'video-upload-browser-sse-fixture',
  resolveId(id){if(id==='/__video_sse_fixture.tsx')return modulePath;},
  load(id){if(id.split('?')[0].replaceAll(path.sep,'/')===modulePath.replaceAll(path.sep,'/'))return widgetSource;},
  configureServer(server){
   server.middlewares.use(async(req,res,next)=>{
    const pathname=new URL(req.url,'http://127.0.0.1').pathname,method=req.method;
    const send=(body,code=200)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(body));};
    if(pathname==='/__video_sse_fixture.html'){
     res.writeHead(200,{'Content-Type':'text/html'});
     res.end(await server.transformIndexHtml(pathname,html));return;
    }
    if(!pathname.startsWith('/api/v1/'))return next();
    if(method==='POST')req.resume();
    if(pathname==='/api/v1/me')return send({upload_max_mib:2});
    if(pathname==='/api/v1/media/encoders')return send({workers:[{capabilities:{encoders:['libx265']}}]});
    if(pathname==='/api/v1/storage/uploads'&&method==='POST')return send({mode:'proxy'});
    if(pathname==='/api/v1/assets'&&method==='POST'){uploadPosts++;return send(source);}
    if(pathname==='/api/v1/assets/source/metadata')return send(source);
    if(pathname==='/api/v1/assets/output/metadata')return send(output);
    if(pathname==='/api/v1/assets/source/encode'&&method==='POST')return send({job_id:'encode-'+(++issued),asset_id:'output'});
    const job=pathname.match(/^\/api\/v1\/jobs\/(encode-\d+)(?:\/(events|cancel))?$/);
    if(!job)return send({},404);
    const [,id,action]=job;
    if(action==='events'&&method==='GET'){
     assert.match(req.headers.accept||'',/text\/event-stream/);
     streams.set(id,res);res.on('close',()=>{closed.add(id);streams.delete(id);});
     res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
     res.write(frame({status:'queued',progress:0}));return;
    }
    if(action==='cancel'&&method==='POST'){cancelled++;await cancellation;return send({status:'cancelled'});}
    jobReads++;
    return send({status:'running',progress:.3});
   });
  },
 };
 const vite=await createServer({configFile:false,root,cacheDir,plugins:[virtual,react()],
  server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[root,dependencies]}}});
 let browser;
 try{
  await vite.listen();const base='http://127.0.0.1:'+vite.httpServer.address().port;
  browser=await chromium.launch({headless:true,...(process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE?
   {executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE}:{})});
  const page=await browser.newPage({viewport:{width:390,height:760},isMobile:true,hasTouch:true});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  await page.goto(base+'/__video_sse_fixture.html');
  await page.waitForFunction(()=>!!window.probe);
  const stream=async id=>{
   const limit=Date.now()+10000;
   while(!streams.get(id)&&Date.now()<limit)await new Promise(r=>setTimeout(r,30));
   assert(streams.get(id),'expected active browser SSE: '+id);
   return streams.get(id);
  };
  await page.evaluate(()=>window.probe.startAuto());
  const automatic=await stream('encode-1');
  automatic.write(frame({status:'running',progress:.4}));
  await page.waitForFunction(()=>window.probe.optimizeProgress.includes(40));
  automatic.end(frame({status:'completed',progress:1}));
  await page.waitForFunction(()=>window.probe.done?.id==='output');
  assert.deepEqual(await page.evaluate(()=>window.probe.optimizePhases),['compressing']);
  assert.deepEqual(await page.evaluate(()=>window.probe.optimizeProgress),[0,0,40,99,100]);

  const video=page.locator('.video-upload');
  // Synthetic bytes exercise proxy upload and encoding status; decoding is not under test.
  await video.locator('input[type=file]').setInputFiles({name:'synthetic.mp4',mimeType:'video/mp4',buffer:Buffer.alloc(300,1)});
  const trial=video.getByRole('button',{name:'试编码前 10 秒'});
  await trial.click();
  const manual=await stream('encode-2');
  manual.write(frame({status:'running',progress:.37,log:'synthetic encoder log'}));
  await video.getByText(/服务器正在试编码前 10 秒 · 37%/).waitFor();
  await video.getByText('服务器编码日志',{exact:true}).click();
  await video.getByText('synthetic encoder log',{exact:true}).waitFor();
  const cancel=video.getByRole('button',{name:'取消',exact:true});
  const cancelRequest=page.waitForRequest(r=>r.method()==='POST'&&r.url().endsWith('/jobs/encode-2/cancel'));
  await cancel.click();await cancelRequest;
  await video.getByText('操作已取消',{exact:true}).waitFor();
  await cancel.click();
  assert(await trial.isDisabled());
  assert.equal(cancelled,1);
  releaseCancel();
  await cancel.waitFor({state:'hidden'});

  await trial.click();
  const next=await stream('encode-3');
  next.end(frame({status:'completed',progress:1,result:{size:120}}));
  await video.getByText('试编码画面对照',{exact:true}).waitFor();
  assert.equal(await video.locator('video').count(),2);
  const limit=Date.now()+3000;
  while(closed.size!==3&&Date.now()<limit)await new Promise(r=>setTimeout(r,20));
  assert.deepEqual([...closed].sort(),['encode-1','encode-2','encode-3']);
  assert.equal(uploadPosts,1,'cancellation and retry reuse the verified original upload');
  assert.equal(jobReads,0,'upload optimizer and video component both use SSE, not GET polling');
  assert.deepEqual(errors,[]);
  console.log('PASS Chromium real loopback SSE: optimizer output, media UI progress/log, cancel exactly once, retry, 3 streams closed, 0 job GET');
 }finally{
  releaseCancel();for(const s of streams.values())s.end();
  await browser?.close();await vite.close();
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
