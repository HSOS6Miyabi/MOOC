'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

(async()=>{
 const origin=process.env.MAINTENANCE_TEST_ORIGIN,service=process.env.MAINTENANCE_TEST_SERVICE;
 const browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
 const output=path.join('tests','.local','backup-restore-validation','integrated-ui');
 fs.mkdirSync(output,{recursive:true});
 try{
  const context=await browser.newContext({viewport:{width:1440,height:900}});
  await context.addCookies([{name:'smartcourse_session',value:process.env.MAINTENANCE_TEST_SESSION,url:origin,httpOnly:true,sameSite:'Lax'}]);
  const page=await context.newPage(),errors=[],mainCalls=[];
  const eventPath='/api/v1/admin/maintenance/events';
  const stateRoute=url=>url.origin===origin&&url.pathname==='/api/v1/admin/maintenance/state';
  const stateReads=()=>mainCalls.filter(r=>r.method()==='GET'&&stateRoute(new URL(r.url()))).length;
  page.on('request',r=>{if(new URL(r.url()).pathname.startsWith('/api/v1/admin/maintenance/'))mainCalls.push(r);});
  // Bind the real EventSource to the isolated service; capture its instance only for fault injection.
  await page.addInitScript(expectedPath=>{
   const Native=window.EventSource;
   window.fixtureMaintenanceStreams=[];
   window.EventSource=class extends Native{
    constructor(...args){super(...args);if(new URL(this.url).pathname===expectedPath)window.fixtureMaintenanceStreams.push(this);}
   };
  },eventPath);
  const live=()=>page.waitForFunction(()=>window.fixtureMaintenanceStreams.at(-1)?.readyState===EventSource.OPEN);
  const stateSent=()=>page.waitForResponse(r=>stateRoute(new URL(r.url()))&&r.status()===200);
  await page.clock.install();
  page.on('pageerror',()=>{void page.screenshot({path:path.join(output,'page-error.jpg'),type:'jpeg',quality:80,fullPage:true}).catch(()=>{});});
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',d=>void d.accept());
  await page.goto(origin);
  await page.getByRole('button',{name:'系统管理',exact:true}).click();
  await page.getByRole('tab',{name:'备份与恢复',exact:true}).click();
  await page.getByText('维护服务已连接',{exact:true}).waitFor();
  await page.getByRole('region',{name:'备份历史表'}).waitFor();
  await live();
  const separate=await browser.newContext({httpCredentials:{username:'maintenance',password:process.env.MAINTENANCE_TEST_PASSWORD}});
  const consolePage=await separate.newPage();
  consolePage.on('pageerror',e=>errors.push(e.message));
  consolePage.on('dialog',d=>void d.accept());
  await consolePage.goto(service);
  await consolePage.getByText('服务已连接',{exact:true}).waitFor();

  const enabled=page.getByRole('checkbox',{name:'启用定时数据库备份',exact:true});
  const editSchedule=async()=>{
   await enabled.check();
   await page.getByLabel('执行周期',{exact:true}).selectOption('weekly');
   await page.getByLabel('执行日期',{exact:true}).selectOption('4');
   await page.getByLabel('执行时间',{exact:true}).fill('04:45');
   await page.getByLabel('时区',{exact:true}).fill('Asia/Tokyo');
  };
  async function changeOnConsole(time){
   await consolePage.locator('#schedule-time').fill(time);
   const published=consolePage.waitForResponse(r=>r.url()===service+'/api/schedule'&&r.request().method()==='POST');
   await consolePage.locator('#save-schedule').click();
   const result=await published;
   assert.equal(result.status(),200);
   assert.equal((await result.json()).time,time);
  }
  await editSchedule();
  const externalRefresh=stateSent();
  await changeOnConsole('05:20');
  await externalRefresh;
  await page.getByText(/其他管理员已修改计划/).waitFor();
  assert.equal(await page.getByLabel('执行时间',{exact:true}).inputValue(),'04:45');
  assert.equal(await enabled.isChecked(),true);
  assert.equal(await page.getByRole('button',{name:'保存备份计划',exact:true}).isDisabled(),true);
  const steadyReads=stateReads();
  await page.clock.fastForward(15000);
  assert.equal(stateReads(),steadyReads,'healthy idle SSE must not cause timed state reads');
  await page.getByRole('button',{name:'恢复已保存计划',exact:true}).click();
  assert.equal(await page.getByLabel('执行时间',{exact:true}).inputValue(),'05:20');
  await editSchedule();
  await page.getByRole('button',{name:'保存备份计划',exact:true}).click();
  await page.getByText('定时备份计划已保存。',{exact:true}).waitFor();
  await consolePage.waitForFunction(()=>document.querySelector('#schedule-time').value==='04:45');
  assert.equal(await consolePage.locator('#schedule-enabled').isChecked(),true);
  assert.equal(await consolePage.locator('#schedule-timezone').inputValue(),'Asia/Tokyo');

  // A change made on the independent console is reflected in the main workspace.
  await consolePage.locator('#schedule-enabled').uncheck();
  await consolePage.locator('#save-schedule').click();
  await page.waitForFunction(()=>document.querySelector('#maintenance-schedule-enabled')?.checked===false);
  await page.getByRole('button',{name:'申请完整备份',exact:true}).click();
  await page.getByText('完整备份申请已创建。',{exact:true}).waitFor();
  await consolePage.locator('#pending-plan').waitFor();
  await page.getByRole('button',{name:'取消完整备份申请',exact:true}).waitFor();
  assert.equal(await page.getByRole('link',{name:'前往维护控制台确认',exact:true}).getAttribute('href'),service+'/');
  for(const [width,height] of [[1440,900],[390,844],[320,720]]){
   await page.setViewportSize({width,height});
   await page.evaluate(async()=>{window.scrollTo(0,0);await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
   const geometry=await page.evaluate(()=>{
    const form=document.querySelector('.maintenance-workspace');
    const controls=[...form.querySelectorAll('button,input,select,a')].filter(e=>e.getBoundingClientRect().width>0);
    return {width:document.documentElement.scrollWidth,viewport:innerWidth,overflow:controls.filter(e=>{const r=e.getBoundingClientRect();return r.left<-1||r.right>innerWidth+1;}).map(e=>e.textContent||e.getAttribute('aria-label')||e.tagName)};
   });
   assert(geometry.width<=width+1&&geometry.overflow.length===0,JSON.stringify(geometry));
   const header=await page.locator('.maintenance-intro').evaluate(el=>{
    const title=el.querySelector('h2').getBoundingClientRect(),button=el.querySelector('button');
    const rect=button.getBoundingClientRect();
    return {singleLine:getComputedStyle(button).whiteSpace==='nowrap',sameRow:Math.abs((title.top+title.height/2)-(rect.top+rect.height/2))<3,visible:button.scrollWidth<=button.clientWidth+1};
   });
   assert(header.singleLine&&header.sameRow&&header.visible,JSON.stringify(header));
   await page.screenshot({path:path.join(output,'backup-'+width+'.jpg'),type:'jpeg',quality:88,fullPage:true});
   if(width<500){
    await page.getByRole('heading',{name:'定时备份',exact:true}).scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(output,'schedule-'+width+'.jpg'),type:'jpeg',quality:88});
   }
  }
  await consolePage.setViewportSize({width:390,height:844});
  await consolePage.locator('#pending-plan').scrollIntoViewIfNeeded();
  await consolePage.screenshot({path:path.join(output,'pending-plan-390.jpg'),type:'jpeg',quality:88});
  await page.setViewportSize({width:1440,height:900});
  await page.getByRole('button',{name:'取消完整备份申请',exact:true}).click();
  await page.getByText('完整备份申请已取消。',{exact:true}).waitFor();
  await consolePage.locator('#pending-plan').waitFor({state:'hidden'});

  await page.getByRole('button',{name:'立即备份数据库',exact:true}).click();
  await page.getByText('数据库备份已提交。',{exact:true}).waitFor();
  await page.getByRole('region',{name:'维护任务表'}).getByRole('row').filter({hasText:'数据库备份'}).first().getByText('已完成',{exact:true}).waitFor({timeout:60000});
  const interruptedReads=stateReads();
  await page.route(origin+eventPath,r=>r.abort());
  await page.evaluate(()=>{
   const source=window.fixtureMaintenanceStreams.at(-1);
   source.close();
   source.dispatchEvent(new Event('error')); // end the real socket and block actual reconnect attempts
  });
  await page.getByRole('alert').filter({hasText:/实时维护状态连接中断/}).waitFor({timeout:15000});
  await page.clock.fastForward(15000);
  assert.equal(stateReads(),interruptedReads,'stream outage must never fall back to state polling');
  // Keep the existing explicit health-check failure coverage; only a user refresh may read here.
  await page.route(stateRoute,r=>r.abort());
  await page.getByRole('button',{name:'刷新',exact:true}).click();
  await page.getByText('维护服务连接中断',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'立即备份数据库',exact:true}).isDisabled(),true);
  assert.equal(stateReads(),interruptedReads+1);
  await page.unroute(stateRoute);
  await page.unroute(origin+eventPath);
  await page.getByRole('button',{name:'刷新',exact:true}).click();
  await page.getByText('维护服务已连接',{exact:true}).waitFor();
  await live();
  const recovered=stateSent();
  await changeOnConsole('06:25');
  await recovered;
  await page.waitForFunction(()=>document.querySelector('input[aria-label="执行时间"]')?.value==='06:25');
  const recoveredReads=stateReads();
  await page.clock.fastForward(15000);
  assert.equal(stateReads(),recoveredReads,'reconnected idle SSE must not poll');
  assert(mainCalls.every(r=>r.url().startsWith(origin+'/api/v1/')));
  assert(mainCalls.every(r=>!r.headers()['x-maintenance-token']));
  assert.deepEqual(errors,[]);
  console.log('PASS integrated main-site desktop/mobile layout, real sidecar push and draft conflicts, pending request, online backup, outage and recovery without polling');
 }finally{await browser.close();}
})().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
