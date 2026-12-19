'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-capture-vite-'));
 const vite=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir:dir,plugins:[react()],optimizeDeps:{entries:['tests/java_capture_mock.html']},server:{host:'127.0.0.1',port:0,hmr:false}});
 let browser;
 try{
  await vite.listen(); const port=vite.httpServer.address().port;
  browser=await chromium.launch({headless:true,...(process.env.SC_CHROMIUM_CHANNEL?{channel:process.env.SC_CHROMIUM_CHANNEL}:{})}); const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1kAAAAASUVORK5CYII=';
  let seen=0;
  await page.route('**/api/v1/**',route=>{
   const u=new URL(route.request().url());
   if(route.request().method()==='POST'&&u.pathname.endsWith('/trial')){seen++;return route.fulfill({json:{job_id:'trial'}});}
   if(/\/jobs\/(trial|staff|student)\/events$/.test(u.pathname))return route.fulfill({contentType:'text/event-stream',
    body:'event: job\ndata: '+JSON.stringify({status:'completed',result:{status:'completed',stdout:'42',verdict:'accepted',score:1,max_score:1,details:{},window_png:png}})+'\n\n'});
   if(/\/jobs\/(trial|staff|student)$/.test(u.pathname))assert.fail('judge capture must not poll jobs on healthy SSE');
   return route.fulfill({status:404,json:{}});
  });
  for(const mode of ['stdin','junit']){
   await page.goto('http://127.0.0.1:'+port+'/tests/java_capture_mock.html?mode='+mode);
   await page.locator('.java-answer .java-primary-run').and(page.getByRole('button',{name:mode==='junit'?'运行 JUnit 测试':'运行代码',exact:true})).click();
   const img=page.locator('.java-answer .run-output img');try{await img.waitFor({timeout:10000});}catch(e){console.error('mode',mode,'seen',seen,'errors',errors,'result UI',await page.locator('.java-answer').innerText());throw e;}
   assert.equal(await img.getAttribute('src'),'data:image/png;base64,'+png);
   await img.scrollIntoViewIfNeeded();await page.waitForFunction(()=>document.querySelector('.java-answer .run-output img')?.naturalWidth===1);
   await page.locator('#staff img').waitFor();
   await page.locator('#student').getByRole('status').filter({hasText:'已完成'}).waitFor();
   assert.equal(await page.locator('#staff img').count(),1);assert.equal(await page.locator('#student img, #invalid img').count(),0);
  }
  assert.equal(seen,2);assert.deepEqual(errors,[]);console.log('PASS teacher stdin/JUnit capture, staff-only judge result and invalid input guard');
 }finally{if(browser)await browser.close();await vite.close();fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
