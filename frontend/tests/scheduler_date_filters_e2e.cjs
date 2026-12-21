'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const day='2040-06-15';
const task={task_key:'learning_insights',scope:'api',manageable:true,default_interval_seconds:60,interval_seconds:null,enabled:true,run_requested:false,next_run_at:null,last_started_at:null,last_finished_at:null,last_success_at:null,last_status:'never',run_count:100};
const row=(id,started_at,succeeded)=>({id,started_at,finished_at:started_at,succeeded});
const rows=[row(1,'2040-06-14T23:59:59.999Z',true),row(2,day+'T00:00:00Z',true),row(3,day+'T23:59:59.999Z',false),row(4,'2040-06-16T00:00:00Z',false),...Array.from({length:96},(_,i)=>row(i+5,'2040-06-17T00:00:00Z',true))].reverse();
async function scenario(browser,origin,width,out){const ctx=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});const page=await ctx.newPage(),errors=[];let historyReads=0;page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.route('**/api/v1/**',async route=>{const u=new URL(route.request().url());assert.equal(route.request().method(),'GET');
   if(u.pathname.endsWith('/scheduled-tasks'))return route.fulfill({json:{items:[task]}});
   if(u.pathname.endsWith('/learning_insights/runs')){historyReads++;assert.equal(u.search,'','local filtering one bounded response');return route.fulfill({json:{items:rows}});}
   return route.fulfill({status:404,json:{error:'unexpected synthetic route'}});
  });
  await page.goto(origin+'/tests/scheduler_date_filters_mock.html');await page.getByRole('button',{name:'执行历史',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'执行历史'});await dialog.waitFor();const pager=dialog.getByRole('navigation',{name:'列表分页'});
  await pager.getByText(/100 条/).waitFor();await pager.getByRole('button',{name:'下一页',exact:true}).click();await pager.getByText(/2 \/ 5 页/).waitFor();
  const from=dialog.getByLabel('开始日期（UTC）',{exact:true}),to=dialog.getByLabel('结束日期（UTC）',{exact:true});
  await from.fill(day);await to.fill(day);await pager.getByText(/1 \/ 1 页 · 2 条/).waitFor();
  const result=dialog.getByLabel('执行历史结果',{exact:true});
  await result.selectOption('failed');await pager.getByText(/1 条/).waitFor();assert.equal(await dialog.locator('tbody tr').count(),1);assert(await dialog.locator('tbody tr').getByText('失败',{exact:true}).isVisible());
  await result.selectOption('success');await pager.getByText(/1 条/).waitFor();assert(await dialog.locator('tbody tr').getByText('成功',{exact:true}).isVisible());
  assert.equal(historyReads,1,'no additional reads for date/result filters');
  const geometry=await dialog.evaluate(d=>({scroll:document.documentElement.scrollWidth,width:innerWidth,fields:[...d.querySelectorAll('input[type=date]')].map(e=>{const b=e.getBoundingClientRect();return {x:b.x,right:b.right,height:b.height}})}));
  assert(geometry.scroll<=width+1&&geometry.fields.length===2&&geometry.fields.every(b=>b.x>=0&&b.right<=width+1&&b.height>=44),JSON.stringify(geometry));
  const close=dialog.getByRole('button',{name:'关闭',exact:true});
  const hit=async locator=>locator.evaluate(e=>{const b=e.getBoundingClientRect();return b.height>=44&&b.width>=44&&document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)?.closest('button')===e});
  assert(await hit(close),'close button remains directly hit-testable');
  const table=dialog.getByRole('region',{name:'执行历史',exact:true});
  assert(await table.evaluate(e=>e.scrollWidth<=e.clientWidth+1),'history table has no internal horizontal clipping');
  await table.scrollIntoViewIfNeeded();
  assert(await hit(close),'close button remains reachable when viewing result');
  await page.screenshot({path:path.join(out,'scheduler-dates-'+width+'.png')});
  const pageSize=pager.getByLabel('每页条数',{exact:true});await pageSize.scrollIntoViewIfNeeded();
  assert(await pageSize.evaluate(e=>{const b=e.getBoundingClientRect();return document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)===e}),'pagination size remains reachable after content scroll');
  assert(await hit(close),'close stays reachable at pagination controls');
  await page.screenshot({path:path.join(out,'scheduler-pager-'+width+'.png')});
  await from.fill('2040-06-16');await dialog.getByText('开始日期不能晚于结束日期',{exact:true}).waitFor();assert.equal(await dialog.locator('tbody tr').count(),0);
  await dialog.getByRole('button',{name:'重置筛选',exact:true}).click();await pager.getByText(/100 条/).waitFor();assert.equal(await from.inputValue(),'');assert.equal(await to.inputValue(),'');assert.equal(await result.inputValue(),'');
  assert(await hit(close),'close reachable with full 100-record list');await close.click();await dialog.waitFor({state:'hidden'});assert.equal(historyReads,1);assert.deepEqual(errors,[]);console.log('PASS scheduler dates',width,geometry);
 }finally{await ctx.close();}
}
(async()=>{const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-scheduler-date-'));const output=process.env.SMARTCOURSE_VISUAL_DIR||cacheDir;fs.mkdirSync(output,{recursive:true});const server=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,plugins:[react()],server:{host:'127.0.0.1',port:0,hmr:false}});let browser;
 try{await server.listen();browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});const origin='http://127.0.0.1:'+server.httpServer.address().port;for(const width of [1440,390,320])await scenario(browser,origin,width,output);}
 finally{await browser?.close();await server.close();}
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
