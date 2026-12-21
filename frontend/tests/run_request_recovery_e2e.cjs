'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {variants,fixturePlugin,actualAttempt}=require('./code_editor_viewport_e2e.cjs');

async function verify(browser,base,alreadyCommitted){
 const page=await browser.newPage({viewport:{width:alreadyCommitted?1440:390,height:900},
  hasTouch:!alreadyCommitted,isMobile:!alreadyCommitted});
 let posts=[],checks=0;
 const expectedJob='62af4b35-7026-4bf4-bb36-5a08c86b6185';
 const runStatus={id:expectedJob,status:'completed',kind:'java_run',result:{status:'completed',stdout:'Scoped fixture output'}};
 try{
  const {errors}=await actualAttempt(page,base,variants.java,variants.java.source,'light',0,!alreadyCommitted);
  await page.route('**/api/v1/attempts/mock-attempt/run',async route=>{
   posts.push(route.request().postDataJSON());
   if(posts.length===1)return; // Hold the first response through the real browser deadline.
   await route.fulfill({json:{job_id:expectedJob}});
  });
  await page.route(url=>url.pathname.startsWith('/api/v1/attempts/mock-attempt/jobs/'),async route=>{
   const url=new URL(route.request().url());
   if(url.searchParams.get('lookup')==='run_request'){
    checks++;
    assert.equal(url.pathname.split('/').at(-1),posts[0].request_id);
    await route.fulfill(alreadyCommitted?{json:runStatus}:{status:404,json:{error:'no visible match'}});
   }else if(url.pathname.endsWith('/events')){
    assert.equal(url.pathname.split('/').at(-2),expectedJob);
    await route.fulfill({status:200,contentType:'text/event-stream',body:'event: job\ndata: '+JSON.stringify(runStatus)+'\n\n'});
   }else await route.fulfill({json:runStatus});
  });
  await page.locator('.java-primary-run').click();
  if(!alreadyCommitted){
   const retry=page.getByRole('button',{name:'重试原运行请求',exact:true});
   await retry.waitFor({timeout:35000});
   assert.equal(posts.length,1,'one explicit action does not silently resend');
   assert.equal(checks,1,'one authorization-scoped recovery read, no polling');
   await page.getByLabel('运行输入',{exact:false}).fill('a later input must not alter the frozen snapshot');
   await retry.click();
  }
  try{await page.getByText('Scoped fixture output',{exact:true}).waitFor({timeout:35000});}
  catch(e){throw new Error('recovery fixture outcome '+JSON.stringify({alreadyCommitted,posts:posts.length,checks,errors,
   body:(await page.locator('body').innerText()).slice(-1500)}),{cause:e});}
  assert.equal(checks,1);
  assert.equal(posts.length,alreadyCommitted?1:2);
  assert.match(posts[0].request_id,/^[0-9a-f-]{36}$/);
  if(!alreadyCommitted)assert.deepEqual(posts[1],posts[0]);
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
}

(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const root=path.resolve(__dirname,'..');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-run-request-test-'));
 const vite=await createServer({configFile:false,root,cacheDir,plugins:[fixturePlugin,react()],
  optimizeDeps:{entries:['tests/code_editor_mock.html']},server:{host:'127.0.0.1',port:0,hmr:false}});
 let browser;
 try{
  await vite.listen();
  const base='http://127.0.0.1:'+vite.httpServer.address().port;
  browser=await chromium.launch({headless:true,...(process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE?
   {executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE}:{})});
  await verify(browser,base,true);
  await verify(browser,base,false);
  console.log('PASS real Chromium with stalled run response, committed lookup and exact explicit retry');
 }finally{await browser?.close();await vite.close();fs.rmSync(cacheDir,{force:true,recursive:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
