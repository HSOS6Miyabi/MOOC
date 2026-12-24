'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const videoId='00000000-0000-4000-8000-000000000801',imageId='00000000-0000-4000-8000-000000000802';
async function syntheticWebm(browser){
 const page=await browser.newPage();try{return Buffer.from(await page.evaluate(async()=>{
  const canvas=document.createElement('canvas');canvas.width=96;canvas.height=54;const ctx=canvas.getContext('2d'),stream=canvas.captureStream(10),parts=[];
  if(!MediaRecorder.isTypeSupported('video/webm;codecs=vp8'))throw Error('fixture VP8 unsupported');
  const rec=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'});rec.ondataavailable=e=>{if(e.data.size)parts.push(e.data);};const stopped=new Promise(r=>rec.onstop=r);let frame=0;
  const paint=()=>{ctx.fillStyle=frame++%2?'#183652':'#204862';ctx.fillRect(0,0,96,54);ctx.fillStyle='#cadff3';ctx.fillRect(8,8,80,38);};paint();rec.start(250);const timer=setInterval(paint,100);await new Promise(r=>setTimeout(r,3000));rec.stop();await stopped;clearInterval(timer);stream.getTracks().forEach(t=>t.stop());return Array.from(new Uint8Array(await new Blob(parts,{type:'video/webm'}).arrayBuffer()));
 }));}finally{await page.close();}
}
function metrics(video){return video.evaluate(v=>{const row=v.closest('.question-attachment,.question-attachment-editor .image-list>div'),vr=v.getBoundingClientRect(),rr=row.getBoundingClientRect();return {videoWidth:vr.width,rowWidth:rr.width,height:vr.height};});}
async function check(page,section,other,width,source){
 const video=section.locator('video');await video.waitFor();const grip=section.getByRole('separator',{name:'\u89c6\u9891\u9644\u4ef6\u9ad8\u5ea6\uff1afixture-video.webm'});
 assert.equal(await grip.count(),1,'missing question-video height grip');
 const initial=await metrics(video);assert.ok(initial.videoWidth>=initial.rowWidth-40&&initial.videoWidth>=150,`video constrained to thumbnail cell ${JSON.stringify(initial)}`);
 await video.evaluate(async v=>{v.muted=true;await v.play();});await page.waitForFunction(v=>v.currentTime>.12,await video.elementHandle());
 const handle=await video.elementHandle(),before=await video.evaluate(v=>{v.pause();return {src:v.currentSrc,time:v.currentTime,height:v.getBoundingClientRect().height};});
 assert.equal(new URL(before.src).pathname,source,'authorized video source was substituted');assert.ok(before.height<=300.5);
 const otherHeight=await other.evaluate(v=>v.getBoundingClientRect().height);await grip.scrollIntoViewIfNeeded();const bounds=await grip.boundingBox();assert.ok(bounds.width>=44&&bounds.height>=(width===1440?24:44));
 await grip.press('Home');assert.ok(Math.abs(await video.evaluate(v=>v.getBoundingClientRect().height)-180)<=2);
 await grip.press('ArrowDown');assert.ok(Math.abs(await video.evaluate(v=>v.getBoundingClientRect().height)-212)<=2);
 await grip.press('End');const limit=Number(await grip.getAttribute('aria-valuemax'));assert.ok(Math.abs(await video.evaluate(v=>v.getBoundingClientRect().height)-limit)<=2);if(width!==1440)assert.ok(limit<=800-72);
 assert.equal(await video.evaluate((v,old)=>v===old,handle),true);assert.equal(await video.evaluate(v=>v.currentSrc),before.src);assert.equal(await video.evaluate(v=>v.paused),true);assert.ok(Math.abs(await video.evaluate(v=>v.currentTime)-before.time)<.075);assert.equal(await video.evaluate(v=>getComputedStyle(v).objectFit),'contain');assert.ok(Math.abs(await other.evaluate(v=>v.getBoundingClientRect().height)-otherHeight)<=1);
 await grip.press('Enter');assert.ok(Math.abs(await video.evaluate(v=>v.getBoundingClientRect().height)-before.height)<=2,'reset compact default');
 if(width===1440){await grip.scrollIntoViewIfNeeded();const g=await grip.boundingBox();await page.mouse.move(g.x+g.width/2,g.y+g.height/2);await page.mouse.down();await page.mouse.move(g.x+g.width/2,g.y+g.height/2+48);await page.mouse.up();assert.ok(Math.abs(await video.evaluate(v=>v.getBoundingClientRect().height)-Math.max(180,before.height+48))<=3);await grip.press('Enter');}
 assert.equal(await video.evaluate((v,old)=>v===old,handle),true);assert.ok(Math.abs(await video.evaluate(v=>v.currentTime)-before.time)<.075);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);await handle.dispose();
}
async function main(){
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');const root=path.resolve(__dirname,'..'),deps=fs.realpathSync(path.join(root,'node_modules')),cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-question-video-height-'));
 const server=await createServer({configFile:false,root,cacheDir,plugins:[react()],optimizeDeps:{entries:['tests/question_attachment_video_height_fixture.html']},server:{host:'127.0.0.1',port:0,strictPort:false,hmr:false,fs:{allow:[root,deps]}}});let browser;
 try{await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});const bytes=await syntheticWebm(browser),png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP4z8DwHwgbGMA0EAEAPdkHevpJ8dsAAAAASUVORK5CYII=','base64');assert.ok(bytes.length>128);
  for(const width of [1440,390,320])for(const theme of ['light','dark']){
   const ctx=await browser.newContext({viewport:{width,height:width===1440?900:800},hasTouch:width!==1440,isMobile:width!==1440,serviceWorkers:'block'}),page=await ctx.newPage();
   try{page.setDefaultTimeout(15000);const errors=[],foreign=[],mediaRequests=[];let mutations=0;page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',route=>{const req=route.request(),u=new URL(req.url());if(u.origin!==origin&&u.protocol!=='data:'&&u.protocol!=='blob:'){foreign.push(u.origin);return route.abort();}if(u.origin!==origin||!u.pathname.startsWith('/api/v1/'))return route.continue();if(req.method()!=='GET'){mutations++;return route.fulfill({status:405,body:'synthetic read-only'});}
    if(u.pathname==='/api/v1/classes/fixture-class'||u.pathname==='/api/v1/me')return route.fulfill({json:{upload_max_mib:20}});
    const teacher='/api/v1/assets/'+videoId,student='/api/v1/attempts/fixture-attempt/assets/'+videoId;
    if(u.pathname===teacher||u.pathname===student){mediaRequests.push(u.pathname);const range=/^bytes=(\d+)-(\d*)$/.exec(req.headers().range||'');if(range){const start=Number(range[1]),end=Math.min(bytes.length-1,range[2]?Number(range[2]):bytes.length-1);if(start>=bytes.length)return route.fulfill({status:416,headers:{'content-range':`bytes */${bytes.length}`}});return route.fulfill({status:206,contentType:'video/webm',headers:{'accept-ranges':'bytes','content-range':`bytes ${start}-${end}/${bytes.length}`},body:bytes.subarray(start,end+1)});}return route.fulfill({status:200,contentType:'video/webm',headers:{'accept-ranges':'bytes'},body:bytes});}
    if(u.pathname==='/api/v1/assets/'+imageId||u.pathname==='/api/v1/attempts/fixture-attempt/assets/'+imageId)return route.fulfill({status:200,contentType:'image/png',body:png});return route.fulfill({json:{}});
   });await page.goto(origin+'/tests/question_attachment_video_height_fixture.html?theme='+theme);const teacher=page.getByRole('region',{name:'Synthetic teacher attachment preview'}),student=page.getByRole('region',{name:'Synthetic attempt attachment preview'});const tv=teacher.locator('video'),sv=student.locator('video');await tv.waitFor();await sv.waitFor();const t=await metrics(tv),s=await metrics(sv);console.log('ATTACHMENT_LAYOUT '+width+' '+theme+' '+JSON.stringify({teacher:t,attempt:s,teacherGrips:await teacher.getByRole('separator').count(),attemptGrips:await student.getByRole('separator').count()}));
    assert.ok(t.videoWidth>=t.rowWidth-40&&s.videoWidth>=s.rowWidth-40,'question videos are trapped in thumbnail columns');
    await check(page,teacher,sv,width,'/api/v1/assets/'+videoId);await check(page,student,tv,width,'/api/v1/attempts/fixture-attempt/assets/'+videoId);
    const link=student.getByRole('link',{name:'\u9884\u89c8',exact:true});assert.equal(await link.getAttribute('href'),'/api/v1/attempts/fixture-attempt/assets/'+videoId+'/preview');
    assert.ok(await teacher.getByAltText('fixture-image.png').isVisible());assert.ok(await student.getByAltText('fixture-image.png').isVisible());
    await teacher.getByRole('button',{name:'\u79fb\u9664\u9644\u4ef6 fixture-video.webm',exact:true}).click();await tv.waitFor({state:'hidden'});await sv.waitFor();assert.ok(await teacher.getByAltText('fixture-image.png').isVisible());assert.ok(await teacher.getByText('fixture-file.txt',{exact:true}).isVisible());assert.ok(mediaRequests.includes('/api/v1/assets/'+videoId)&&mediaRequests.includes('/api/v1/attempts/fixture-attempt/assets/'+videoId));assert.equal(mutations,0);assert.deepEqual(foreign,[]);assert.deepEqual(errors,[]);console.log('PASS '+width+' '+theme+' teacher/attempt preview full width, independent height/reset, native node/time, exact authorized URL, other attachments/removal preserved; no mutations');
   }finally{await ctx.close();}
  }
 }finally{await browser?.close();await server.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
