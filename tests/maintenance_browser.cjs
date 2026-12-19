'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const fixturePort=Number(process.env.SMARTCOURSE_MAINTENANCE_FIXTURE_PORT||18310);
assert(Number.isInteger(fixturePort)&&fixturePort>0&&fixturePort<=65535);
const origin='http://127.0.0.1:'+fixturePort;
const credentials={username:'maintenance',password:'maintenance-integration-test-only'};

async function changeFixtureSchedule(time){
 const headers={Authorization:'Basic '+Buffer.from(credentials.username+':'+credentials.password).toString('base64')};
 const initial=await fetch(origin+'/api/state',{headers,redirect:'error',signal:AbortSignal.timeout(10000)});
 assert.equal(initial.status,200);
 const {schedule:{time:previous,revision}}=await initial.json();
 assert.notEqual(previous,time,'fixture operation must change real state');
 const updated=await fetch(origin+'/api/schedule',{
  method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
  headers:{...headers,'Content-Type':'application/json','X-Maintenance-Request':'1'},
  body:JSON.stringify({enabled:false,frequency:'daily',time,timezone:'UTC',weekday:0,revision}),
 });
 assert.equal(updated.status,200);
 assert.equal((await updated.json()).time,time);
}
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
 try{
  const context=await browser.newContext({viewport:{width:1440,height:900},httpCredentials:credentials});
  const page=await context.newPage(),errors=[];
  let stateReads=0;
  page.on('request',r=>{if(r.method()==='GET'&&r.url()===origin+'/api/state')stateReads++;});
  page.on('pageerror',e=>errors.push(e.message));
  // Keep the actual sidecar protocol; expose native connections solely to inject a transport fault.
  await page.addInitScript(()=>{
   const Native=window.EventSource;
   window.fixtureMaintenanceStreams=[];
   window.EventSource=class extends Native{
    constructor(...args){super(...args);if(new URL(this.url).pathname==='/api/events')window.fixtureMaintenanceStreams.push(this);}
   };
  });
  const live=()=>page.waitForFunction(()=>window.fixtureMaintenanceStreams.at(-1)?.readyState===EventSource.OPEN);
  await page.clock.install();
  await page.goto(origin);
  await page.getByText('服务已连接',{exact:true}).waitFor();
  await page.locator('#backups .record').first().waitFor();
  await page.getByRole('button',{name:'选择此备份'}).first().click();
  assert.equal(await page.getByRole('checkbox',{name:'数据库',exact:true}).isChecked(),true);
  await page.getByRole('checkbox',{name:'数据库',exact:true}).uncheck();
  await page.getByRole('checkbox',{name:'S3 对象',exact:true}).uncheck();
  await page.locator('#confirm').fill('RESTORE');
  assert.equal(await page.locator('#restore-button').isEnabled(),true);
  assert.match(await page.locator('#restore-summary').textContent(),/不创建数据库/);
  const originalOption=await page.locator('#source option:checked').elementHandle();
  const originalButton=await page.getByRole('button',{name:'选择此备份'}).first().elementHandle();
  await live();
  const schedule=page.locator('#schedule-time');
  const changeAndObserve=async time=>{
   const refreshed=page.waitForResponse(r=>r.url()===origin+'/api/state'&&r.status()===200);
   await changeFixtureSchedule(time); // out-of-page authenticated write to the real isolated sidecar
   await refreshed;
   await page.waitForFunction(expected=>document.getElementById('schedule-time').value===expected,time);
   assert.equal(await schedule.inputValue(),time);
  };
  await changeAndObserve('03:11');
  const stable=stateReads;
  await page.clock.fastForward(15000);
  assert.equal(stateReads,stable,'no timed state GET while the real event stream is idle');
  assert.equal(await originalOption.evaluate(node=>node.isConnected),true);
  assert.equal(await originalButton.evaluate(node=>node.isConnected),true);
  assert.equal(await page.getByRole('checkbox',{name:'数据库',exact:true}).isChecked(),false);
  assert.equal(await page.locator('#confirm').inputValue(),'RESTORE');
  const disconnectedReads=stateReads;
  await page.route(origin+'/api/events',route=>route.abort());
  await page.evaluate(()=>{
   const source=window.fixtureMaintenanceStreams.at(-1);
   source.close();
   source.dispatchEvent(new Event('error')); // old native socket is now closed; block its real reconnects
  });
  await page.getByText('连接中断',{exact:true}).waitFor({timeout:15000});
  assert.equal(await page.locator('#restore-button').isDisabled(),true);
  assert.equal(await page.getByRole('button',{name:'创建备份',exact:true}).isDisabled(),true);
  await page.clock.fastForward(15000);
  assert.equal(stateReads,disconnectedReads,'a failed event stream must not fall back to GET polling');
  await page.unroute(origin+'/api/events');
  await page.getByRole('button',{name:'刷新 / 重新连接',exact:true}).click();
  await page.getByText('服务已连接',{exact:true}).waitFor({timeout:15000});
  await live();
  await changeAndObserve('04:12');
  const reconnectedReads=stateReads;
  await page.clock.fastForward(15000);
  assert.equal(stateReads,reconnectedReads,'state GET must remain idle after real push recovery');
  assert.equal(await page.locator('#restore-button').isEnabled(),true);
  assert.equal(await page.locator('#confirm').inputValue(),'RESTORE');
  const output=path.join('tests','.local','backup-restore-validation','maintenance-ui');
  fs.mkdirSync(output,{recursive:true});
  for(const [width,height] of [[1440,900],[390,844],[320,720]]){
   await page.setViewportSize({width,height});
   await page.evaluate(async()=>{window.scrollTo(0,0);await document.fonts.ready;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});
   const geometry=await page.evaluate(()=>({width:document.documentElement.scrollWidth,viewport:innerWidth}));
   assert(geometry.width<=width+1,JSON.stringify(geometry));
   await page.screenshot({path:path.join(output,'maintenance-'+width+'.jpg'),type:'jpeg',quality:88,fullPage:true});
   if(width<=390){
    await page.locator('#restore').scrollIntoViewIfNeeded();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await page.locator('#restore-button').isVisible(),true);
    await page.screenshot({path:path.join(output,'maintenance-restore-'+width+'.jpg'),type:'jpeg',quality:88});
   }
  }
  const response=page.waitForResponse(r=>r.url().endsWith('/api/jobs')&&r.request().method()==='POST');
  await page.locator('#restore-button').click();
  const result=await (await response).json();
  assert.deepEqual(result.components,['local']);
  await page.locator('#jobs .record').filter({hasText:result.id}).getByText('已完成',{exact:true}).waitFor({timeout:60000});
  assert.deepEqual(errors,[]);
  console.log('PASS real maintenance push, idle and outage without polling, reconnection, desktop/mobile controls and authenticated selective restore');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
