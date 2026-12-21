'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const day='2040-06-15';
const profile={id:'fixture-student',name:'合成学生',student_no:'fixture',observed_days:2,expected:1,completed:0,completion_pct:0,activity_minutes:4,resources:0,comments:0,submitted:0,last_activity:null,inactive_days:0,graded:0,grade_pct:null,missed:0,topics:[]};
const alert=(id,name,status,opened_at)=>({id,student_id:id,name,student_no:'fixture-'+id,kind:'completion',severity:'high',status,reason:{actual:0,threshold:50,suggestion:'合成建议'},opened_at,due_at:'2040-06-20T00:00:00Z',responded_at:null,overdue:false,cleared_at:null,acknowledged_at:null,message:'合成建议',initial_profile:profile,latest_profile:profile});
const alerts=[
 alert('before','目标学生之前','resolved','2040-06-14T23:59:59.999Z'),
 alert('first','目标学生起点','resolved','2040-06-15T00:00:00.000Z'),
 alert('last','目标学生末点','resolved','2040-06-15T23:59:59.999Z'),
 alert('after','目标学生之后','resolved','2040-06-16T00:00:00.000Z'),
 alert('active','目标待处理','open','2040-06-15T12:00:00.000Z'),
 alert('active2','目标处理中','in_progress','2040-06-15T13:00:00.000Z'),
 alert('other','其他学生','resolved','2040-06-15T10:00:00.000Z'),
 alert('active3','其他待处理','open','2040-06-16T12:00:00.000Z')
].sort((a,b)=>Number(['open','in_progress'].includes(b.status))-Number(['open','in_progress'].includes(a.status))||Date.parse(b.opened_at)-Date.parse(a.opened_at));
const requests=new Map(),streams=new Set();
function fixture(req,res,next){
 const url=new URL(req.url,'http://localhost'),m=url.pathname.match(/^\/api\/v1\/classes\/fixture-(teacher|student)\/insights(.*)$/);
 if(!m)return next();
 assert.equal(req.method,'GET','read-only fixture');const role=m[1],suffix=m[2],counts=requests.get(role)||{};requests.set(role,counts);counts[suffix]=(counts[suffix]||0)+1;
 const json=(value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
 if(suffix==='/events'){res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'});res.flushHeaders();res.write('event: ready\ndata: {}\n\n');streams.add(res);res.on('close',()=>streams.delete(res));return;}
 if(!suffix)return json({can_manage:role==='teacher',profiles:role==='teacher'?alerts.map(a=>({...profile,id:a.student_id,name:a.name,student_no:a.student_no})):[profile],alerts:role==='teacher'?alerts:[{id:'student-notice',status:'open',acknowledged_at:null,opened_at:day+'T00:00:00Z',message:'仅本人可见的合成建议'}],trends:[],courses:[],teachers:[],observation_days:7,enabled:true,last_scan_at:null});
 if(suffix==='/rules')return json({rules:{enabled:true}});
 return json({},404);
}
async function teacher(browser,origin,width,out){
 const ctx=await browser.newContext({viewport:{width,height:900},timezoneId:'Asia/Tokyo',acceptDownloads:true,serviceWorkers:'block'}),page=await ctx.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));try{
  await page.goto(origin+'/tests/insight_alert_dates_mock.html?role=teacher');const status=page.getByLabel('预警状态',{exact:true}),search=page.getByLabel('搜索预警',{exact:true}),from=page.getByLabel('开始日期（UTC）',{exact:true}),to=page.getByLabel('结束日期（UTC）',{exact:true}),table=page.getByRole('region',{name:'预警列表'});
  await from.waitFor();assert.equal(await status.inputValue(),'active');await page.getByRole('status').getByText('符合条件 3 条预警。',{exact:true}).waitFor();
  assert.equal(await table.getByRole('row').count(),4);await table.getByText('目标待处理',{exact:true}).waitFor();
  const before={...requests.get('teacher')};const summary=await page.locator('.learning-insights > .summary').innerText();
  await status.selectOption('resolved');await search.fill('目标学生');await from.fill(day);await to.fill(day);
  await page.getByRole('status').getByText('符合条件 2 条预警。',{exact:true}).waitFor();
  const names=await table.getByRole('row').allTextContents();assert.equal(names.length,3);
  assert(names[1].includes('目标学生末点')&&names[2].includes('目标学生起点'),'original list order');
  for(const name of ['目标学生之前','目标学生之后','目标待处理','其他学生'])assert.equal(await table.getByText(name,{exact:true}).count(),0);
  assert.equal(await table.locator('th').filter({hasText:'生成时间'}).count(),1);assert((await table.innerText()).includes('2040/06/16 08:59'),'table timestamp uses local timezone');
  assert.equal(await page.locator('.learning-insights > .summary').innerText(),summary,'global stats unchanged');
  const d=page.waitForEvent('download');await page.getByRole('button',{name:'导出预警 CSV',exact:true}).click();const csv=fs.readFileSync(await (await d).path(),'utf8');
  assert(csv.includes('目标学生起点')&&csv.includes('目标学生末点')&&!csv.includes('目标学生之前')&&!csv.includes('目标学生之后')&&!csv.includes('其他学生')&&!csv.includes('目标待处理'),'CSV uses same matching rows');
  assert(csv.indexOf('目标学生末点')<csv.indexOf('目标学生起点'),'CSV order');
  const geom=await page.evaluate(()=>({w:innerWidth,scroll:document.documentElement.scrollWidth,fields:[...document.querySelectorAll('.insight-alert-date-filters input,.insight-alert-date-filters select,.insight-alert-date-filters button')].map(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,height:r.height};})}));
  assert(geom.scroll<=width+1&&geom.fields.length===5&&geom.fields.every(r=>r.left>=0&&r.right<=width+1&&r.height>=44),JSON.stringify(geom));
  await page.locator('.insight-alert-date-filters').evaluate(el=>el.scrollIntoView({block:'start'}));await page.screenshot({path:path.join(out,'teacher-'+width+'.png')});
  await page.getByRole('status').getByText('符合条件 2 条预警。',{exact:true}).scrollIntoViewIfNeeded();await page.screenshot({path:path.join(out,'teacher-'+width+'-records.png')});
  await from.fill('2040-06-16');await page.getByRole('alert').getByText('开始日期不能晚于结束日期。',{exact:true}).waitFor();assert(await page.getByRole('button',{name:'导出预警 CSV',exact:true}).isDisabled());
  await page.getByRole('button',{name:'重置筛选',exact:true}).click();assert.equal(await status.inputValue(),'active');await page.getByRole('status').getByText('符合条件 3 条预警。',{exact:true}).waitFor();assert.equal(await page.locator('.learning-insights > .summary').innerText(),summary);
  assert.deepEqual(requests.get('teacher'),before,'filter/CSV do not refetch');assert.deepEqual(errors,[]);console.log('PASS teacher',width,geom);
 }finally{await ctx.close();}
}
async function student(browser,origin,width,out){
 const ctx=await browser.newContext({viewport:{width,height:900},timezoneId:'Asia/Tokyo',serviceWorkers:'block'}),page=await ctx.newPage();try{
  await page.goto(origin+'/tests/insight_alert_dates_mock.html?role=student');await page.getByText('仅本人可见的合成建议',{exact:true}).waitFor();assert.equal(await page.getByRole('region',{name:'预警列表'}).count(),0);
  assert.equal(await page.getByLabel('开始日期（UTC）',{exact:true}).count(),0);assert.equal(await page.getByRole('button',{name:'导出预警 CSV',exact:true}).count(),0);
  const acknowledge=page.getByRole('button',{name:'确认阅读',exact:true});await acknowledge.scrollIntoViewIfNeeded();
  await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
  const local=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));assert(local.scroll<=width+1);const box=await acknowledge.boundingBox();assert(box&&box.y>=0&&box.y+box.height<=901,'existing student action remains reachable');
  await page.screenshot({path:path.join(out,'student-'+width+'.png')});console.log('PASS student unchanged',width);
 }finally{await ctx.close();}
}
(async()=>{const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-alert-dates-'));const out=process.env.SMARTCOURSE_VISUAL_DIR||cacheDir;fs.mkdirSync(out,{recursive:true});const server=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,plugins:[react(),{name:'alert-dates-synthetic',configureServer(s){s.middlewares.use(fixture);}}],server:{host:'127.0.0.1',port:0,hmr:false}});let browser;
 try{await server.listen();browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});const origin='http://127.0.0.1:'+server.httpServer.address().port;for(const width of [320,390,1440]){await teacher(browser,origin,width,out);await student(browser,origin,width,out);}}
 finally{await browser?.close();for(const stream of streams)stream.end();await server.close();}
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
