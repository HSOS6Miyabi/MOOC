'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const draftId='00000000-0000-4000-8000-000000000701',publishedId='00000000-0000-4000-8000-000000000702';

async function syntheticWebm(browser){
 const page=await browser.newPage();
 try{return Buffer.from(await page.evaluate(async()=>{
  const canvas=document.createElement('canvas');canvas.width=96;canvas.height=54;
  const ctx=canvas.getContext('2d'),stream=canvas.captureStream(10),parts=[];
  if(!MediaRecorder.isTypeSupported('video/webm;codecs=vp8'))throw Error('fixture VP8 recorder unavailable');
  const recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'});
  recorder.ondataavailable=e=>{if(e.data.size)parts.push(e.data);};
  const stopped=new Promise(resolve=>recorder.onstop=resolve);let frame=0;
  const paint=()=>{ctx.fillStyle=frame++%2?'#183652':'#204862';ctx.fillRect(0,0,96,54);ctx.fillStyle='#cadff3';ctx.fillRect(8,8,80,38);};
  paint();recorder.start(250);const timer=setInterval(paint,100);
  await new Promise(resolve=>setTimeout(resolve,3000));recorder.stop();await stopped;clearInterval(timer);stream.getTracks().forEach(t=>t.stop());
  return Array.from(new Uint8Array(await new Blob(parts,{type:'video/webm'}).arrayBuffer()));
 }));}finally{await page.close();}
}
function asset(id,name,size){return {id,name,url:'/api/v1/assets/'+id,media_type:'video/webm',state:'ready',size,metadata:{codec:'vp8'}};}
async function checkPreview(page,container,{width,name,other}){
 const video=container.locator('video.discussion-video');await video.waitFor();
 const grip=container.getByRole('separator',{name});
 assert.equal(await grip.count(),1,`missing independent discussion video height grip: ${name}`);
 await video.evaluate(async v=>{v.muted=true;await v.play();});
 await page.waitForFunction(v=>v.currentTime>.12,await video.elementHandle());
 const original=await video.elementHandle(),snapshot=await video.evaluate(v=>{v.pause();return {time:v.currentTime,src:v.currentSrc,initial:v.getBoundingClientRect().height};});
 assert.ok(snapshot.time>.1&&snapshot.src&&snapshot.initial>0&&snapshot.initial<=300.5,'native default height/played fixture');
 const otherHeight=await other.evaluate(v=>v.getBoundingClientRect().height);
 await grip.scrollIntoViewIfNeeded();const gb=await grip.boundingBox();assert.ok(gb&&gb.width>=44&&gb.height>=(width===1440?24:44));
 await grip.press('Home');assert.ok(Math.abs(await video.evaluate(v=>v.getBoundingClientRect().height)-180)<=2);
 await grip.press('ArrowDown');assert.ok(Math.abs(await video.evaluate(v=>v.getBoundingClientRect().height)-212)<=2);
 await grip.press('End');const limit=Number(await grip.getAttribute('aria-valuemax'));
 assert.ok(Math.abs(await video.evaluate(v=>v.getBoundingClientRect().height)-limit)<=2);
 if(width!==1440)assert.ok(limit<=800-72);
 assert.equal(await video.evaluate((v,old)=>v===old,original),true,'resize remounts video');
 assert.equal(await video.evaluate(v=>v.currentSrc),snapshot.src,'resize replaces playback source');
 assert.ok(Math.abs(await video.evaluate(v=>v.currentTime)-snapshot.time)<.075,'resize loses playback position');
 assert.equal(await video.evaluate(v=>v.paused),true);
 assert.equal(await video.evaluate(v=>getComputedStyle(v).objectFit),'contain');
 assert.ok(Math.abs(await other.evaluate(v=>v.getBoundingClientRect().height)-otherHeight)<=1,'other attachment resizes together');
 await grip.press('Enter');assert.ok(Math.abs(await video.evaluate(v=>v.getBoundingClientRect().height)-snapshot.initial)<=2,'reset does not restore compact default');
 if(width===1440){await grip.scrollIntoViewIfNeeded();const b=await grip.boundingBox();assert.ok(b);await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2,b.y+b.height/2+48);await page.mouse.up();assert.ok(Math.abs(await video.evaluate(v=>v.getBoundingClientRect().height)-Math.max(180,snapshot.initial+48))<=3,'pointer resize did not change actual video height');await grip.press('Enter');}
 assert.equal(await video.evaluate((v,old)=>v===old,original),true);assert.ok(Math.abs(await video.evaluate(v=>v.currentTime)-snapshot.time)<.075);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'viewport horizontally overflows');
 await original.dispose();
}
async function main(){
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const root=path.resolve(__dirname,'..'),deps=fs.realpathSync(path.join(root,'node_modules')),cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-discussion-video-height-'));
 const server=await createServer({configFile:false,root,cacheDir,plugins:[react()],optimizeDeps:{entries:['tests/discussion_upload_picker_mock.html']},server:{host:'127.0.0.1',port:0,strictPort:false,hmr:false,fs:{allow:[root,deps]}}});
 let browser;
 try{
  await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  const bytes=await syntheticWebm(browser);assert.ok(bytes.length>128);
  const draft=asset(draftId,'draft-fixture.webm',bytes.length),published=asset(publishedId,'published-fixture.webm',bytes.length);
  for(const width of [1440,390,320])for(const theme of ['light','dark']){
   const context=await browser.newContext({viewport:{width,height:width===1440?900:800},hasTouch:width!==1440,isMobile:width!==1440,serviceWorkers:'block'}),page=await context.newPage();
   try{
    page.setDefaultTimeout(12000);const errors=[],foreign=[];let mutations=0;
    page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(({draft,theme})=>{localStorage.setItem('smartcourse-discussion-draft:'+JSON.stringify(['fixture-user','fixture-class',null,'class']),JSON.stringify({body:'Synthetic draft only',images:[draft]}));document.addEventListener('DOMContentLoaded',()=>{document.documentElement.dataset.themeSurface='workspace';document.documentElement.dataset.theme=theme;});},{draft,theme});
    await page.route('**/*',route=>{
     const req=route.request(),url=new URL(req.url());
     if(url.origin!==origin&&url.protocol!=='data:'&&url.protocol!=='blob:'){foreign.push(url.origin);return route.abort();}
     if(url.origin!==origin||!url.pathname.startsWith('/api/v1/'))return route.continue();
     if(req.method()!=='GET'){mutations++;return route.fulfill({status:405,body:'fixture read-only'});}
     if(url.pathname==='/api/v1/classes/fixture-class/comments')return route.fulfill({json:{items:[{id:'fixture-comment',author_id:'another-fixture-user',author_name:'Synthetic author',parent_id:null,body:'Synthetic published video',deleted:false,created_at:'2026-01-01T00:00:00Z',images:[published]}],attachment_max_bytes:1024*1024,more:false,next_before:null}});
     if(url.pathname==='/api/v1/me')return route.fulfill({json:{upload_max_mib:1}});
     const found=[draft,published].find(a=>url.pathname===a.url||url.pathname===a.url+'/metadata');
     if(found&&url.pathname.endsWith('/metadata'))return route.fulfill({json:found});
     if(found){const range=/^bytes=(\d+)-(\d*)$/.exec(req.headers().range||'');if(range){const start=Number(range[1]),end=Math.min(bytes.length-1,range[2]?Number(range[2]):bytes.length-1);if(start>=bytes.length)return route.fulfill({status:416,headers:{'content-range':`bytes */${bytes.length}`}});return route.fulfill({status:206,contentType:'video/webm',headers:{'accept-ranges':'bytes','content-range':`bytes ${start}-${end}/${bytes.length}`},body:bytes.subarray(start,end+1)});}return route.fulfill({status:200,contentType:'video/webm',headers:{'accept-ranges':'bytes'},body:bytes});}
     return route.fulfill({json:{}});
    });
    await page.goto(origin+'/tests/discussion_upload_picker_mock.html');
    const draftPanel=page.locator('.comment-compose'),publishedPanel=page.locator('#discussion-comment-fixture-comment');
    const draftVideo=draftPanel.locator('video.discussion-video'),publishedVideo=publishedPanel.locator('video.discussion-video');await draftVideo.waitFor();await publishedVideo.waitFor();
    await checkPreview(page,draftPanel,{width,name:'\u89c6\u9891\u9644\u4ef6\u9ad8\u5ea6\uff1adraft-fixture.webm',other:publishedVideo});
    await checkPreview(page,publishedPanel,{width,name:'\u89c6\u9891\u9644\u4ef6\u9ad8\u5ea6\uff1apublished-fixture.webm',other:draftVideo});
    await draftPanel.getByRole('button',{name:'\u79fb\u9664\u9644\u4ef6\uff1a'+draft.name,exact:true}).click();await draftVideo.waitFor({state:'hidden'});await publishedVideo.waitFor();
    assert.equal(mutations,0);assert.deepEqual(foreign,[]);assert.deepEqual(errors,[]);console.log('PASS discussion video height '+width+' '+theme+': draft and published independently resize/reset, native node/time retained, remove unchanged, no mutations');
   }finally{await context.close();}
  }
 }finally{await browser?.close();await server.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
