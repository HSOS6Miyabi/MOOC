'use strict';
const assert=require('node:assert/strict');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.EDITOR_BASE||'http://127.0.0.1:5299';
assert.equal(new URL(origin).hostname,'127.0.0.1');
async function drag(picker,type,files=true){
 return picker.evaluate((el,{type,files})=>{
  const dt=new DataTransfer();
  if(files)dt.items.add(new File(['synthetic only'],'dragged.txt',{type:'text/plain'}));else dt.setData('text/plain','synthetic text');
  const e=new DragEvent(type,{dataTransfer:dt,bubbles:true,cancelable:true});
  el.dispatchEvent(e);return e.defaultPrevented;
 },{type,files});
}
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-proxy-server']});
 let failures=0;
 try{for(const width of [320,1440]){
  const ctx=await browser.newContext({viewport:{width,height:900},isMobile:width<500,hasTouch:width<500,serviceWorkers:'block'}),p=await ctx.newPage();
  const unexpected=[],errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(8500);
  await p.routeWebSocket('**/*',ws=>ws.close());
  await p.route('**/*',r=>{const req=r.request(),u=new URL(req.url());if(u.origin!==origin||u.pathname.startsWith('/api/')||req.method()!=='GET'){unexpected.push('non-fixture traffic');return r.abort();}return r.continue()});
  try{
   await p.goto(origin+'/tests/upload_picker_mock.html');
   const doc=p.getByTestId('document'),picker=doc.locator('.upload-picker'),button=p.getByRole('button',{name:'切换禁用'});
   const input=doc.getByLabel('上传文档',{exact:true}),received=async()=>JSON.parse(await p.locator('#received').textContent());
   await picker.waitFor();
   const hovering=()=>picker.evaluate(el=>el.classList.contains('upload-picker-hover'));
   assert.equal(await drag(picker,'dragover',false),false);assert.equal(await hovering(),false);
   assert.equal(await drag(picker,'dragover'),true);assert.equal(await hovering(),true);
   // Parent can become busy while dragover is active. The previous drag may end
   // outside this zone without a leave/drop event on it. Re-enabling must not
   // redisplay the old visual drag state.
   await button.click();assert.equal(await input.isDisabled(),true);assert.equal(await hovering(),false);
   await button.click();assert.equal(await input.isDisabled(),false);
   assert.equal(await hovering(),false,'reenabling must not revive a cancelled old drag highlight');
   assert.deepEqual(await received(),{});
   assert.equal(await drag(picker,'dragover'),true);assert.equal(await hovering(),true);
   await drag(picker,'dragleave');assert.equal(await hovering(),false);
   assert.equal(await drag(picker,'dragover'),true);assert.equal(await drag(picker,'drop'),true);
   assert.equal(await hovering(),false);assert.deepEqual(await received(),{document:['dragged.txt']});
   await button.click();assert.equal(await drag(picker,'drop'),true);assert.deepEqual(await received(),{document:['dragged.txt']});
   await button.click();
   const name='synthetic-'+'x'.repeat(190)+'.pdf';
   await input.setInputFiles({name,mimeType:'application/pdf',buffer:Buffer.from('synthetic')});
   assert.equal(await doc.locator('.upload-picker-selection').textContent(),name);
   assert.equal(await picker.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,'long selected filename stays within picker');
   assert.deepEqual((await received()).document,['dragged.txt',name]);
   assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
   console.log(width,'drag hover cancellation/re-enable and valid native selection/drop PASS');
  }catch(e){failures++;console.error(width,e.message);}
  finally{await ctx.close();}
 }}finally{await browser.close();}
 process.exitCode=failures?1:0;
})().catch(e=>{console.error(e.message);process.exitCode=1});
