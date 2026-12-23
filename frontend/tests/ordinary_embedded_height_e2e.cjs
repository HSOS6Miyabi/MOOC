'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const net=require('node:net');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const imageId='00000000-0000-4000-8000-000000000821',videoId='00000000-0000-4000-8000-000000000822';
const filePath='/api/v1/assets/'+videoId,pngPath='/api/v1/assets/'+imageId;
async function localMedia(browser){
 const p=await browser.newPage();
 try{
  const data=await p.evaluate(async()=>{
   const canvas=document.createElement('canvas');canvas.width=160;canvas.height=90;
   const ctx=canvas.getContext('2d'),stream=canvas.captureStream(10),result=[];
   const recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'});recorder.ondataavailable=e=>{if(e.data.size)result.push(e.data);};
   const done=new Promise(resolve=>recorder.onstop=resolve);
   let frame=0;const paint=()=>{ctx.fillStyle='#135889';ctx.fillRect(0,0,160,90);ctx.fillStyle='#eff7ff';ctx.fillRect(24+frame++%36,7,30,70);};
   paint();recorder.start();const timer=setInterval(paint,85);
   await new Promise(resolve=>setTimeout(resolve,1600));recorder.stop();await done;clearInterval(timer);stream.getTracks().forEach(t=>t.stop());
   return {webm:Array.from(new Uint8Array(await new Blob(result,{type:'video/webm'}).arrayBuffer())),png:canvas.toDataURL('image/png').split(',')[1]};
  });
  return {webm:Buffer.from(data.webm),png:Buffer.from(data.png,'base64')};
 }finally{await p.close();}
}
const height=locator=>locator.evaluate(e=>Math.round(e.getBoundingClientRect().height));
async function waitHeight(page,locator,want){
 await page.waitForFunction(([e,h])=>Math.abs(e.getBoundingClientRect().height-h)<=2,[await locator.elementHandle(),want]);
}
async function drag(page,ctx,grip,touch){
 await grip.evaluate(e=>e.scrollIntoView({block:'center'}));const box=await grip.boundingBox();
 const x=box.x+box.width/2,y=box.y+box.height/2;
 if(touch){
  const cdp=await ctx.newCDPSession(page);
  try{
   await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
   await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y+64}]});
   await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  }finally{await cdp.detach();}
 }else{
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x,y+64,{steps:4});await page.mouse.up();
 }
}

async function checkCodeGrip(browser,origin,width){
 const touch=width<500,ctx=await browser.newContext({viewport:{width,height:900},isMobile:touch,hasTouch:touch,serviceWorkers:'block'});
 const page=await ctx.newPage(),errors=[],forbidden=[];
 page.on('pageerror',e=>errors.push(e.message));
 await ctx.routeWebSocket('**/*',ws=>{if(!['127.0.0.1','localhost','[::1]'].includes(new URL(ws.url()).hostname))forbidden.push('off-origin websocket');ws.close();});
 await page.route('**/*',r=>{
  const req=r.request(),url=new URL(req.url());
  if(url.origin!==origin||req.method()!=='GET'||url.pathname.startsWith('/api/')){forbidden.push('non-fixture traffic');return r.abort();}
  return r.continue();
 });
 try{
  await page.goto(origin+'/tests/code_editor_mock.html');
  const area=page.locator(touch?'.cm-editor':'.monaco-editor').first(),grip=page.getByRole('separator',{name:'调整代码编辑器高度',exact:true});
  await area.waitFor();
  const box=await grip.boundingBox();
  assert(box&&box.height>=(touch?44:22),width+'px code height grip must be reachable; got '+box?.height);
  const initial=Number(await grip.getAttribute('aria-valuenow')),handle=await area.elementHandle();
  const before=await page.getByTestId('document-value').textContent();
  await grip.press('Home');await waitHeight(page,area,180);
  await grip.press('ArrowDown');await waitHeight(page,area,212);
  await grip.press('Enter');await waitHeight(page,area,initial);
  assert(await area.evaluate((e,old)=>e===old,handle),'height change keeps the same code editor');
  assert.equal(await page.getByTestId('document-value').textContent(),before);
  assert.deepEqual(forbidden,[]);assert.deepEqual(errors,[]);
  console.log('ordinary code grip '+width+' '+(touch?'touch':'mouse')+' '+box.height+'px, height adjustable and source unchanged');
 }finally{await ctx.close();}
}

(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const root=path.resolve(__dirname,'..'),cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-ordinary-embedded-height-'));
 const port=await new Promise((resolve,reject)=>{const reservation=net.createServer();reservation.on('error',reject);reservation.listen(0,'127.0.0.1',()=>{const port=reservation.address().port;reservation.close(error=>error?reject(error):resolve(port));});});
 const server=await createServer({configFile:false,root,cacheDir,plugins:[react()],
  optimizeDeps:{entries:['tests/ordinary_embedded_height_fixture.html','tests/code_editor_mock.html']},server:{host:'127.0.0.1',port,strictPort:true,hmr:false,fs:{allow:[root,fs.realpathSync(path.join(root,'node_modules'))]}}});
 let browser;
 try{
  await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server']});
  for(const width of [1440,390,320])await checkCodeGrip(browser,origin,width);
  const media=await localMedia(browser),lost=[];
  for(const width of [1440,390,320]){
   const viewport={width,height:width===1440?900:800},touch=width<500;
   const ctx=await browser.newContext({viewport,hasTouch:touch,isMobile:touch,serviceWorkers:'block'});
   const p=await ctx.newPage(),forbidden=[],errors=[];p.on('pageerror',e=>errors.push(e.message));
   try{
    await p.route('**/*',r=>{
     const req=r.request(),url=new URL(req.url()),simple=(type,bytes)=>r.fulfill({contentType:type,body:bytes});
     if(url.origin!==origin){forbidden.push(url.origin);return r.abort();}
     if(!url.pathname.startsWith('/api/'))return r.continue();
     if(req.method()!=='GET'){forbidden.push(req.method()+' '+url.pathname);return r.abort();}
     if(url.pathname===pngPath)return simple('image/png',media.png);
     if(url.pathname===filePath+'/metadata')return r.fulfill({json:{id:videoId,name:'合成视频',state:'ready',media_type:'video/webm',size:media.webm.length,metadata:{codec:'vp8'}}});
     if(url.pathname===filePath)return simple('video/webm',media.webm);
     forbidden.push(url.pathname);return r.abort();
    });
    await p.goto(origin+'/tests/ordinary_embedded_height_fixture.html');
    const chart=p.getByRole('img',{name:'合成访问次数图表'}),prose=p.getByRole('region',{name:'正文阅读区：合成图文'}),video=p.locator('video[aria-label="合成课程视频"]');
    const mediaSource=() => video.evaluate(v=>v.currentSrc);
    const targets=[
     [chart,p.getByRole('separator',{name:'调整图表高度：合成访问次数图表'})],
     [prose,p.getByRole('separator',{name:'调整正文阅读区高度：合成图文'})],
     [video,p.getByRole('separator',{name:'合成课程视频视频高度'})],
    ];
    await chart.locator('canvas').waitFor();await prose.getByRole('table').waitFor();
    await prose.getByRole('img',{name:'合成插图'}).scrollIntoViewIfNeeded();
    await p.waitForFunction(e=>e.complete&&e.naturalWidth===160,await prose.getByRole('img',{name:'合成插图'}).elementHandle());
    await video.evaluate(async v=>{v.muted=true;await v.play();});
    await p.waitForFunction(v=>v.currentTime>0.18,await video.elementHandle());
    const playback=await video.evaluate(v=>{v.pause();return {time:v.currentTime,src:v.currentSrc};});
    const originals=await Promise.all(targets.map(([area])=>area.elementHandle()));
    const defaultChart=await height(chart),defaultProse=await height(prose),defaultVideo=await height(video);
    for(const [i,[area,grip]] of targets.entries()){
     assert.ok((await height(grip))>=(touch?44:24));
     const untouched=await height(targets[(i+1)%targets.length][0]);
     await grip.press('Home');await waitHeight(p,area,180);
     await grip.press('ArrowDown');await waitHeight(p,area,212);
     await drag(p,ctx,grip,touch);await waitHeight(p,area,276);
     assert.equal(await grip.getAttribute('aria-valuenow'),'276');
     assert.equal(await grip.getAttribute('aria-orientation'),'horizontal');
     assert.equal(await height(targets[(i+1)%targets.length][0]),untouched,'other block remains independent');
     for(let presses=0;presses<6;presses++)await grip.press('ArrowDown');
     await waitHeight(p,area,468);
    }
    await p.getByRole('button',{name:'刷新合成图表'}).click();
    await waitHeight(p,chart,468);
    if(touch){
     await p.setViewportSize({width:844,height:390});
     assert(await p.evaluate(()=>matchMedia('(pointer: coarse)').matches&&innerWidth===844),'real coarse touch landscape exceeds the narrow breakpoint');
     await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
     for(const [area,grip] of targets){
      assert.equal(await grip.getAttribute('aria-valuemax'),'318','landscape touch keeps the same viewport-relative height limit');
      await waitHeight(p,area,318);
      assert((await height(grip))>=44,'landscape touch grip remains at least 44px');
     }
     const artifacts=process.env.SMARTCOURSE_EMBEDDED_ARTIFACT_DIR;
     if(artifacts){
      fs.mkdirSync(artifacts,{recursive:true});
      await p.locator('.embedded-video-frame').filter({has:video}).screenshot({path:path.join(artifacts,'landscape-video-'+width+'.png')});
     }
     await p.setViewportSize(viewport);
     for(const [area] of targets)await waitHeight(p,area,468);
    }
    await p.setViewportSize({width:touch?width:390,height:440});
    for(const [area,grip] of targets){await waitHeight(p,area,368);assert.equal(await grip.getAttribute('aria-valuemax'),'368');}
    await p.setViewportSize(viewport);
    await p.waitForFunction(e=>Number(e.getAttribute('aria-valuemax'))>468,await targets[0][1].elementHandle());
    await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const restored=await Promise.all(targets.map(([area])=>height(area)));
    if(restored.some(h=>Math.abs(h-468)>2))lost.push({width,restored});
    for(const [i,[area]] of targets.entries())assert(await area.evaluate((e,previous)=>e===previous,originals[i]),'resize did not remount content');
    assert.equal(await mediaSource(),playback.src);
    assert.ok(await video.evaluate((v,t)=>v.paused&&v.controls&&v.videoWidth/v.videoHeight===16/9&&getComputedStyle(v).objectFit==='contain'&&Math.abs(v.currentTime-t)<0.09,playback.time));
    assert(expectedNoOverflow(await p.evaluate(()=>[document.documentElement.scrollWidth,innerWidth])));
    assert.deepEqual(forbidden,[]);assert.deepEqual(errors,[]);
    for(const [i,[area,grip]] of targets.entries()){
     await grip.press('Enter');await waitHeight(p,area,[defaultChart,defaultProse,defaultVideo][i]);
    }
    // An explicit choice made while limited is the new intended preference.
    const [first,grip]=targets[0];
    await p.setViewportSize({width:touch?width:390,height:440});
    await grip.press('End');await waitHeight(p,first,368);
    await grip.press('ArrowUp');await waitHeight(p,first,336);
    await p.setViewportSize(viewport);await waitHeight(p,first,336);
    console.log('ordinary embedded '+width+' '+(touch?'CDP touch':'mouse')+' chart/image+table/video keyboard+drag, resize preference '+JSON.stringify(restored)+' and reset');
   }finally{await ctx.close();}
  }
  assert.deepEqual(lost,[],'the same mounted block must restore its chosen height once the viewport can fit it');
 }finally{await browser?.close();await server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
function expectedNoOverflow([documentWidth,viewportWidth]){return documentWidth<=viewportWidth+1;}
