'use strict';
// Usage: node tests/attempt_deadline_e2e.cjs http://127.0.0.1:5173
// Runs the actual Attempt component in Chromium, with only synthetic API responses.
const assert=require('node:assert/strict');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const origin=new URL(process.argv[2]||'http://127.0.0.1:5173');
assert(['127.0.0.1','localhost'].includes(origin.hostname),'Only a local Vite fixture is allowed');
const id='expired-synthetic-attempt',path='/api/v1/attempts/'+id;
const now=Date.UTC(2026,11,20,5);
const data={id,version:1,mode:'exam',status:'working',can_manage:false,title:'合成截止作答',
 deadline:new Date(now+2000).toISOString(),server_time:new Date(now).toISOString(),
 config:{single_session:false,restrict_browser:false,disable_copy_paste:false},questions:[],answers:{},grading:{}};

async function check(browser,failure){
 const page=await browser.newPage();
 const recorded=[];let submitted=false,blocked=true;
 try {
  await page.clock.install({time:new Date(now)});
  await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url()),method=request.method();
   if(url.origin!==origin.origin)return route.abort();
   if(!url.pathname.startsWith('/api/'))return route.continue();
   const entry={method,path:url.pathname};recorded.push(entry);
   if(url.pathname===path&&method==='GET'){
    // Fail the sole reconciliation read in the offline case as well.
    if(blocked&&failure==='offline'&&recorded.some(e=>e.method==='POST'&&e.path===path+'/submit'))return route.abort('failed');
    return route.fulfill({json:{...data,status:submitted?'submitted':'working',score:submitted?0:null}});
   }
   if(url.pathname===path+'/submit'&&method==='POST'){
    if(blocked&&failure==='offline')return route.abort('failed');
    if(blocked&&(failure==='conflict'||failure==='settled')){
     if(failure==='settled')submitted=true;
     return route.fulfill({status:409,json:{error:'synthetic conflict'}});
    }
    submitted=true;
    return route.fulfill({json:{}});
   }
   if(url.pathname===path+'/events'&&method==='POST')return route.fulfill({status:204});
   if(url.pathname===path+'/updates'&&method==='GET')return route.fulfill({contentType:'text/event-stream',body:': fixture ready\n\n'});
   return route.fulfill({status:404,json:{error:'unexpected fixture API'}});
  });
  await page.goto(new URL('/tests/attempt_deadline_mock.html',origin).href);
  await page.getByRole('heading',{name:data.title}).waitFor();
  const before=recorded.length;
  await page.clock.runFor(3500);
  if(failure==='settled')await page.getByText('作答已结束，以下显示服务器保存的答案。',{exact:true}).waitFor();
  else await page.getByText('未能确认到期提交，请手动重试', {exact:false}).waitFor();
  const afterFailure=recorded.slice(before).filter(e=>e.path!==path+'/events');
  assert.deepEqual(afterFailure,[{method:'POST',path:path+'/submit'},{method:'GET',path}]);
  const settled=recorded.length;
  await page.clock.runFor(35000);
  assert.deepEqual(recorded.slice(settled).filter(e=>e.path!==path+'/events'),[],
   'The original deadline did not reissue any network request during 35 seconds');
  if(failure==='settled'){
   console.log('PASS server already settled: one POST then one GET, stays finished and no manual retry is offered');
   assert.equal(await page.getByRole('button',{name:'提交作答',exact:true}).count(),0);
   return;
  }
  assert.match(await page.locator('body').innerText(),/剩余 0 分 00 秒/);
  blocked=false;
  await page.getByRole('button',{name:'提交作答',exact:true}).click();
  await page.getByRole('button',{name:'确认提交',exact:true}).click();
  await page.getByText('已提交。',{exact:true}).waitFor();
  assert.equal(recorded.filter(e=>e.path===path+'/submit').length,2);
  assert.deepEqual(recorded.slice(settled).filter(e=>e.path===path||e.path===path+'/submit'),
   [{method:'POST',path:path+'/submit'},{method:'GET',path}]);
  console.log('PASS '+failure+': automatic POST then one GET; 35s of silence; manual POST then result GET');
 } finally {await page.close();}
}
async function checkExit(browser,mode,button){
 const page=await browser.newPage();
 const network=[];let dialogCount=0;
 try {
  await page.clock.install({time:new Date(now)});
  await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url()),method=request.method();
   if(url.origin!==origin.origin)return route.abort();
   if(!url.pathname.startsWith('/api/'))return route.continue();
   if(url.pathname===path+'/events'&&method==='POST')return route.fulfill({status:204});
   network.push({method,path:url.pathname});
   if(url.pathname===path&&method==='GET')return route.fulfill({json:{...data,mode,server_time:network.some(e=>e.method==='POST'&&e.path===path+'/submit')?new Date(now+3500).toISOString():data.server_time,questions:[{id:'q1',type:'fill',prompt:'题目',points:1}]}});
   if(url.pathname===path+'/submit'&&method==='POST')return route.fulfill({status:409,json:{error:'synthetic conflict'}});
   return route.fulfill({status:404,json:{error:'unexpected fixture API'}});
  });
  page.on('dialog',async dialog=>{
   if(dialog.type()!=='confirm'){await dialog.dismiss();return;}
   assert.match(dialog.message(),/仍有修改未保存/);
   dialogCount++;
   if(dialogCount===1)await dialog.dismiss();else await dialog.accept();
  });
  await page.goto(new URL('/tests/attempt_deadline_mock.html',origin).href);
  await page.getByRole('textbox',{name:'第 1 题答案'}).fill('尚未保存的测试答案');
  const first=network.length;
  await page.clock.runFor(3500);
  await page.getByText('未能确认到期提交，请手动重试',{exact:false}).waitFor();
  assert.deepEqual(network.slice(first),[{method:'POST',path:path+'/submit'},{method:'GET',path}]);
  const settled=network.length;
  const getButton=name=>page.getByRole('button',{name,exact:true});
  await getButton(button).click();
  assert.equal(await page.getByRole('textbox',{name:'第 1 题答案'}).inputValue(),'尚未保存的测试答案');
  if(mode==='exam'){
   assert.equal(dialogCount,0,'Exam navigation must not offer the normal-work discard prompt');
   await getButton('返回列表').click();
   assert.equal(dialogCount,0);
   assert.equal(await page.getByText('已离开合成作答',{exact:true}).count(),0);
  }else{
   assert.equal(dialogCount,1,'Cancel exactly one prompt and preserve the draft');
   await getButton(button).click();
   await page.getByText('已离开合成作答',{exact:true}).waitFor();
   assert.equal(dialogCount,2,'Confirm the only prompt, then leave');
  }
  assert.deepEqual(network.slice(settled),[],'Exit does not read status or re-POST an expired attempt');
  console.log('PASS '+mode+' '+button+': '+(mode==='exam'?'kept exam guard':'one confirmation; cancel keeps draft, confirm exits')+'; no further HTTP');
 } finally {await page.close();}
}

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROME});
 try{
  await check(browser,'conflict');await check(browser,'offline');await check(browser,'settled');
  await checkExit(browser,'homework','返回列表');
  await checkExit(browser,'lab','模拟导航离开');
  await checkExit(browser,'exam','模拟导航离开');
 }
 finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
