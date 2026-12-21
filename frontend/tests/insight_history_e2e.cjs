'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const day='2040-06-15';
const profile={id:'fixture-student',name:'合成学生',student_no:'fixture',observed_days:2,expected:1,completed:0,completion_pct:0,activity_minutes:4,resources:0,comments:0,submitted:0,last_activity:null,inactive_days:0,graded:0,grade_pct:null,missed:0,topics:[]};
const alert={id:'fixture-alert',student_id:profile.id,name:profile.name,student_no:'fixture',kind:'completion',severity:'high',status:'in_progress',reason:{actual:0,threshold:50,suggestion:'合成建议'},opened_at:'2040-06-14T00:00:00Z',due_at:'2040-06-20T00:00:00Z',responded_at:null,overdue:false,cleared_at:null,acknowledged_at:null,message:'课堂反馈',initial_profile:profile,latest_profile:profile};
const item=(id,created_at,action,note,student_message)=>({id,created_at,action,note,student_message,actor:'合成教师',actor_username:'fixture-teacher'});
const all=[
 item('before','2040-06-14T23:59:59.999Z','record','复合前','复合通知之前'),
 item('first','2040-06-15T00:00:00.000Z','record','复合起点','复合通知起点'),
 item('private','2040-06-15T12:00:00.000Z','record','复合私人记录',''),
 item('wrong-action','2040-06-15T13:00:00.000Z','start','复合不同类型',''),
 item('other','2040-06-15T14:00:00.000Z','record','其他内容','其他通知'),
 item('last','2040-06-15T23:59:59.999Z','record','复合末点','复合通知末点'),
 item('after','2040-06-16T00:00:00.000Z','record','复合之后','复合通知之后')
];
const requests=new Map(),streams=new Set();
const event=(kind,data={})=>'event: '+kind+'\ndata: '+JSON.stringify(data)+'\n\n';
function fixture(req,res,next){
 const url=new URL(req.url,'http://localhost'),m=url.pathname.match(/^\/api\/v1\/classes\/fixture-(teacher|student)\/insights(.*)$/);
 if(!m)return next();
 assert.equal(req.method,'GET','read-only fixture');const role=m[1],suffix=m[2],counts=requests.get(role)||{};requests.set(role,counts);counts[suffix]=(counts[suffix]||0)+1;
 const json=(value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
 if(suffix==='/events'){res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'});res.flushHeaders();res.write(event('ready'));streams.add(res);res.on('close',()=>streams.delete(res));return;}
 if(!suffix)return json({can_manage:role==='teacher',profiles:[profile],alerts:[alert],trends:[],courses:[],teachers:[],observation_days:7,enabled:true,last_scan_at:null});
 if(suffix==='/rules')return json({rules:{enabled:true}});
 if(suffix==='/alerts/fixture-alert'){
  if(role==='teacher')return json({alert,events:all});
  return json({alert:{id:alert.id,status:alert.status,acknowledged_at:null},events:all.filter(x=>x.student_message).map(({id,created_at,student_message})=>({id,created_at,student_message}))});
 }
 return json({},404);
}
async function scenario(browser,origin,role,width,out){
 const ctx=await browser.newContext({viewport:{width,height:900},timezoneId:'Asia/Tokyo',serviceWorkers:'block'}),page=await ctx.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));try{
  await page.goto(origin+'/tests/insight_history_mock.html?role='+role);
  const teacher=role==='teacher';await page.getByRole('button',{name:teacher?'查看与处理':'通知历史',exact:true}).click();
  const region=page.getByRole('region',{name:teacher?'处理历史记录':'通知历史记录'}),from=region.getByLabel('开始日期（UTC）',{exact:true}),to=region.getByLabel('结束日期（UTC）',{exact:true});
  await from.waitFor();await region.getByRole('status').getByText(teacher?'显示 7 / 7 条记录':'显示 5 / 5 条记录',{exact:true}).waitFor();
  if(teacher){await page.getByPlaceholder('填写原因核实、干预安排或效果评估',{exact:true}).fill('尚未保存的合成草稿');await page.getByPlaceholder('填写学生需要看到的学习建议',{exact:true}).fill('尚未保存的合成通知');}
  const before={...requests.get(role)};
  await region.getByLabel(teacher?'搜索处理记录':'搜索通知',{exact:true}).fill('复合');
  if(teacher)await region.getByLabel('处理类型',{exact:true}).selectOption('record');
  else assert.equal(await region.getByLabel('处理类型',{exact:true}).count(),0);
  await from.fill(day);await to.fill(day);
  await region.getByRole('status').getByText(teacher?'显示 3 / 7 条记录':'显示 2 / 5 条记录',{exact:true}).waitFor();
  await region.getByText('复合通知起点',{exact:false}).waitFor();await region.getByText('复合通知末点',{exact:false}).waitFor();
  assert.equal(await region.getByText('复合通知之前',{exact:false}).count(),0);assert.equal(await region.getByText('复合通知之后',{exact:false}).count(),0);
  assert.equal(await region.getByText('复合不同类型',{exact:false}).count(),0);assert.equal(await region.getByText('复合私人记录',{exact:true}).count(),teacher?1:0);
  const chronology=await region.innerText();assert(chronology.indexOf('复合通知起点')<chronology.indexOf('复合通知末点'),'original chronological order');if(teacher)assert(chronology.indexOf('复合通知起点')<chronology.indexOf('复合私人记录')&&chronology.indexOf('复合私人记录')<chronology.indexOf('复合通知末点'));
  if(!teacher){assert.equal(await region.getByText('合成教师',{exact:false}).count(),0);assert.equal(await region.getByText('复合起点',{exact:true}).count(),0);}
  if(teacher){assert.equal(await page.getByPlaceholder('填写原因核实、干预安排或效果评估',{exact:true}).inputValue(),'尚未保存的合成草稿');assert.equal(await page.getByPlaceholder('填写学生需要看到的学习建议',{exact:true}).inputValue(),'尚未保存的合成通知');}
  const geometry=await page.evaluate(()=>({w:innerWidth,scroll:document.documentElement.scrollWidth,fields:[...document.querySelectorAll('.insight-history-filters input,.insight-history-filters select,.insight-history-filters button')].map(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,height:r.height};})}));
  assert(geometry.scroll<=width+1&&geometry.fields.length===(teacher?5:4)&&geometry.fields.every(r=>r.left>=0&&r.right<=width+1&&r.height>=44),JSON.stringify(geometry));
  await region.locator('input').first().scrollIntoViewIfNeeded();await page.screenshot({path:path.join(out,role+'-'+width+'.png')});
  await region.getByText('复合通知末点',{exact:false}).scrollIntoViewIfNeeded();await page.screenshot({path:path.join(out,role+'-'+width+'-records.png')});
  await from.fill('2040-06-16');await region.getByRole('alert').getByText('开始日期不能晚于结束日期。',{exact:true}).waitFor();
  await region.getByRole('button',{name:'重置筛选',exact:true}).click();
  await region.getByRole('status').getByText(teacher?'显示 7 / 7 条记录':'显示 5 / 5 条记录',{exact:true}).waitFor();
  if(teacher){assert.equal(await page.getByPlaceholder('填写原因核实、干预安排或效果评估',{exact:true}).inputValue(),'尚未保存的合成草稿');assert.equal(await page.getByPlaceholder('填写学生需要看到的学习建议',{exact:true}).inputValue(),'尚未保存的合成通知');}
  assert.deepEqual(requests.get(role),before,'filters must not generate network requests');assert.deepEqual(errors,[]);console.log('PASS',role,width,geometry);
 }finally{await ctx.close();}
}
(async()=>{const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-insight-history-'));const out=process.env.SMARTCOURSE_VISUAL_DIR||cacheDir;fs.mkdirSync(out,{recursive:true});const server=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,plugins:[react(),{name:'insight-history-synthetic',configureServer(s){s.middlewares.use(fixture);}}],server:{host:'127.0.0.1',port:0,hmr:false}});let browser;
 try{await server.listen();browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});const origin='http://127.0.0.1:'+server.httpServer.address().port;for(const width of [320,390,1440])for(const role of ['teacher','student'])await scenario(browser,origin,role,width,out);}
 finally{await browser?.close();for(const stream of streams)stream.end();await server.close();}
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
