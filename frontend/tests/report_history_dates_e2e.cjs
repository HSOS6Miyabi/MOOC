'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const day='2040-06-15',record=(id,name,period,scope,generated_at)=>({id,name,period,class_name:scope,starts_on:'2039-09-01',ends_on:'2040-01-01',time_zone:'Asia/Shanghai',generated_at,overview:{students:2,submissions:3}});
const rows=[...Array.from({length:100},(_,i)=>record('outside-'+i,'Other '+i,'weekly',null,'2040-06-16T00:00:00Z')),record('before','Wanted before','custom','Class A','2040-06-14T23:59:59.999Z'),record('start','Wanted start','custom','Class A',day+'T00:00:00Z'),record('last','Wanted last','custom','Class A',day+'T23:59:59.999Z'),record('next','Wanted next','custom','Class A','2040-06-16T00:00:00Z'),record('school','Wanted school','custom',null,day+'T12:00:00Z'),record('weekly','Wanted weekly','weekly','Class A',day+'T12:00:00Z'),record('not-search','Other date','custom','Class A',day+'T12:00:00Z')];
function filtered(q){const from=q.get('date_from'),to=q.get('date_to'),period=q.get('period'),scope=q.get('scope'),search=q.get('search').toLowerCase(),sort=q.get('sort'),direction=q.get('direction'),p=+q.get('page'),ps=+q.get('page_size');const result=rows.filter(r=>{const d=r.generated_at.slice(0,10);return (!from||d>=from)&&(!to||d<=to)&&(!period||r.period===period)&&(!scope||(r.class_name?'class':'school')===scope)&&(!search||(r.name+' '+(r.class_name||'')).toLowerCase().includes(search));}).sort((a,b)=>{const k=sort==='name'?'name':'generated_at';const cmp=String(a[k]).localeCompare(String(b[k]));return (direction==='asc'?cmp:-cmp)||a.id.localeCompare(b.id);});return {total:result.length,has_more:result.length>p*ps,items:result.slice((p-1)*ps,p*ps)};}
async function verifyReportChartResize(page,ctx,width){
 const label='每日活跃学生、提交与 AI 提问次数';
 const chart=page.getByRole('img',{name:label,exact:true}),canvas=chart.locator('canvas').first();
 const neighbor=page.getByRole('img',{name:'每日有效学习分钟数',exact:true});
 await canvas.waitFor();
 const canvasNode=await canvas.elementHandle();
 const bounds=el=>el.getBoundingClientRect().height;
 const initial=await chart.evaluate(bounds),secondary=await neighbor.evaluate(bounds);
 assert.equal(initial,320,'default chart height is unchanged');
 const grip=page.getByRole('separator',{name:'调整图表高度：'+label,exact:true});
 assert.equal(await grip.count(),1,width+'px report chart must expose an accessible resize handle');
 const heightIs=async n=>{
  await page.waitForFunction(({el,canvas,n})=>el.getBoundingClientRect().height===n&&canvas.getBoundingClientRect().height===n,
   {el:await chart.elementHandle(),canvas:canvasNode,n});
  assert(await canvas.evaluate((el,prior)=>el===prior,canvasNode),'resize must not unmount the chart canvas');
  assert.equal(await neighbor.evaluate(bounds),secondary,'resizing a report chart leaves its neighbor alone');
 };
 await grip.press('ArrowDown');await heightIs(initial+32);
 assert.equal(await grip.getAttribute('aria-valuenow'),String(initial+32));
 await grip.press('Enter');await heightIs(initial);
 await grip.scrollIntoViewIfNeeded();
 const hit=await grip.boundingBox();assert(hit);
 if(width<600)assert(hit.height>=44&&hit.width>=44,'touch resize target remains reachable');
 const x=Math.round(hit.x+hit.width/2),y=Math.round(hit.y+hit.height/2);
 if(width<600){
  const touch=await ctx.newCDPSession(page);
  try{
   await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
   await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y+42}]});
   await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  }finally{await touch.detach();}
 }else{
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x,y+42,{steps:4});await page.mouse.up();
 }
 await heightIs(initial+42);
 await grip.press('Home');await heightIs(180);
 await grip.press('Space');await heightIs(initial);
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'resizing charts creates no page overflow');
 console.log('PASS report chart viewport',width,'keyboard, pointer, actual canvas, independent neighbor, reset');
}
async function scenario(browser,origin,width,out){const ctx=await browser.newContext({viewport:{width,height:900},hasTouch:width<600,isMobile:width<600,deviceScaleFactor:1,serviceWorkers:'block'});const page=await ctx.newPage(),queries=[],errors=[];let schedules=0,details=0;page.on('pageerror',e=>errors.push(e.message));try{
 await page.route('**/api/v1/**',async route=>{const u=new URL(route.request().url());assert.equal(route.request().method(),'GET','read-only fixture');if(u.pathname.endsWith('/admin/report-schedules')){schedules++;return route.fulfill({json:{items:[]}});}if(u.pathname.endsWith('/admin/reports')){queries.push(new URLSearchParams(u.search));return route.fulfill({json:filtered(u.searchParams)});}if(u.pathname.endsWith('/admin/reports/last')){details++;return route.fulfill({json:{...rows.find(r=>r.id==='last'),payload:{overview:{students:2,submissions:3},daily:[{day:'2039-10-01',active_students:1,submissions:1,ai_questions:0,active_seconds:120},{day:'2039-10-02',active_students:2,submissions:2,ai_questions:1,active_seconds:300}]}}});}return route.fulfill({status:404,json:{error:'unexpected synthetic route'}});});
 await page.goto(origin+'/tests/report_history_dates_mock.html');const pager=page.getByRole('navigation',{name:'列表分页'}),region=page.getByRole('region',{name:'历史教学报表'});await pager.getByText(/107 条/).waitFor();await pager.getByRole('button',{name:'下一页',exact:true}).click();await pager.getByText(/2 \/ 3 页/).waitFor();
 const from=page.getByLabel('开始日期（UTC）',{exact:true}),to=page.getByLabel('结束日期（UTC）',{exact:true});await from.fill(day);await to.fill(day);await pager.getByText(/1 \/ 1 页 · 5 条/).waitFor();
 await page.getByRole('combobox',{name:/报表周期/}).selectOption('custom');await pager.getByText(/4 条/).waitFor();await page.getByRole('combobox',{name:/报告范围/}).selectOption('class');await pager.getByText(/3 条/).waitFor();await page.getByPlaceholder('报表名称或教学班',{exact:true}).fill('Wanted');await pager.getByText(/2 条/).waitFor();
 const q=queries.at(-1);assert.equal(q.get('date_from'),day);assert.equal(q.get('date_to'),day);assert.equal(q.get('page'),'1');assert.equal(q.get('period'),'custom');assert.equal(q.get('scope'),'class');assert.equal(q.get('search'),'Wanted');assert.equal(await region.locator('tbody tr').count(),2);await region.getByText('Wanted last',{exact:true}).waitFor();await region.getByText('Wanted start',{exact:true}).waitFor();assert.equal(await region.getByText('2039-09-01 至 2040-01-01',{exact:true}).count(),2);
 await page.getByLabel('排序字段',{exact:true}).selectOption('generated');await page.getByLabel('排序方向',{exact:true}).selectOption('asc');await page.waitForFunction(()=>document.querySelector('[aria-label="历史教学报表"] tbody tr')?.textContent?.includes('Wanted start'));assert.equal(queries.at(-1).get('sort'),'generated');assert.equal(queries.at(-1).get('direction'),'asc');
 const geometry=await from.evaluate(e=>{const b=e.getBoundingClientRect(),t=e.closest('.admin-filter-fields').querySelectorAll('input[type=date]');return {width:innerWidth,scroll:document.documentElement.scrollWidth,fields:[...t].map(v=>{const r=v.getBoundingClientRect();return {x:r.x,right:r.right,height:r.height}})}});assert(geometry.width===width&&geometry.scroll<=width+1&&geometry.fields.length===2&&geometry.fields.every(b=>b.x>=0&&b.right<=width+1&&b.height>=44),JSON.stringify(geometry));await from.evaluate(e=>e.closest('.panel').scrollIntoView({block:'start'}));await page.screenshot({path:path.join(out,'report-history-dates-'+width+'.png')});const size=pager.getByLabel('每页条数',{exact:true});await size.scrollIntoViewIfNeeded();assert(await size.evaluate(e=>{const b=e.getBoundingClientRect();return document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)===e}),'report pager directly reachable after ordinary mobile scroll');await page.screenshot({path:path.join(out,'report-history-pager-'+width+'.png')});
 const before=queries.length;await from.fill('2040-06-16');await page.getByText('生成开始日期不能晚于结束日期',{exact:true}).waitFor();await page.waitForTimeout(150);assert.equal(queries.length,before);await page.getByRole('button',{name:'重置筛选',exact:true}).click();await pager.getByText(/107 条/).waitFor();assert.equal(await from.inputValue(),'');assert.equal(await to.inputValue(),'');assert.equal(queries.at(-1).has('date_from'),false);assert.equal(queries.at(-1).has('date_to'),false);
 await page.getByPlaceholder('报表名称或教学班',{exact:true}).fill('Wanted last');await pager.getByText(/1 条/).waitFor();await region.getByRole('button',{name:'查看报表',exact:true}).click();await page.getByRole('heading',{name:'Wanted last',exact:true}).waitFor();await page.getByText(/2039-09-01 至 2040-01-01/).waitFor();assert.equal(details,1);assert.equal(await page.getByRole('button',{name:'生成自定义报表',exact:true}).count(),0);assert.equal(schedules,1);
 const detailReads=queries.length;await verifyReportChartResize(page,ctx,width);assert.equal(queries.length,detailReads);assert.equal(details,1,'resizing does not reread or mutate the report');
 const reads=queries.length;await page.goto(origin+'/tests/report_history_dates_mock.html?schedules');await page.getByRole('heading',{name:'定期报表计划',exact:true}).waitFor();await page.waitForTimeout(200);assert.equal(queries.length,reads,'schedule-only view never loads report history');assert.equal(await page.getByLabel('开始日期（UTC）',{exact:true}).count(),0);assert.deepEqual(errors,[]);console.log('PASS report history generation dates',width,geometry);
 }finally{await ctx.close();}}
(async()=>{const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-report-history-dates-'));const output=process.env.SMARTCOURSE_VISUAL_DIR||cacheDir;fs.mkdirSync(output,{recursive:true});const server=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,plugins:[react()],server:{host:'127.0.0.1',port:0,hmr:false}});let browser;try{await server.listen();browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});const origin='http://127.0.0.1:'+server.httpServer.address().port;for(const width of [1440,390,320])await scenario(browser,origin,width,output);}finally{await browser?.close();await server.close();}})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
