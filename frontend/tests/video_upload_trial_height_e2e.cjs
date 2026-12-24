'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const src='/api/v1/assets/synthetic-original',out='/api/v1/assets/synthetic-trial';
const mock={name:'local-synthetic-trial-upload',enforce:'pre',resolveId(id,importer){if(id==='../lib/api'&&importer?.replaceAll('\\','/').endsWith('/src/components/VideoUpload.tsx'))return '\0trial-fixture-upload';},load(id){if(id==='\0trial-fixture-upload')return 'export {ApiError,request} from "/src/lib/api.ts";export async function upload(file,privateFlag,onProgress,signal,a,b,onPhase,last){if(signal.aborted)throw Error("Aborted");window.trialFixture.upload.push({name:file.name,size:file.size,privateFlag,last});onPhase("uploading");onProgress(100);return {id:"synthetic-original",state:"ready",size:file.size};}';}};
async function syntheticWebm(browser){
 const page=await browser.newPage();try{return Buffer.from(await page.evaluate(async()=>{
  const canvas=document.createElement('canvas');canvas.width=96;canvas.height=54;const ctx=canvas.getContext('2d'),stream=canvas.captureStream(10),parts=[];
  if(!MediaRecorder.isTypeSupported('video/webm;codecs=vp8'))throw Error('fixture VP8 unsupported');
  const rec=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'});rec.ondataavailable=e=>{if(e.data.size)parts.push(e.data);};const stopped=new Promise(r=>rec.onstop=r);let frame=0;
  const paint=()=>{ctx.fillStyle=frame++%2?'#183652':'#204862';ctx.fillRect(0,0,96,54);ctx.fillStyle='#cadff3';ctx.fillRect(8,8,80,38);};paint();rec.start();const timer=setInterval(paint,100);await new Promise(r=>setTimeout(r,3000));rec.stop();await stopped;clearInterval(timer);stream.getTracks().forEach(t=>t.stop());return Array.from(new Uint8Array(await new Blob(parts,{type:'video/webm'}).arrayBuffer()));
 }));}finally{await page.close();}
}
async function main(){
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');const root=path.resolve(__dirname,'..'),deps=fs.realpathSync(path.join(root,'node_modules')),cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-trial-height-'));
 const server=await createServer({configFile:false,root,cacheDir,plugins:[mock,react()],optimizeDeps:{entries:['tests/video_upload_trial_height_fixture.html']},server:{host:'127.0.0.1',port:0,strictPort:false,hmr:false,fs:{allow:[root,deps]}}});let browser;
 try{await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});const bytes=await syntheticWebm(browser);
  for(const width of [1440,390,320])for(const theme of ['light','dark']){
   const ctx=await browser.newContext({viewport:{width,height:850},hasTouch:width!==1440,isMobile:width!==1440,serviceWorkers:'block'}),page=await ctx.newPage();
   try{page.setDefaultTimeout(15000);const errors=[],outside=[],unexpected=[],encode=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',r=>{const req=r.request(),u=new URL(req.url());
     if(u.protocol==='blob:'||u.protocol==='data:')return r.continue();
     if(u.origin!==origin){outside.push(u.href);return r.abort();}
     if(!u.pathname.startsWith('/api/v1/'))return r.continue();
     const get=req.method()==='GET';
     if(get&&u.pathname==='/api/v1/media/encoders')return r.fulfill({json:{workers:[{capabilities:{encoders:['libx264']}}]}});
     if(get&&u.pathname==='/api/v1/me')return r.fulfill({json:{upload_max_mib:8}});
     if(get&&u.pathname===src+'/metadata')return r.fulfill({json:{id:'synthetic-original',state:'ready',size:bytes.length}});
     if(!get&&req.method()==='POST'&&u.pathname===src+'/encode'){encode.push(req.postDataJSON());return r.fulfill({json:{job_id:'synthetic-job',asset_id:'synthetic-trial'}});}
     if(get&&u.pathname==='/api/v1/jobs/synthetic-job/events')return r.fulfill({contentType:'text/event-stream',body:'event: job\ndata: '+JSON.stringify({status:'completed',result:{size:bytes.length}})+'\n\n'});
     if(get&&u.pathname==='/api/v1/jobs/synthetic-job')return r.fulfill({json:{status:'completed',result:{size:bytes.length}}});
     if(get&&u.pathname===out){const match=/^bytes=(\d+)-(\d*)$/.exec(req.headers().range||'');if(match){const start=Number(match[1]),end=Math.min(bytes.length-1,match[2]?Number(match[2]):bytes.length-1);return r.fulfill({status:206,contentType:'video/webm',headers:{'accept-ranges':'bytes','content-range':'bytes '+start+'-'+end+'/'+bytes.length},body:bytes.subarray(start,end+1)});}return r.fulfill({contentType:'video/webm',body:bytes});}
     unexpected.push(req.method()+' '+u.pathname);return r.fulfill({status:405,body:'synthetic routes only'});});
    await page.goto(origin+'/tests/video_upload_trial_height_fixture.html?theme='+theme);
    await page.locator('input[type=file]').setInputFiles({name:'synthetic.webm',mimeType:'video/webm',buffer:bytes});
    await page.getByRole('button',{name:'\u8bd5\u7f16\u7801\u524d 10 \u79d2',exact:true}).click();
    const a=page.locator('.trial-comparison video').nth(0),b=page.locator('.trial-comparison video').nth(1);await b.waitFor();
    const g=page.locator('.trial-comparison').getByRole('separator');assert.equal(await g.count(),2,'actual trial preview lacks two height grips');
    const ah=await a.elementHandle(),bh=await b.elementHandle();
    for(const h of [ah,bh])await page.waitForFunction(async el=>{if(el.readyState<2)return false;if(!Number.isFinite(el.duration)){if(!el.dataset.durationProbe){el.dataset.durationProbe="1";el.currentTime=1e5;}return false;}return el.duration>.4;},h);
    assert.match(await a.evaluate(v=>v.currentSrc),/^blob:/);assert.equal(new URL(await b.evaluate(v=>v.currentSrc)).pathname,out);
    const at=()=>a.evaluate(v=>v.currentTime),bt=()=>b.evaluate(v=>v.currentTime);
    await a.evaluate(v=>{v.currentTime=.24;});await page.waitForFunction(v=>Math.abs(v.currentTime-.24)<.08,bh);
    await b.evaluate(v=>{v.currentTime=.42;});await page.waitForFunction(v=>Math.abs(v.currentTime-.42)<.08,ah);
    await page.getByRole('button',{name:'\u540c\u6b65\u5230\u6e90\u89c6\u9891\u4f4d\u7f6e',exact:true}).click();
    const height=v=>v.evaluate(x=>x.getBoundingClientRect().height),oldA=await height(a),oldB=await height(b),timeA=await at(),timeB=await bt();
    for(const [idx,v,other,old] of [[0,a,b,oldB],[1,b,a,oldA]]){const grip=g.nth(idx);await grip.scrollIntoViewIfNeeded();await grip.press('Home');assert.ok(Math.abs(await height(v)-180)<=2);await grip.press('ArrowDown');assert.ok(Math.abs(await height(v)-212)<=2&&Math.abs(await height(other)-old)<=2);await grip.press('Enter');}
    assert.equal(await a.evaluate((x,h)=>x===h,ah),true);assert.equal(await b.evaluate((x,h)=>x===h,bh),true);
    assert.ok(Math.abs(await at()-timeA)<.06&&Math.abs(await bt()-timeB)<.06);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    await page.getByRole('checkbox',{name:'\u4f18\u5316\u89c6\u9891\u7f16\u7801'}).uncheck();
    await page.getByRole('button',{name:'\u4e0a\u4f20\u89c6\u9891',exact:true}).click();
    await page.waitForFunction(()=>window.trialFixture.asset?.id==='synthetic-original');
    const received=await page.evaluate(()=>window.trialFixture);
    assert.deepEqual(received.upload,[{name:'synthetic.webm',size:bytes.length,privateFlag:false,last:false}]);assert.deepEqual(received.busy,[true,false,true,false]);assert.equal(encode.length,1);assert.equal(encode[0].sample_seconds,10);
    assert.deepEqual(unexpected,[]);assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);console.log('PASS '+width+' '+theme+' actual VideoUpload: synthetic file/cached source, local mocked 10s trial, native scoped preview sources, bidirectional seek, retained native nodes/times, independent height/reset, no external I/O');
   }finally{await ctx.close();}
  }
 }finally{await browser?.close();await server.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
