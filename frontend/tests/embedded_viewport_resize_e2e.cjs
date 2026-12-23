'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const net=require('node:net');
const os=require('node:os');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const pixels=locator=>locator.evaluate(el=>el.getBoundingClientRect().height);
async function dragHeight(page,ctx,grip,touch){
 await grip.evaluate(el=>el.scrollIntoView({block:'center'}));
 const box=await grip.boundingBox(),x=box.x+box.width/2,y=box.y+box.height/2;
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

// Observe the real fixture trip through the application's response body. A
// browser task (not the fake timer) follows the client's receive microtasks, so
// the next tick cannot overtake a real, still-pending learning request.
function installLearningResponseBarrier(){
 const pending=new Set(),fetch=window.fetch.bind(window);
 const task=()=>new Promise(resolve=>{
  const channel=new MessageChannel();
  channel.port1.onmessage=()=>{channel.port1.close();channel.port2.close();resolve();};
  channel.port2.postMessage(null);
 });
 window.fetch=(input,options)=>{
  const url=new URL(input instanceof Request?input.url:input,location.href);
  const target=url.origin===location.origin&&(
   url.pathname==='/api/v1/classes/height-class/items/height-activity/learning'||
   (url.pathname==='/api/v1/classes/height-class/progress'&&url.searchParams.get('item_id')==='height-activity')
  );
  if(!target)return fetch(input,options);
  let settle;
  const complete=new Promise(resolve=>{settle=resolve;});
  pending.add(complete);
  const finish=()=>{void task().then(()=>{pending.delete(complete);settle();});};
  return fetch(input,options).then(response=>{
   if(!response.ok){finish();return response;}
   const read=response.json.bind(response);
   response.json=()=>{const parsed=read();void parsed.then(finish,finish);return parsed;};
   return response;
  },error=>{finish();throw error;});
 };
 window.__drainFixtureLearning=async()=>{
  await task();
  while(pending.size)await Promise.all([...pending]);
 };
}

async function checkReadingActivity(browser,origin,activity,trackProgress){
 const context=await browser.newContext({viewport:{width:320,height:740}});
 try{
  const page=await context.newPage();
  await page.bringToFront();await page.clock.install({time:new Date('2026-07-01T12:00:00Z')});
  await page.addInitScript(installLearningResponseBarrier);
  const startReads=activity.reads,startEvents=activity.events.length;
  await page.goto(origin+'/tests/embedded_viewport_resize_fixture.html?activity=1'+(trackProgress?'':'&untracked=1'));
  const area=page.getByRole('region',{name:'正文阅读区：合成阅读活动'}),grip=page.getByRole('separator',{name:'调整正文阅读区高度：合成阅读活动'});
  await grip.press('Home');await area.evaluate(e=>e.scrollIntoView({block:'center'}));
  assert.ok(Math.abs(await pixels(area)-180)<=2);assert.ok(await page.evaluate(()=>document.hasFocus()));
  const drain=()=>page.evaluate(()=>window.__drainFixtureLearning());
  await drain();
  // Run and drain at every existing 15s cadence, not in one 150s burst.
  // If a previous send is still in flight LearningEvents skips that flush and
  // retains its accrued seconds. Those must not shift into a negative sample.
  const tick=async ms=>{await page.clock.runFor(ms);await drain();};
  const idle=async()=>{
   await drain();
   for(let i=0;i<10;i++)await tick(15000);
   return activity.events.length;
  };
  const scrollUntil=async(check)=>{
   for(let n=0;n<24;n++){if(await check())return;await new Promise(r=>setTimeout(r,80));}
   assert.fail('real wheel did not move its intended scroll surface');
  };
  const wheelInside=async()=>{
   const box=await area.boundingBox(),x=box.x+box.width/2,y=box.y+box.height/2;
   assert.ok(await page.evaluate(([x,y])=>!!document.elementFromPoint(x,y)?.closest('.embedded-text-custom'),[x,y]));
   const before=await area.evaluate(el=>{
    const observation={settled:false,events:[]};window.__fixtureReaderWheel=observation;
    const scroll=e=>{if(e.isTrusted)observation.events.push({focus:document.hasFocus(),visibility:document.visibilityState});};
    el.addEventListener('scroll',scroll);
    el.addEventListener('scrollend',e=>{
     el.removeEventListener('scroll',scroll);observation.settled=e.isTrusted;
    },{once:true});
    return el.scrollTop;
   }),outer=await page.evaluate(()=>scrollY);
   await page.mouse.move(x,y);await page.mouse.wheel(0,240);
   // Measuring scrollTop alone can see compositor movement before the app's
   // scroll event; keep the supplied focus/visibility state through scrollend.
   await page.waitForFunction(()=>window.__fixtureReaderWheel.settled,undefined,{polling:50,timeout:4000});
   assert.ok(await area.evaluate(el=>el.scrollTop)>before+100,'real wheel moved the prose');
   assert.equal(await page.evaluate(()=>scrollY),outer,'wheel stayed inside prose');
   const events=await page.evaluate(()=>window.__fixtureReaderWheel.events);
   assert.ok(events.length>0,'reader received native scroll events');
   return events;
  };
  const advance=async start=>{
   await tick(15000);await tick(3100);
   return activity.events.slice(start).map(e=>e.active_seconds);
  };
  const innerStart=await idle();
  await wheelInside();
  const inner=await advance(innerStart);
  if(!trackProgress){
   assert.deepEqual(inner,[]);assert.equal(activity.reads,startReads);assert.equal(activity.events.length,startEvents);return;
  }
  assert.equal(activity.reads,startReads+1);assert.ok(innerStart>startEvents);
  assert.ok(inner.reduce((sum,s)=>sum+s,0)>=10&&inner.reduce((sum,s)=>sum+s,0)<=19,'inner wheel uses the previous clock and cadence once: '+JSON.stringify(inner));
  const outerStart=await idle(),before=await page.evaluate(()=>scrollY);
  const box=await area.boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height+85);await page.mouse.wheel(0,160);
  await scrollUntil(async()=>await page.evaluate(()=>scrollY)>before+50);
  const outer=await advance(outerStart);
  assert.ok(outer.reduce((sum,s)=>sum+s,0)>=10&&outer.reduce((sum,s)=>sum+s,0)<=19,'outer scroll keeps previous behavior: '+JSON.stringify(outer));

  // Headless runners emulate focus, so vary each app visibility input directly.
  // The nested scroll still comes from a real browser wheel, not a dispatched DOM event.
  await area.evaluate(e=>e.scrollIntoView({block:'center'}));
  for(const [property,override] of [['hasFocus',false],['visibilityState','hidden']]){
   const inactiveStart=await idle();
   await page.evaluate(([key,value])=>Object.defineProperty(document,key,{
    configurable:true,...(key==='hasFocus'?{value:()=>value}:{get:()=>value}),
   }),[property,override]);
   try{
    const events=await wheelInside();
    assert.ok(events.every(e=>property==='hasFocus'?e.focus===false:e.visibility==='hidden'),
     property+' remained inactive for every native scroll event');
    await tick(5000);
   }finally{
    await page.evaluate(key=>delete document[key],property);
   }
   assert.deepEqual(await advance(inactiveStart),[],property+' must not refresh the visible reader clock');
  }

  const untrustedStart=await idle();
  await area.dispatchEvent('scroll',{bubbles:false,composed:false});
  assert.deepEqual(await advance(untrustedStart),[],'synthetic event must not refresh the reader clock');
  console.log('PASS visible reader: real inner/outer wheel use one existing reading clock; background and untrusted events do not');
 }finally{await context.close();}
}

async function main(){
 const {createServer}=await import('vite');
 const {default:react}=await import('@vitejs/plugin-react');
 const pdf=fs.readFileSync(path.join(__dirname,'fixtures/pdfjs-preview-sample.pdf'));
 let originalReads=0;
 const activity={reads:0,events:[]};
 const plugin={name:'embedded-height-synthetic',configureServer(vite){
  vite.middlewares.use((req,res,next)=>{
   const pathname=new URL(req.url,'http://localhost').pathname;
   const json=value=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(value));};
   if(pathname==='/api/v1/assets/height-doc-asset/metadata')return json({id:'height-doc-asset',state:'ready',media_type:'application/pdf',preview_ready:true,metadata:{worksheet_previews:[{name:'预算',rows:Array.from({length:60},(_,i)=>[i+1,'合成数据','一段较长的合成文本用于滚动和换行'])},{name:'记录',rows:Array.from({length:40},(_,i)=>[i+1,'另一工作表'])}]}});
   if(pathname==='/api/v1/assets/height-doc-asset/preview'){res.writeHead(200,{'content-type':'application/pdf'});return res.end(pdf);}
   if(pathname==='/api/v1/classes/height-class/progress'){
    if(new URL(req.url,'http://localhost').searchParams.get('item_id')==='height-activity'){activity.reads++;return json({items:[]});}
    return json({items:[{item_id:'height-doc',revision:1,completed:false,active_seconds:70,watched_ratio:0,last_position:0}]});
   }
   if(pathname==='/api/v1/classes/height-class/items/height-activity/learning'&&req.method==='POST'){
    let body='';req.setEncoding('utf8');req.on('data',value=>{body+=value;});
    req.on('end',()=>{activity.events.push(JSON.parse(body));json({completed:false,active_seconds:0,watched_ratio:0,last_position:0});});
    return;
   }
   if(pathname==='/api/v1/classes/height-class/items/height-doc/learning')return json({completed:false,active_seconds:70,watched_ratio:0,last_position:0});
   if(pathname==='/api/v1/assets/height-doc-asset'||pathname==='/api/v1/assets/height-ppt'){originalReads++;res.writeHead(404);return res.end();}
   if(pathname.startsWith('/api/')){res.writeHead(404);return res.end();}
   next();
  });
 }};
 const port=await new Promise((resolve,reject)=>{const reservation=net.createServer();reservation.on('error',reject);reservation.listen(0,'127.0.0.1',()=>{const port=reservation.address().port;reservation.close(error=>error?reject(error):resolve(port));});});
 const root=path.resolve(__dirname,'..'),deps=fs.realpathSync(path.join(root,'node_modules')),cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-embedded-height-'));
 const server=await createServer({configFile:false,root,cacheDir,plugins:[react(),plugin],server:{host:'127.0.0.1',port,strictPort:true,fs:{allow:[root,deps]}}});
 let browser;
 try{
  await server.listen();
  const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  const shot=process.env.SMARTCOURSE_EMBED_HEIGHT_SCREENSHOT_DIR;
  if(shot)fs.mkdirSync(shot,{recursive:true});
  for(const width of [320,390,1440])for(const theme of ['light','dark']){
   const ctx=await browser.newContext({viewport:{width,height:width===1440?900:800},hasTouch:width!==1440,isMobile:width!==1440,serviceWorkers:'block'});
   const page=await ctx.newPage(),errors=[],foreign=[];
   page.on('pageerror',error=>errors.push(error.message));
   await page.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin!==origin&&url.protocol!=='data:'&&url.protocol!=='blob:'){foreign.push(url.origin);return route.abort();}return route.continue();});
   await page.goto(origin+'/tests/embedded_viewport_resize_fixture.html?theme='+theme);
   const pdfView=page.locator('.pdf-viewer').first(),ppt=page.locator('.pdf-viewer').nth(1);
   const area=pdfView.getByRole('region',{name:'文档阅读区'}),grip=pdfView.getByRole('separator',{name:'调整文档阅读区高度'});
   await pdfView.locator('[data-pdf-page-count]').getByText('2',{exact:true}).waitFor();
   await ppt.locator('[data-pdf-page-count]').getByText('2',{exact:true}).waitFor();
   await grip.scrollIntoViewIfNeeded();
   const initial=await area.evaluate(e=>e.getBoundingClientRect().height);
   const gripBox=await grip.boundingBox();
   assert.ok(gripBox.width>=44&&gripBox.height>=(width===1440?24:44));
   const zoom=pdfView.getByRole('combobox',{name:'文档缩放'}),input=pdfView.getByRole('spinbutton',{name:'文档页码'});
   const more=pdfView.getByRole('button',{name:'更多文档工具',exact:true});
   const close=pdfView.getByRole('button',{name:'关闭文档工具',exact:true});
   async function openZoom(){if(!await zoom.isVisible())await more.click();}
   async function closeTools(){if(await close.isVisible())await close.click();}
   async function openTool(name){if(await more.isVisible())await more.click();await pdfView.getByRole('button',{name,exact:true}).click();}
   await input.fill('2');await input.press('Enter');
   await openZoom();await zoom.selectOption('1.25');await closeTools();
   const originalNode=await area.elementHandle();
   const anchor=await area.evaluate(e=>e.scrollTop);assert.ok(anchor>0,'page two anchor');
   await grip.focus();await grip.press('Home');
   await area.evaluate(e=>{if(Math.abs(e.getBoundingClientRect().height-180)>2)throw Error('Home not 180');});
   await grip.press('ArrowDown');
   assert.ok(Math.abs(await pixels(area)-212)<=2);
   await dragHeight(page,ctx,grip,width!==1440);
   assert.ok(Math.abs(await pixels(area)-276)<=3,'pointer/touch drag expands PDF');
   assert.equal(await input.inputValue(),'2');await openZoom();assert.equal(await zoom.inputValue(),'1.25');await closeTools();
   assert.equal(await area.evaluate((e,old)=>e===old,originalNode),true,'resizing does not remount PDF viewport');
   await grip.press('End');
   const maximum=Number(await grip.getAttribute('aria-valuemax'));
   assert.ok(Math.abs(await area.evaluate(e=>e.getBoundingClientRect().height)-maximum)<=2);
   if(width!==1440)assert.ok(maximum<=800-72);
   await grip.press('Enter');assert.equal(await area.evaluate(e=>e.style.height),'');
   assert.ok(Math.abs(await area.evaluate(e=>e.scrollTop)-anchor)<=2,'height reset restores original document scroll anchor');
   const pptArea=ppt.getByRole('region',{name:'文档阅读区'}),pptGrip=ppt.getByRole('separator',{name:'调整文档阅读区高度'});
   await pptGrip.press('Home');assert.ok(Math.abs(await pptArea.evaluate(e=>e.getBoundingClientRect().height)-180)<=2);
   assert.equal(await area.evaluate(e=>e.style.height),'','PPT and PDF height state independent');await pptGrip.press('Enter');
   await openTool('全文搜索');
   await pdfView.getByRole('searchbox',{name:'全文搜索',exact:true}).fill('SmartCourse PDF.js Second Page Check');
   await pdfView.getByRole('button',{name:'搜索',exact:true}).click();
   const match=pdfView.locator('.pdf-search-results').getByRole('button',{name:/第 2 页/});await match.waitFor();await match.click();
   await pdfView.locator('canvas[aria-label="第 2 页"]').evaluate(canvas=>{if(!canvas.width)throw Error('page two canvas not rendered');});
   await openTool('查看本页文本');
   assert.match(await pdfView.locator('.pdf-text p').innerText(),/Second Page Check/);
   await closeTools();

   // Independent worksheet remains horizontally and vertically scrollable.
   const sheet=page.getByRole('region',{name:'预算工作表预览'}),sheetGrip=page.getByRole('separator',{name:'预算工作表预览高度'});
   await sheetGrip.focus();await sheetGrip.press('Home');await sheetGrip.press('ArrowDown');
   assert.ok(Math.abs(await pixels(sheet)-212)<=2);
   await dragHeight(page,ctx,sheetGrip,width!==1440);
   assert.ok(Math.abs(await pixels(sheet)-276)<=3,'pointer/touch drag expands worksheet');
   assert.ok(await sheet.evaluate(e=>e.scrollHeight>e.clientHeight));
   await page.getByRole('button',{name:'记录',exact:true}).click();
   assert.ok(Math.abs(await pixels(page.getByRole('region',{name:'记录工作表预览'}))-276)<=3);
   await page.getByRole('checkbox',{name:'自动换行'}).check();
   if(theme==='dark')assert.ok(await page.getByRole('region',{name:'记录工作表预览'}).locator('td').first().evaluate(e=>getComputedStyle(e).color!==getComputedStyle(e).backgroundColor),'dark worksheet text has visible contrasting surface');

   // Published prose (including the GFM table) is a real resizable block.
   const prose=page.locator('[data-block-id="synthetic-prose"]');
   await prose.getByText('段落起点',{exact:true}).waitFor();
   const proseArea=prose.getByRole('region',{name:'正文阅读区：合成正文'}),proseGrip=prose.getByRole('separator',{name:'调整正文阅读区高度：合成正文'});
   const legacyGrip=page.getByRole('separator',{name:'调整正文阅读区高度：合成文档阅读'});
   assert.equal(await proseGrip.count(),1,'published Markdown block has no height control');
   assert.equal(await legacyGrip.count(),1,'legacy course body has no height control');
   await prose.getByRole('table').waitFor();
   const proseDefault=await pixels(proseArea);
   const legacyArea=page.getByRole('region',{name:'正文阅读区：合成文档阅读'}),legacyDefault=await pixels(legacyArea);
   assert.ok(proseDefault>400,'default prose remains natural height');
   assert.equal(await proseArea.evaluate(e=>e.style.height),'');
   assert.deepEqual(await prose.getByRole('link',{name:'脚注'}).evaluate(e=>[e.getAttribute('href'),e.rel]),
    ['/tests/fixtures/pdfjs-preview-sample.pdf','noopener noreferrer']);
   assert.equal(await prose.getByText('NO_EXECUTION',{exact:true}).count(),1);
   const originalProse=await proseArea.elementHandle();
   await proseGrip.press('Home');assert.ok(Math.abs(await pixels(proseArea)-180)<=2);
   assert.ok(await proseArea.evaluate(e=>e.scrollHeight>e.clientHeight));
   assert.equal(await proseArea.getAttribute('tabindex'),'0');
   await proseArea.focus();await page.keyboard.press('End');
   await page.waitForFunction(e=>e.scrollTop>100,originalProse);
   await proseGrip.press('ArrowDown');assert.ok(Math.abs(await pixels(proseArea)-212)<=2);
   await proseGrip.press('End');
   const proseMax=Number(await proseGrip.getAttribute('aria-valuemax'));
   assert.ok(Math.abs(await pixels(proseArea)-proseMax)<=2);
   if(width!==1440)assert.ok(proseMax<=800-72);
   await proseGrip.press('Home');
   assert.ok(await pixels(proseGrip)>=(width===1440?24:44));
   await dragHeight(page,ctx,proseGrip,width!==1440);
   assert.ok(Math.abs(await pixels(proseArea)-244)<=3,'pointer/touch drag adjusts real prose height');
   assert.equal(await proseArea.evaluate((el,old)=>el===old,originalProse),true,'resize must not remount prose');
   assert.ok(Math.abs(await pixels(legacyArea)-legacyDefault)<=1,'other content height must remain independent');
   if(width===1440)await proseGrip.dblclick();else await proseGrip.press('Enter');
   assert.ok(Math.abs(await pixels(proseArea)-proseDefault)<=2,'reset restores flow height');
   assert.equal(await proseArea.getAttribute('tabindex'),null);
   await legacyGrip.press('Home');assert.ok(Math.abs(await pixels(legacyArea)-180)<=2);
   await legacyGrip.press('Enter');assert.ok(Math.abs(await pixels(legacyArea)-legacyDefault)<=2);
   await originalProse.dispose();

   // Actual live synthetic 16:9 video, resize without element replacement or crop.
   const video=page.getByLabel('合成宽屏视频'),vg=page.getByRole('separator',{name:'调整合成视频高度'});
   await video.evaluate(e=>new Promise(resolve=>e.readyState>=1?resolve():e.addEventListener('loadedmetadata',resolve,{once:true})));
   const videoNode=await video.elementHandle();
   await vg.focus();await vg.press('Home');await vg.press('ArrowDown');
   assert.ok(Math.abs(await video.evaluate(e=>e.getBoundingClientRect().height)-212)<=2);
   assert.equal(await video.evaluate(e=>getComputedStyle(e).objectFit),'contain');
   assert.ok(await video.evaluate(e=>e.videoWidth/e.videoHeight===16/9));
   assert.ok(await video.evaluate((e,old)=>e===old&&e.controls,videoNode));
   const start=await pixels(video);
   await dragHeight(page,ctx,vg,width!==1440);
   assert.ok(await video.evaluate(e=>e.getBoundingClientRect().height)>=start+42,'pointer/touch drag expands video');
   await vg.press('Enter');assert.equal(await video.evaluate(e=>e.closest('.embedded-video-viewport').classList.contains('embedded-video-custom')),false);
    const capture=page.getByRole('region',{name:'合成程序窗口截图',exact:true}),invalid=page.getByRole('region',{name:'无效程序截图',exact:true});
    const ca=capture.getByRole('region',{name:'程序窗口截图显示区'}),cg=capture.getByRole('separator',{name:'调整程序窗口截图高度'}),ci=ca.getByRole('img',{name:'Java 程序运行时的窗口截图'});
    await ci.scrollIntoViewIfNeeded();await page.waitForFunction(e=>e.complete&&e.naturalWidth===640&&e.naturalHeight===360,await ci.elementHandle());
    const capNode=await ci.elementHandle(),capSource=await ci.getAttribute('src'),capDefault=await pixels(ca);
    assert.equal(await ca.evaluate(e=>e.style.height),'');assert.equal(await invalid.getByRole('img').count(),0);assert.equal(await invalid.getByRole('separator').count(),0);
    const broken=page.getByRole('region',{name:'不能解码的程序截图',exact:true}),brokenImg=broken.getByRole('img');
    await brokenImg.scrollIntoViewIfNeeded();await page.waitForFunction(e=>e.complete&&e.naturalWidth===0&&e.naturalHeight===0,await brokenImg.elementHandle());
    assert.equal(await broken.getByRole('separator').count(),0,'an undecodable PNG signature has no resize grip');
    assert.ok(await pixels(cg)>=(width===1440?24:44));
    const keepVideoHeight=await pixels(video);
    const checkCapture=async size=>{assert.ok(Math.abs(await pixels(ca)-size)<=2);assert.equal(await ci.getAttribute('src'),capSource);assert.ok(await ci.evaluate((e,old)=>{const r=e.getBoundingClientRect(),p=e.parentElement.getBoundingClientRect();return e===old&&Math.abs(r.width/r.height-16/9)<.025&&r.width<=p.width+1&&r.height<=p.height+1;},capNode));};
    await cg.press('Home');await checkCapture(180);assert.ok(await cg.evaluate(e=>document.activeElement===e));
    await cg.press('ArrowDown');await checkCapture(212);assert.ok(await cg.evaluate(e=>document.activeElement===e));
    await dragHeight(page,ctx,cg,width!==1440);await checkCapture(276);
    assert.ok(Math.abs(await pixels(video)-keepVideoHeight)<=1,'screenshot resize must not resize video');
    await cg.press('Enter');assert.ok(await cg.evaluate(e=>document.activeElement===e),'reset keeps grip focus');assert.equal(await ca.evaluate(e=>e.style.height),'');assert.ok(Math.abs(await pixels(ca)-capDefault)<=2);
    assert.ok(await ci.evaluate((e,old)=>e===old,capNode));assert.equal(await ci.getAttribute('src'),capSource);

   await openZoom();
   const link=pdfView.getByRole('link',{name:'打开原文件',exact:true});
   assert.equal(await link.getAttribute('href'),'/api/v1/assets/height-doc-asset');
   assert.ok(await link.evaluate(e=>{const a=e.querySelector('svg').getBoundingClientRect(),b=e.querySelector('span').getBoundingClientRect();return Math.abs((a.top+a.bottom)/2-(b.top+b.bottom)/2)<2&&a.right<=b.left;}),'icon and label share one row');
   await closeTools();
   const status=page.locator('.learning-status');
   await status.getByText(/有效阅读 \d+ 秒/).waitFor();
   const statusText=await status.innerText();
   assert.ok(Number(statusText.match(/有效阅读 (\d+) 秒/)?.[1])>=70,'synthetic baseline and normal activity preserved: '+statusText);
   assert.doesNotMatch(await status.innerText(),/\/\s*0\s*秒/);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),'no outer horizontal overflow');
   assert.deepEqual(errors,[]);assert.deepEqual(foreign,[]);
   if(shot){await page.locator('body').screenshot({path:path.join(shot,'embedded-'+width+'-'+theme+'.png')});}
   if(width===390&&theme==='dark'){
    await page.goto(origin+'/tests/embedded_viewport_resize_fixture.html?theme=dark&positive=1&restricted=1');
    await page.locator('.learning-status').getByText(/有效阅读 \d+ 秒 \/ 120 秒/).waitFor();
    const limited=page.locator('.pdf-viewer').first();
    await limited.locator('[data-pdf-page-count]').getByText('2',{exact:true}).waitFor();
    const limitedMore=limited.getByRole('button',{name:'更多文档工具',exact:true});
    if(await limitedMore.isVisible())await limitedMore.click();
    assert.equal(await page.getByRole('link',{name:/^(打开|查看)原文件$/}).count(),0);
    assert.equal(await page.locator('a[href="/api/v1/assets/height-doc-asset"]').count(),0);
   }
   await ctx.close();
   console.log('PASS '+width+' '+theme+' PDF/PPT two pages, zoom/search, resize keyboard and drag, worksheet tabs, new/legacy prose height and reset, live video ratio, file link and zero-target label');
  }
  await checkReadingActivity(browser,origin,activity,true);
  await checkReadingActivity(browser,origin,activity,false);
  console.log('PASS untracked reader: no reads or writes after inner wheel');
  assert.equal(originalReads,0);
 }finally{await browser?.close();await server.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});