'use strict';
// Actual viewer and PDF.js reading real local Office-converted and direct PDF fixtures.
// The loopback metadata/preview endpoints intentionally use synthetic authorization.
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const root=path.resolve(__dirname,'..');
const fixtures=process.env.SC_PPT_PRESENTATION_FIXTURES;
// Explicit additional local PDF-only gate; default CI still requires real Office conversions.
const directOnly=process.env.SC_PPT_DIRECT_ONLY==='1';
const artifacts=process.env.SC_PPT_PRESENTATION_SCREENSHOTS;
const media=[
 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
 'application/vnd.ms-powerpoint',
 'application/pdf',
 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
 'application/example-presentation',
 'application/pdf', // corrupt preview; never eligible to present
];
const colors=[[185,44,53],[24,148,102],[47,93,188]];
// Generate actual PDF streams directly, independent of the Office-converted fixtures.
const pdfSizes=[[864,486],[432,576],[792,612]];
function plainPdfFixture(){
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [4 0 R 6 0 R 8 0 R] /Count 3 >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
 for(const [i,[width,height]] of pdfSizes.entries()){
  const rgb=colors[i].map(c=>(c/255).toFixed(6)).join(' ');
  const stream=rgb+' rg 0 0 '+width+' '+height+' re f 1 1 1 rg BT /F1 28 Tf 32 '+(height-84)+' Td (SmartCourse Plain PDF Page '+(i+1)+') Tj ET';
  objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+width+' '+height+'] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(5+i*2)+' 0 R >>',
   '<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream');
 }
 let data='%PDF-1.4\n';const offsets=[];
 for(const [i,object] of objects.entries()){offsets.push(data.length);data+=(i+1)+' 0 obj\n'+object+'\nendobj\n';}
 const xref=data.length;
 data+='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')
  +'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
 return Buffer.from(data,'ascii');
}
const id=(n)=>'6e0f2a10-831a-41ce-810b-'+String(n).padStart(12,'0');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(probe,message){
 for(let i=0;i<135;i++){const value=await probe();if(value)return value;await wait(80);}
 throw new Error(message);
}
async function getPageCount(view){
 await view.locator('[data-pdf-page-count]').getByText('3',{exact:true}).waitFor({timeout:20000});
}
async function sheet(page,show,number,plain=false){
 const image=show.getByRole('img',{name:'第 '+number+' 张幻灯片',exact:true});
 await image.waitFor({state:'visible',timeout:15000});
 assert.equal(await show.locator('canvas').count(),1,'only the current slide gets a canvas');
 assert.match(await show.getByLabel('幻灯片页码').innerText(),new RegExp('^'+number+'\\s*/\\s*3$'));
 const metrics=await image.evaluate(canvas=>{
  const r=canvas.getBoundingClientRect(),dialog=canvas.closest('dialog').getBoundingClientRect();
  const stage=canvas.closest('.sc-ppt-stage').getBoundingClientRect();
  const controls=canvas.closest('dialog').querySelector('.sc-ppt-controls').getBoundingClientRect();
  const pixel=[...canvas.getContext('2d').getImageData(Math.floor(canvas.width*.07),Math.floor(canvas.height*.07),1,1).data];
  return {image:{x:r.left,y:r.top,w:r.width,h:r.height,b:r.bottom,r:r.right},
   dialog:{x:dialog.left,y:dialog.top,w:dialog.width,h:dialog.height},
   stage:{x:stage.left,y:stage.top,w:stage.width,h:stage.height,b:stage.bottom,r:stage.right},
   controls:{x:controls.left,y:controls.top,w:controls.width,h:controls.height,b:controls.bottom,r:controls.right},
   pixel,view:{w:innerWidth,h:innerHeight},
   dpr:devicePixelRatio,fullscreen:document.fullscreenElement?.className||null};
 });
 const aspect=plain?pdfSizes[number-1][0]/pdfSizes[number-1][1]:16/9;
 assert(Math.abs(metrics.image.w/metrics.image.h-aspect)<.025,JSON.stringify(metrics));
 assert(metrics.image.x>=metrics.stage.x-1&&metrics.image.y>=metrics.stage.y-1
  &&metrics.image.r<=metrics.stage.r+1&&metrics.image.b<=metrics.stage.b+1,JSON.stringify(metrics));
 assert(metrics.dialog.x>=-1&&metrics.dialog.y>=-1&&Math.abs(metrics.dialog.w-metrics.view.w)<2&&Math.abs(metrics.dialog.h-metrics.view.h)<2,JSON.stringify(metrics));
 assert(metrics.stage.x>=-1&&metrics.stage.y>=-1&&Math.abs(metrics.stage.w-metrics.view.w)<2
  &&Math.abs(metrics.stage.h-metrics.view.h)<2,JSON.stringify(metrics));
 assert(metrics.controls.x>=metrics.stage.x&&metrics.controls.x<=metrics.stage.x+25
  &&metrics.controls.y>=metrics.dialog.h-115&&metrics.controls.r<=metrics.stage.r+1&&metrics.controls.b<=metrics.stage.b+1,JSON.stringify(metrics));
 assert(colors[number-1].every((component,i)=>Math.abs(component-metrics.pixel[i])<15),JSON.stringify(metrics));
 assert.equal(await show.locator('a,input,select,form').count(),0,'no original link, zoom, search or number input in presentation');
 assert.equal(await page.locator('dialog.sc-ppt-presentation[open]').count(),1);
 return metrics;
}

async function testSize(browser,origin,width,plain){
 const small=width<768, fallback=width===320;
 const ctx=await browser.newContext({viewport:{width,height:small?800:900},deviceScaleFactor:small?2:1,
  isMobile:small,hasTouch:small,serviceWorkers:'block'});
 const page=await ctx.newPage(),errors=[],foreign=[];
 try{
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
   const href=new URL(route.request().url());
   if(href.origin!==origin&&!['data:','blob:'].includes(href.protocol)){foreign.push(href.origin);return route.abort();}
   return route.continue();
  });
  if(fallback)await page.addInitScript(()=>Object.defineProperty(document,'fullscreenEnabled',{configurable:true,value:false}));
  await page.goto(origin+'/tests/powerpoint_presentation_fixture.html'+(directOnly?'?direct-only':''));
  const block=n=>page.locator('[data-block-id="document-'+n+'"]');
  const [pptx,legacy,pdf]=[block(1),block(2),block(3)];
  const view=plain?pdf:width===390?legacy:pptx;
  await Promise.all((directOnly?[pdf]:[pptx,legacy,pdf]).map(getPageCount));
  await block(7).getByText('文档预览加载失败，请稍后重试。').waitFor();
  assert.equal(await page.getByRole('button',{name:'放映',exact:true}).count(),directOnly?1:3);
  for(const n of directOnly?[7]:[4,5,6,7])assert.equal(await block(n).getByRole('button',{name:'放映',exact:true}).count(),0);
  assert.equal(await page.getByRole('link',{name:'打开原文件',exact:true}).count(),0,'preview-only reader cannot download original');
  const zoom=view.getByRole('combobox',{name:'文档缩放'});
  const input=view.getByRole('spinbutton',{name:'文档页码'});
  const closeTools=view.getByRole('button',{name:'关闭文档工具',exact:true});
  const openTools=view.getByRole('button',{name:'更多文档工具',exact:true});
  const withZoom=async(doIt)=>{
   const opened=!await zoom.isVisible();
   if(opened)await openTools.click();
   try{return await doIt();}
   finally{if(opened)await closeTools.click();}
  };
  await input.fill('2');await input.press('Enter');
  await withZoom(()=>zoom.selectOption('1.25'));
  const trigger=view.getByRole('button',{name:'放映',exact:true});
  if(small)await trigger.tap();else await trigger.click();
  const show=page.getByRole('dialog',{name:'幻灯片放映'});
  await show.waitFor();
  const fullscreenState=()=>page.evaluate(()=>document.fullscreenElement?.classList.contains('sc-ppt-surface')||false);
  if(fallback)assert.equal(await fullscreenState(),false);
  else await until(fullscreenState,'Browser did not enter native fullscreen');
  const start=await sheet(page,show,2,plain);
  if(artifacts)await page.screenshot({path:path.join(artifacts,`presentation-${plain?'pdf':'office'}-${width}-slide-2.png`)});
  assert.equal(await trigger.evaluate(e=>{e.focus();return e===document.activeElement;}),false,'ordinary preview cannot receive focus while presenting');
   assert.equal(await trigger.getAttribute('aria-label'),'放映','icon-only launch button keeps its accessible name');
   const controls=show.getByRole('group',{name:'幻灯片控制',exact:true});
   const prev=show.getByRole('button',{name:'上一张幻灯片',exact:true});
   const next=show.getByRole('button',{name:'下一张幻灯片',exact:true});
   const exit=show.getByRole('button',{name:'退出放映',exact:true});
   const full=show.getByRole('button',{name:fallback?'进入浏览器全屏':'退出浏览器全屏',exact:true});
   for(const [button,label] of [[prev,'上一张幻灯片'],[next,'下一张幻灯片'],[exit,'退出放映'],
    [full,fallback?'进入浏览器全屏':'退出浏览器全屏']]){
    assert.equal(await button.getAttribute('aria-label'),label,'icon-only controls keep their accessible names');
    const box=await button.boundingBox(),expected=small?44:32;
    assert(Math.abs(box.width-expected)<1&&Math.abs(box.height-expected)<1,JSON.stringify({label,box,expected}));
   }
   if(!small){
    await page.mouse.move(width/2,100);
    const opacity=()=>controls.evaluate(element=>Number(getComputedStyle(element).opacity));
    await until(async()=>Math.abs(await opacity()-.65)<.02,'floating controls remain translucent away from hover');
    await controls.hover();
    await until(async()=>(await opacity())>.98,'hover reveals floating controls');
    await page.mouse.move(width/2,100);
    await until(async()=>Math.abs(await opacity()-.65)<.02,'floating controls return to translucent state');
   }
  if(!small){
   const scrollBefore=await page.evaluate(()=>window.scrollY);
   await page.mouse.move(width/2,150);await page.mouse.wheel(0,360);
   assert.equal(await page.evaluate(()=>window.scrollY),scrollBefore,'wheel does not scroll ordinary preview beneath the presenter');
   await sheet(page,show,2,plain);
  }
  if(small)await next.tap();else await page.keyboard.press('Space');
  await sheet(page,show,3,plain);assert(await next.isDisabled());
  await page.keyboard.press('ArrowLeft');await sheet(page,show,2,plain);
  if(small)await prev.tap();else await page.keyboard.press('ArrowLeft');
  await sheet(page,show,1,plain);assert(await prev.isDisabled());
  if(small){
   const cdp=await ctx.newCDPSession(page),y=280;
   const swipe=async(x1,x2)=>{
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:x1,y}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x2,y}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
   };
   await swipe(150,65);await sheet(page,show,2,plain);
   await swipe(65,150);await sheet(page,show,1,plain);
  }
  // Real keyboard focus must stay within the presentation at both boundaries.
  // Do not re-focus the surface from the fixture: that masks a disabled button dropping focus.
  const surface=show.locator('.sc-ppt-surface');
  await next.focus();await page.keyboard.press('Space');await sheet(page,show,2,plain);
  assert(await next.evaluate(e=>document.activeElement===e),'an enabled paging button keeps focus');
  await page.keyboard.press('Enter');await sheet(page,show,3,plain);
  assert(await next.isDisabled());assert(await surface.evaluate(e=>document.activeElement===e),'last slide keeps shortcuts focused');
  await page.keyboard.press('ArrowLeft');await sheet(page,show,2,plain);
  await prev.focus();await page.keyboard.press('Enter');await sheet(page,show,1,plain);
  assert(await prev.isDisabled());assert(await surface.evaluate(e=>document.activeElement===e),'first slide keeps shortcuts focused');
  await page.keyboard.press('ArrowRight');await sheet(page,show,2,plain);
  await page.keyboard.press('Home');await sheet(page,show,1,plain);
  // Pointer controls do not replace click-to-advance on a real slide canvas.
  const initialSlide=show.getByRole('img',{name:'第 1 张幻灯片',exact:true});
  if(small){
   await initialSlide.tap();await sheet(page,show,1,plain);
  }else{
   await initialSlide.click({modifiers:['Shift']});await sheet(page,show,1,plain);
   const box=await initialSlide.boundingBox(),x=box.x+box.width/2,y=box.y+box.height/2;
   await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+32,y,{steps:4});
   await page.mouse.move(x,y,{steps:4});await page.mouse.up();
   await sheet(page,show,1,plain);
   await initialSlide.click();await sheet(page,show,2,plain);
   await page.keyboard.press('PageUp');await sheet(page,show,1,plain);
  }
  if(!fallback){
   await show.getByRole('button',{name:'退出浏览器全屏'}).click();
   await until(async()=>!await fullscreenState(),'Native fullscreen did not exit');
   await sheet(page,show,1,plain);
   await show.getByRole('button',{name:'进入浏览器全屏'}).click();
   await until(fullscreenState,'Native fullscreen toggle did not reenter');
   await sheet(page,show,1,plain);
  }
  if(small)await show.getByRole('button',{name:'退出放映',exact:true}).tap();else await page.keyboard.press('Escape');
  await show.waitFor({state:'hidden'});
  await until(async()=>await trigger.evaluate(e=>e===document.activeElement),'focus did not return to launch button');
  assert.equal(await input.inputValue(),'1','closing returns to last shown slide');
  assert.equal(await withZoom(()=>zoom.inputValue()),'1.25','presentation must not change ordinary preview zoom');
  const search=view.getByRole('searchbox');
  if(!await search.isVisible()){
   if(await openTools.isVisible())await openTools.click();
   await view.getByRole('button',{name:'全文搜索',exact:true}).click();
   await search.waitFor();
   if(plain){
    await search.fill('SmartCourse Plain PDF Page 3');await search.press('Enter');
    await view.getByRole('button',{name:/第 3 页/}).click();
    await search.waitFor({state:'hidden'});
    assert.equal(await input.inputValue(),'3');
    await input.fill('1');await input.press('Enter');
   }else await closeTools.click();
  }else assert.equal(await search.count(),1);
  assert.equal(await fullscreenState(),false);
  if(!small){
   const standard=view.getByRole('button',{name:'全屏阅读',exact:true});
   const actualStandard=await standard.isVisible();
   if(actualStandard)await standard.click();
   else await page.getByRole('button',{name:'普通查看器全屏'}).click();
   const ownsReading=()=>view.locator('.pdf-viewer').evaluate((el,actual)=>
    document.fullscreenElement===(actual?el:el.closest('#ordinary-preview-shell')),actualStandard);
   await until(ownsReading,'ordinary fullscreen missing');
   await trigger.click();await show.waitFor();await sheet(page,show,1,plain);
   assert(await ownsReading(),'presenter must not steal existing fullscreen');
   await show.getByRole('button',{name:'退出放映',exact:true}).click();await show.waitFor({state:'hidden'});
   assert(await ownsReading(),'exiting presenter must not exit an unrelated fullscreen owner');
   await page.evaluate(()=>document.exitFullscreen());
  }
  if(small){
   const reader=view.getByRole('region',{name:'文档阅读区',exact:true});
   await view.getByRole('separator',{name:'调整文档阅读区高度'}).press('Home');
   await input.fill('2');await input.press('Enter');
   await reader.locator('canvas[aria-label="第 2 页"]').waitFor();
   await trigger.scrollIntoViewIfNeeded();
   const scrollTop=()=>reader.evaluate(el=>el.scrollTop);
   const pageStart=await scrollTop();
   await reader.evaluate(el=>{el.scrollTop+=110;});
   await until(async()=>await scrollTop()>=pageStart+100,'fixture could not scroll within page 2');
   const before=await scrollTop();
   await trigger.tap();await sheet(page,show,2,plain);
   const portrait=page.viewportSize(),landscape={width:844,height:390};
    // Keep Chromium's native fullscreen window intact; rotate the emulated
    // mobile device, not the OS window that owns document.fullscreenElement.
    const cdp=await ctx.newCDPSession(page);
    // Observe real frames while the same slide is redrawn, not just the final paint.
    // A visible canvas whose backing dimensions were reset can flash white.
    await show.getByRole('img',{name:'第 2 张幻灯片',exact:true}).evaluate(canvas=>{
     let id=0,samples=0,blank=0,firstSize=canvas.width+':'+canvas.height,changed=false;
     const probe=()=>{
      if(canvas.isConnected&&!canvas.hidden){
       const pixel=canvas.getContext('2d').getImageData(
        Math.floor(canvas.width*.07),Math.floor(canvas.height*.07),1,1).data;
       samples++;
       if(pixel[3]===0||pixel[0]>230&&pixel[1]>230&&pixel[2]>230)blank++;
       changed||=firstSize!==canvas.width+':'+canvas.height;
      }
      id=requestAnimationFrame(probe);
     };
     id=requestAnimationFrame(probe);
     window.stopSlideRotationProbe=()=>{
      cancelAnimationFrame(id);
      delete window.stopSlideRotationProbe;
      return {samples,blank,changed};
     };
    });
    const rotate=async({width,height},type,angle)=>{
     await cdp.send('Emulation.setDeviceMetricsOverride',{
      width,height,screenWidth:width,screenHeight:height,deviceScaleFactor:2,mobile:true,
      screenOrientation:{type,angle},
     });
     await until(()=>show.evaluate((el,w)=>Math.abs(el.getBoundingClientRect().width-w)<2,width),'slideshow did not rotate to '+type);
     assert.equal(await fullscreenState(),!fallback,'rotation changed fullscreen ownership');
     await sheet(page,show,2,plain);
    };
    await rotate(landscape,'landscapePrimary',90);
    await rotate(portrait,'portraitPrimary',0);
    const rotationPaints=await page.evaluate(()=>window.stopSlideRotationProbe());
    assert(rotationPaints.samples>0&&rotationPaints.changed,'rotation probe must observe real canvas resizing');
    assert.equal(rotationPaints.blank,0,'resizing must not expose a blank presentation frame');
    await cdp.detach();
   if(fallback)await show.getByRole('button',{name:'退出放映',exact:true}).tap();
   else await page.evaluate(()=>document.exitFullscreen());
   await show.waitFor({state:'hidden'});
   await until(async()=>await trigger.evaluate(e=>e===document.activeElement),'focus did not return after rotation');
   assert.equal(await input.inputValue(),'2');
   assert(Math.abs(await scrollTop()-before)<=2,'returning to the same slide preserves the reading offset');
   if(plain&&width===390){
    // Native fullscreen exit may report another reader width after restoring focus.
    // Deliver a real late ResizeObserver update even on runners that never race.
    const oldWidth=await reader.evaluate(el=>el.clientWidth);
    await view.evaluate(el=>{el.style.width=(el.clientWidth-24)+'px';});
    await until(()=>reader.evaluate((el,old)=>el.clientWidth<old,oldWidth),'reader did not remeasure after late fullscreen layout');
    await reader.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))));
    assert(Math.abs(await scrollTop()-before)<=2,'late fullscreen layout must preserve the resumed reading offset');
    assert.equal(await input.inputValue(),'2');
    await view.evaluate(el=>el.style.removeProperty('width'));
   }
  }
  assert.deepEqual(errors,[]);assert.deepEqual(foreign,[]);
  console.log('PASS',plain?'direct PDF':'Office conversion',width,fallback?'viewport fallback':'native fullscreen',JSON.stringify(start));
 }finally{await ctx.close();}
}

(async()=>{
 if(!fixtures&&!directOnly)throw Error('Set SC_PPT_PRESENTATION_FIXTURES to the directory created by make_powerpoint_presentation_fixture.py');
 if(directOnly)console.log('DIRECT PDF ONLY: Office conversion scenarios omitted; this is not the full presentation gate.');
 if(artifacts)fs.mkdirSync(artifacts,{recursive:true});
 const pdf=directOnly?undefined:fs.readFileSync(path.join(fixtures,'sc-slides.pdf'));
 const legacyPdf=directOnly?undefined:fs.readFileSync(path.join(fixtures,'legacy-pdf/sc-slides.pdf'));
 const plainPdf=plainPdfFixture();
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-powerpoint-browser-'));
 let originalRequests=0,unexpectedOfficeRequests=0;
 const mock={name:'converted-office-fixture',configureServer(vite){
  vite.middlewares.use((req,res,next)=>{
   const url=new URL(req.url,'http://127.0.0.1'),match=/^\/api\/v1\/assets\/([^/]+)(?:\/(metadata|preview))?$/.exec(url.pathname);
   if(!match)return next();
   const index=media.findIndex((_,i)=>match[1]===id(i+1));
   if(index<0){res.writeHead(404);return res.end();}
    if(directOnly&&index!==2&&index!==6){unexpectedOfficeRequests++;res.writeHead(404);return res.end();}
   if(match[2]==='metadata'){
    res.writeHead(200,{'content-type':'application/json'});
    return res.end(JSON.stringify({id:match[1],state:'ready',media_type:media[index],preview_ready:index!==4,metadata:{}}));
   }
   if(match[2]==='preview'){res.writeHead(200,{'content-type':'application/pdf'});return res.end(index===1?legacyPdf:index===2?plainPdf:index===6?'Invalid PDF fixture':pdf);}
   originalRequests++;res.writeHead(403);return res.end();
  });
 }};
 const vite=await createServer({configFile:false,root,cacheDir,plugins:[mock,react()],
  optimizeDeps:{entries:['tests/powerpoint_presentation_fixture.html']},
  server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[root,fs.realpathSync(path.join(root,'node_modules'))]}}});
 let browser;
 try{
  await vite.listen();
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
  const origin='http://127.0.0.1:'+vite.httpServer.address().port;
  for(const plain of directOnly?[true]:[false,true])for(const width of [1440,390,320])await testSize(browser,origin,width,plain);
  for(const plain of directOnly?[true]:[false,true]){
   const page=await browser.newPage({viewport:{width:900,height:800}});
   try{
    const asset=id(plain?3:1);
    await page.goto(origin+'/tests/powerpoint_presentation_fixture.html?legacy='+(plain?'pdf':'ppt')+'&download');
    await getPageCount(page.locator('.pdf-viewer').first());
    assert.equal(await page.locator('a[href="/api/v1/assets/'+asset+'"]').count(),1);
    await page.getByRole('button',{name:'放映',exact:true}).click();
    const show=page.getByRole('dialog',{name:'幻灯片放映'});
    await sheet(page,show,1,plain);
    await page.evaluate(()=>window.dispatchEvent(new Event('test-document-revoked')));
    await show.waitFor({state:'hidden'});
    await until(()=>page.evaluate(()=>!document.fullscreenElement),'revoking access releases fullscreen');
    assert.equal(await page.locator('a[href="/api/v1/assets/'+asset+'"]').count(),0);
    assert.equal(await page.getByRole('button',{name:'放映',exact:true}).count(),0);
   }finally{await page.close();}
  }
  assert.equal(originalRequests,0);
   if(directOnly)assert.equal(unexpectedOfficeRequests,0,'PDF-only gate must not request Office metadata or preview bytes');
  console.log('PASS legacy learning document, previously allowed original link unchanged, and revocation exits; no original bytes requested');
 }finally{await browser?.close();await vite.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
