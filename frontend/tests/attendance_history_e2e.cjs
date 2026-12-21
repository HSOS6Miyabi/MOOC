'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const day='2040-06-15',now='2040-06-16T00:30:00.000Z';
const make=(id,title,starts_at,ends_at='2040-06-16T00:20:00.000Z')=>({id,title,starts_at,ends_at,code_enabled:false,location_enabled:false,network_enabled:false,version:1,expected:2,present_count:1,present:true,source:'manual',can_submit:false});
const rows=[
 make('before','复合考勤之前','2040-06-14T23:59:59.999Z'),make('first','复合考勤起点','2040-06-15T00:00:00.000Z'),
 make('last','复合考勤末点','2040-06-15T23:59:59.999Z'),make('after','复合考勤之后','2040-06-16T00:00:00.000Z'),
 make('active','复合考勤进行中','2040-06-15T23:59:59.999Z','2040-06-16T01:00:00.000Z'),make('other','其他课堂','2040-06-15T00:00:00.000Z'),
 ...Array.from({length:51},(_,i)=>make('old-'+i,'早期课堂 '+i,'2040-06-13T01:00:00.000Z','2040-06-13T02:00:00.000Z'))
];
const state=new Map(),streams=new Map();
function dataset(role){return role==='teacher'?rows:rows.filter(r=>['first','other','active'].includes(r.id)).map(({expected,present_count,...r})=>r);}
function snapshot(role,items=dataset(role)){return {items,server_time:now};}
function fixture(req,res,next){
 const url=new URL(req.url,'http://localhost');const m=url.pathname.match(/^\/api\/v1\/classes\/fixture-(teacher|student)\/attendance(\/events)?$/);
 if(!m)return next();
 const role=m[1],counter=state.get(role)||{get:0,sse:0};state.set(role,counter);assert.equal(req.method,'GET');
 if(m[2]){
  counter.sse++;res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'});res.write('event: attendance-list\ndata: '+JSON.stringify(snapshot(role))+'\n\n');
  streams.set(role,res);req.on('close',()=>{if(streams.get(role)===res)streams.delete(role);});return;
 }
 counter.get++;res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(snapshot(role)));
}
async function scenario(browser,origin,role,width,out){
 const ctx=await browser.newContext({viewport:{width,height:900},timezoneId:'Asia/Tokyo',serviceWorkers:'block'}),page=await ctx.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));try{
  await page.goto(origin+'/tests/attendance_history_mock.html?role='+role);const from=page.getByLabel('开始日期（UTC）',{exact:true}),to=page.getByLabel('结束日期（UTC）',{exact:true});
  const pagination=page.getByRole('navigation',{name:'考勤列表分页'});await pagination.waitFor();await from.waitFor();
  const expected=role==='teacher'?57:3;await pagination.getByText(new RegExp(expected+' 条')).waitFor();
  if(role==='teacher'){await pagination.getByRole('button',{name:'下一页'}).click();await pagination.getByText('2 / 2 页 · 57 条',{exact:true}).waitFor();}
  const before={...state.get(role)};const search=page.getByLabel('搜索考勤',{exact:true}),phase=page.getByLabel('考勤状态',{exact:true});
  await search.fill('复合考勤');await phase.selectOption('已结束');await from.fill(day);await to.fill(day);
  const total=role==='teacher'?2:1;await pagination.getByText('1 / 1 页 · '+total+' 条',{exact:true}).waitFor();
  const table=page.getByRole('region',{name:'考勤列表'});
  await table.getByText('复合考勤起点',{exact:true}).waitFor();assert.equal(await table.getByText('复合考勤末点',{exact:true}).count(),role==='teacher'?1:0);
  for(const title of ['复合考勤之前','复合考勤之后','复合考勤进行中','其他课堂'])assert.equal(await table.getByText(title,{exact:true}).count(),0);
  const geom=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,fields:[...document.querySelectorAll('.attendance-history-tools input,.attendance-history-tools select,.attendance-history-tools button')].map(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,height:r.height};})}));
  assert(geom.scroll<=width+1&&geom.fields.length===5&&geom.fields.every(r=>r.left>=0&&r.right<=width+1&&r.height>=44),JSON.stringify(geom));
  await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:path.join(out,role+'-'+width+'.png')});
  await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
  const pagerBox=await pagination.boundingBox();assert(pagerBox&&pagerBox.y>=0&&pagerBox.y+pagerBox.height<=900+1,'pager visible after scrolling');
  await page.screenshot({path:path.join(out,role+'-'+width+'-pager.png')});
  // Actual pushed authorized snapshot stays live under the same filters.
  const update=[...dataset(role),make('pushed','复合考勤实时更新','2040-06-15T12:00:00.000Z')];
  if(role==='student'){delete update.at(-1).expected;delete update.at(-1).present_count;}
  assert(streams.get(role));streams.get(role).write('event: attendance-list\ndata: '+JSON.stringify(snapshot(role,update))+'\n\n');
  await pagination.getByText('1 / 1 页 · '+(total+1)+' 条',{exact:true}).waitFor();await table.getByText('复合考勤实时更新',{exact:true}).waitFor();
  await from.fill('2040-06-16');await page.getByRole('alert').getByText('开始日期不能晚于结束日期。',{exact:true}).waitFor();
  await page.getByRole('button',{name:'重置筛选',exact:true}).click();await pagination.getByText(new RegExp((expected+1)+' 条')).waitFor();
  assert.deepEqual(state.get(role),before,'filters must not fetch or reconnect');assert.deepEqual(errors,[]);console.log('PASS',role,width,geom);
 }finally{await ctx.close();}
}
(async()=>{const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-attendance-history-'));const out=process.env.SMARTCOURSE_VISUAL_DIR||cacheDir;fs.mkdirSync(out,{recursive:true});const server=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,plugins:[react(),{name:'attendance-history-synthetic',configureServer(s){s.middlewares.use(fixture);}}],server:{host:'127.0.0.1',port:0,hmr:false}});let browser;
 try{await server.listen();browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});const origin='http://127.0.0.1:'+server.httpServer.address().port;for(const width of [320,390,1440])for(const role of ['teacher','student'])await scenario(browser,origin,role,width,out);}
 finally{await browser?.close();for(const stream of streams.values())stream.end();await server.close();}
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
