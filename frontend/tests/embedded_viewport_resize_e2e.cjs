'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const net=require('node:net');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

async function main(){
 const {createServer}=await import('vite');
 const {default:react}=await import('@vitejs/plugin-react');
 const pdf=fs.readFileSync(path.join(__dirname,'fixtures/pdfjs-preview-sample.pdf'));
 let originalReads=0;
 const plugin={name:'embedded-height-synthetic',configureServer(vite){
  vite.middlewares.use((req,res,next)=>{
   const pathname=new URL(req.url,'http://localhost').pathname;
   const json=value=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(value));};
   if(pathname==='/api/v1/assets/height-doc-asset/metadata')return json({id:'height-doc-asset',state:'ready',media_type:'application/pdf',preview_ready:true,metadata:{worksheet_previews:[{name:'预算',rows:Array.from({length:60},(_,i)=>[i+1,'合成数据','一段较长的合成文本用于滚动和换行'])},{name:'记录',rows:Array.from({length:40},(_,i)=>[i+1,'另一工作表'])}]}});
   if(pathname==='/api/v1/assets/height-doc-asset/preview'){res.writeHead(200,{'content-type':'application/pdf'});return res.end(pdf);}
   if(pathname==='/api/v1/classes/height-class/progress')return json({items:[{item_id:'height-doc',revision:1,completed:false,active_seconds:70,watched_ratio:0,last_position:0}]});
   if(pathname==='/api/v1/classes/height-class/items/height-doc/learning')return json({completed:false,active_seconds:70,watched_ratio:0,last_position:0});
   if(pathname==='/api/v1/assets/height-doc-asset'||pathname==='/api/v1/assets/height-ppt'){originalReads++;res.writeHead(404);return res.end();}
   if(pathname.startsWith('/api/')){res.writeHead(404);return res.end();}
   next();
  });
 }};
 const port=await new Promise((resolve,reject)=>{const reservation=net.createServer();reservation.on('error',reject);reservation.listen(0,'127.0.0.1',()=>{const port=reservation.address().port;reservation.close(error=>error?reject(error):resolve(port));});});
 const server=await createServer({configFile:false,root:path.resolve(__dirname,'..'),plugins:[react(),plugin],server:{host:'127.0.0.1',port,strictPort:true}});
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
   await input.fill('2');await input.press('Enter');
   await zoom.selectOption('1.25');
   const originalNode=await area.elementHandle();
   const anchor=await area.evaluate(e=>e.scrollTop);assert.ok(anchor>0,'page two anchor');
   await grip.focus();await grip.press('Home');
   await area.evaluate(e=>{if(Math.abs(e.getBoundingClientRect().height-180)>2)throw Error('Home not 180');});
   await grip.press('ArrowDown');
   assert.ok(Math.abs(await area.evaluate(e=>e.getBoundingClientRect().height)-212)<=2);
   assert.equal(await input.inputValue(),'2');assert.equal(await zoom.inputValue(),'1.25');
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
   await pdfView.getByLabel('全文搜索').fill('SmartCourse PDF.js Second Page Check');
   await pdfView.getByRole('button',{name:'搜索',exact:true}).click();
   const match=pdfView.locator('.pdf-search-results').getByRole('button',{name:/第 2 页/});await match.waitFor();await match.click();
   await pdfView.locator('canvas[aria-label="第 2 页"]').evaluate(canvas=>{if(!canvas.width)throw Error('page two canvas not rendered');});
   await pdfView.getByText('查看本页文本',{exact:true}).click();
   assert.match(await pdfView.locator('.pdf-text p').innerText(),/Second Page Check/);

   // Independent worksheet remains horizontally and vertically scrollable.
   const sheet=page.getByRole('region',{name:'预算工作表预览'}),sheetGrip=page.getByRole('separator',{name:'预算工作表预览高度'});
   await sheetGrip.focus();await sheetGrip.press('Home');await sheetGrip.press('ArrowDown');
   assert.ok(Math.abs(await sheet.evaluate(e=>e.getBoundingClientRect().height)-212)<=2);
   assert.ok(await sheet.evaluate(e=>e.scrollHeight>e.clientHeight));
   await page.getByRole('button',{name:'记录',exact:true}).click();
   assert.ok(Math.abs(await page.getByRole('region',{name:'记录工作表预览'}).evaluate(e=>e.getBoundingClientRect().height)-212)<=2);
   await page.getByRole('checkbox',{name:'自动换行'}).check();
   if(theme==='dark')assert.ok(await page.getByRole('region',{name:'记录工作表预览'}).locator('td').first().evaluate(e=>getComputedStyle(e).color!==getComputedStyle(e).backgroundColor),'dark worksheet text has visible contrasting surface');

   // Actual live synthetic 16:9 video, resize without element replacement or crop.
   const video=page.getByLabel('合成宽屏视频'),vg=page.getByRole('separator',{name:'调整合成视频高度'});
   await video.evaluate(e=>new Promise(resolve=>e.readyState>=1?resolve():e.addEventListener('loadedmetadata',resolve,{once:true})));
   const videoNode=await video.elementHandle();
   await vg.focus();await vg.press('Home');await vg.press('ArrowDown');
   assert.ok(Math.abs(await video.evaluate(e=>e.getBoundingClientRect().height)-212)<=2);
   assert.equal(await video.evaluate(e=>getComputedStyle(e).objectFit),'contain');
   assert.ok(await video.evaluate(e=>e.videoWidth/e.videoHeight===16/9));
   assert.ok(await video.evaluate((e,old)=>e===old&&e.controls,videoNode));
   await vg.scrollIntoViewIfNeeded();
   const b=await vg.boundingBox(),start=await video.evaluate(e=>e.getBoundingClientRect().height);
   if(width===1440){
    await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2,b.y+b.height/2+64,{steps:4});await page.mouse.up();
   }else{
    const cdp=await ctx.newCDPSession(page),x=b.x+b.width/2,y=b.y+b.height/2;
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y+64}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
   }
   assert.ok(await video.evaluate(e=>e.getBoundingClientRect().height)>=start+42,'pointer/touch drag expands video');
   await vg.press('Enter');assert.equal(await video.evaluate(e=>e.closest('.embedded-video-viewport').classList.contains('embedded-video-custom')),false);

   const link=page.getByRole('link',{name:'查看原文件',exact:true});
   assert.equal(await link.getAttribute('href'),'/api/v1/assets/height-doc-asset');
   assert.ok(await link.evaluate(e=>{const a=e.querySelector('svg').getBoundingClientRect(),b=e.querySelector('span').getBoundingClientRect();return Math.abs((a.top+a.bottom)/2-(b.top+b.bottom)/2)<2&&a.right<=b.left;}),'icon and label share one row');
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
    assert.equal(await page.getByRole('link',{name:'查看原文件',exact:true}).count(),0);
   }
   await ctx.close();
   console.log('PASS '+width+' '+theme+' PDF/PPT two pages, zoom/search, resize keyboard and drag, worksheet tabs, live video ratio, file link and zero-target label');
  }
  assert.equal(originalReads,0);
 }finally{await browser?.close();await server.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});