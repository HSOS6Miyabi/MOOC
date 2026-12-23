'use strict';
const assert=require('node:assert/strict');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.EDITOR_BASE||'http://127.0.0.1:5299';
assert.equal(new URL(origin).hostname,'127.0.0.1');
const body='## 合成第一页\n合成内容一\n## 合成第二页\n合成内容二';
const draft={id:'synthetic-height-draft',kind:'slides',title:'合成课件',body,version:1,applied:null,updated_at:'2026-01-01T00:00:00Z'};
const workspace={items:[draft],sources:[],collections:[],configured:false};
const path='/api/v1/classes/synthetic-height-class';
const sections=[1,2].map(i=>'<h2>合成页面 '+i+'</h2>'+Array.from({length:16},(_,j)=>'<p>合成显示 '+i+' / '+j+'</p>').join(''));
const height=e=>e.evaluate(n=>Math.round(n.getBoundingClientRect().height));
const waitHeight=async (p,e,h)=>p.waitForFunction(([n,w])=>Math.abs(n.getBoundingClientRect().height-w)<=2,[await e.elementHandle(),h]);
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server']});
 let failures=0;
 try{for(const width of [390,1440])for(const readonly of [false,true]){
  const ctx=await browser.newContext({viewport:{width,height:900},isMobile:width<500,hasTouch:width<500,serviceWorkers:'block'});
  const page=await ctx.newPage(),forbidden=[],errors=[],requests=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(8000);
  await page.routeWebSocket('**/*',ws=>ws.close());
  await page.route('**/*',r=>{
   const req=r.request(),url=new URL(req.url());
   if(url.origin!==origin){forbidden.push('off-origin');return r.abort();}
   if(!url.pathname.startsWith('/api/'))return req.method()==='GET'?r.continue():r.abort();
   requests.push(req.method()+' '+url.pathname);
   if(req.method()==='GET'&&url.pathname===path+'/teaching-drafts')return r.fulfill({json:workspace});
   if(req.method()==='GET'&&url.pathname===path+'/teaching-drafts/'+draft.id)return r.fulfill({json:draft});
   if(req.method()==='POST'&&url.pathname===path+'/teaching-render'){
    if(JSON.stringify(req.postDataJSON())!==JSON.stringify({sections:['## 合成第一页\n合成内容一','## 合成第二页\n合成内容二']})){forbidden.push('changed source');return r.abort();}
    return r.fulfill({json:{sections}});
   }
   forbidden.push(req.method()+' '+url.pathname);return r.abort();
  });
  try{
   await page.goto(origin+'/tests/teaching_preview_height_fixture.html'+(readonly?'?readonly':''));
   await page.getByRole('button',{name:/合成课件/}).click();
   const source=page.getByRole('textbox',{name:'草稿正文'});
   assert.equal(await source.inputValue(),body);
   assert.equal(await source.isDisabled(),readonly);
   await page.getByRole('button',{name:'预览内容',exact:true}).click();
   const views=page.locator('.workspace-preview .embedded-text-viewport'),grips=page.locator('.workspace-preview').getByRole('separator');
   await page.getByRole('heading',{name:'合成页面 2',exact:true}).waitFor();
   assert.equal(await grips.count(),2,'each displayed rendered slide needs independent height grip');
   assert.equal(await views.count(),2);
   const first=views.nth(0),second=views.nth(1),grip=grips.nth(0),orig=await first.elementHandle();
   const text=await first.textContent(),initial=await height(first),other=await height(second);
   assert.ok((await height(grip))>=(width<500?44:24));
   await grip.press('Home');await waitHeight(page,first,180);
   assert.equal(await first.getAttribute('tabindex'),'0');assert.equal(await first.evaluate(e=>e.scrollHeight>e.clientHeight),true);
   await grip.press('ArrowDown');await waitHeight(page,first,212);
   assert.equal(await grip.getAttribute('aria-valuenow'),'212');
   assert.equal(await height(second),other);
   await grip.press('Enter');await waitHeight(page,first,initial);
   assert.equal(await first.evaluate((e,n)=>e===n,orig),true);
   assert.equal(await first.textContent(),text);
   assert.equal(await page.getByRole('button',{name:'保存草稿',exact:true}).count(),readonly?0:1);
   if(!readonly)assert.equal(await page.getByRole('button',{name:'保存草稿',exact:true}).isDisabled(),true);
   await page.getByRole('button',{name:'返回编辑',exact:true}).click();
   assert.equal(await source.inputValue(),body);assert.equal(await source.isDisabled(),readonly);
   assert.equal(requests.length,3);assert.deepEqual(forbidden,[]);assert.deepEqual(errors,[]);
   console.log(width,readonly?'readonly':'author','two independent slides height/keyboard/reset; source/permissions unchanged PASS');
  }catch(e){failures++;console.error(width,readonly?'readonly':'author',e.message);}
  finally{await ctx.close();}
 }}finally{await browser.close();}
 process.exitCode=failures?1:0;
})().catch(e=>{console.error(e.message);process.exitCode=1;});
