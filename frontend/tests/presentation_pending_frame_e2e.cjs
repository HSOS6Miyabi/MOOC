'use strict';
const assert=require('node:assert/strict');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.EDITOR_BASE||'http://127.0.0.1:5299';
assert.equal(new URL(origin).hostname,'127.0.0.1');
const pixels=canvas=>canvas.evaluate(async e=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',e.getContext('2d').getImageData(0,0,e.width,e.height).data))].join(','));
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-proxy-server']});
 let failures=0;
 try{for(const [width,mode] of [[320,'normal'],[1440,'normal'],[320,'race'],[320,'fail'],[1440,'fail'],[1440,'revoke'],[1440,'replace']]){
  const ctx=await browser.newContext({viewport:{width,height:900},hasTouch:width<500,isMobile:width<500,serviceWorkers:'block'}),p=await ctx.newPage(),unexpected=[],errors=[];
  p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(12000);
  if(width===320)await p.addInitScript(()=>Object.defineProperty(document,'fullscreenEnabled',{configurable:true,value:false}));
  await p.routeWebSocket('**/*',ws=>ws.close());
  await p.route('**/*',r=>{const req=r.request(),u=new URL(req.url());if((u.origin!==origin&&!['blob:','data:'].includes(u.protocol))||u.pathname.startsWith('/api/')||req.method()!=='GET'){unexpected.push('non-fixture traffic');return r.abort();}return r.continue()});
  try{
   await p.goto(origin+'/tests/presentation_pending_frame_fixture.html'+(mode==='fail'?'?fail':''));
   await p.locator('[data-pdf-page-count]').getByText('2',{exact:true}).waitFor();
   const trigger=p.getByRole('button',{name:'放映',exact:true});
   const touchFailure=width===320&&mode==='fail';
   if(touchFailure)await trigger.tap();else await trigger.click();
   const show=p.getByRole('dialog',{name:'幻灯片放映',exact:true});
   await show.waitFor();const canvas=show.locator('canvas');
   await show.getByRole('img',{name:'第 1 张幻灯片',exact:true}).waitFor();
   const painted=await pixels(canvas),old=await canvas.elementHandle();
   const nextButton=show.getByRole('button',{name:'下一张幻灯片'});
   if(touchFailure)await nextButton.tap();else await nextButton.click();
   await p.waitForFunction(()=>document.documentElement.dataset.fixturePendingSlide==='2');
   assert.equal(await canvas.isVisible(),true,'prior painted pixels remain available');
   assert.equal(await pixels(canvas),painted,'delayed second render must preserve previous complete pixels');
   assert.equal(await canvas.getAttribute('aria-label'),'第 1 张幻灯片','visible old pixels must not be described as new page');
   assert.equal(await show.getByRole('img',{name:'第 2 张幻灯片',exact:true}).count(),0);
   await show.getByRole('status').filter({hasText:'正在加载第 2 张幻灯片'}).waitFor();
   if(mode==='revoke'||mode==='replace'){
    await p.evaluate(mode=>window.dispatchEvent(new Event(mode==='revoke'?'fixture-revoke-slide':'fixture-replace-document')),mode);
    await show.waitFor({state:'hidden'});
    await p.waitForFunction(()=>!document.fullscreenElement);
    await p.evaluate(()=>window.dispatchEvent(new Event('fixture-release-slide')));
    await p.waitForFunction(()=>document.documentElement.dataset.fixtureReleaseObserved==='2');
    await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    assert.equal(await show.count(),0);
    assert.equal(await p.locator('html').getAttribute('data-fixture-render-slide'),null,'cancelled old document must not render after release');
    assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
    console.log(width,mode,'pending document released after revocation/replacement never paints PASS');
    continue;
   }
   if(mode==='race'){
    await show.getByRole('button',{name:'上一张幻灯片'}).click();
    await show.getByRole('img',{name:'第 1 张幻灯片',exact:true}).waitFor();
    await p.evaluate(()=>window.dispatchEvent(new Event('fixture-release-slide')));
    await p.waitForFunction(()=>document.documentElement.dataset.fixtureDeliveredSlide==='2');
    await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    assert.equal(await p.locator('html').getAttribute('data-fixture-render-slide'),null,'stale delayed page never starts rendering');
    assert.equal(await canvas.getAttribute('aria-label'),'第 1 张幻灯片');
    assert.equal(await pixels(canvas),painted);
    await show.getByRole('button',{name:'下一张幻灯片'}).click();
   }else{
    await p.evaluate(()=>window.dispatchEvent(new Event('fixture-release-slide')));
    if(mode==='fail'){
     await show.getByRole('alert').filter({hasText:'第 2 张幻灯片加载失败'}).waitFor();
     assert.equal(await canvas.isVisible(),false,'failed new page must not masquerade as rendered page');
     const reload=show.getByRole('button',{name:'重新加载',exact:true});
     if(touchFailure){
      await reload.tap();
     }else{
      const full=show.getByRole('button',{name:/^(进入浏览器全屏|退出浏览器全屏)$/});
      const last=await full.isEnabled()?full:show.getByRole('button',{name:'退出放映',exact:true});
      await last.focus();
      assert.equal(await last.evaluate(e=>e===document.activeElement),true,'start at last enabled presentation control');
      await p.keyboard.press('Tab');
      assert.equal(await reload.evaluate(e=>e===document.activeElement),true,'Tab wraps from the last control to retry');
      await p.keyboard.press('Shift+Tab');
      assert.equal(await last.evaluate(e=>e===document.activeElement),true,'Shift+Tab wraps from retry to the last control');
      await p.keyboard.press('Tab');
      assert.equal(await reload.evaluate(e=>e===document.activeElement),true,'retry stays keyboard reachable');
      await p.keyboard.press('Enter');
     }
    }
   }
   await show.getByRole('img',{name:'第 2 张幻灯片',exact:true}).waitFor();
   assert.notEqual(await pixels(canvas),painted,'new actual page pixels are painted before new label');
   assert.equal(await canvas.evaluate((e,prior)=>e===prior,old),true);
   assert.equal(await show.getByRole('status').filter({hasText:'正在加载第 2 张幻灯片'}).count(),0);
   if(touchFailure)await show.getByRole('button',{name:'退出放映',exact:true}).tap();
   else await p.keyboard.press('Escape');
   await show.waitFor({state:'hidden'});
   await p.waitForFunction(el=>document.activeElement===el,await trigger.elementHandle());
   assert.equal(await p.getByRole('spinbutton',{name:'文档页码'}).inputValue(),'2');
   assert.equal(await p.getByRole('link',{name:'打开原文件'}).count(),0);
   assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
   console.log(width,mode,'old rendered frame label / pending status / atomic new frame / Escape PASS');
  }catch(e){failures++;console.error(width,mode,e.message);}
  finally{await ctx.close();}
 }}finally{await browser.close();}
 process.exitCode=failures?1:0;
})().catch(e=>{console.error(e.message);process.exitCode=1});
