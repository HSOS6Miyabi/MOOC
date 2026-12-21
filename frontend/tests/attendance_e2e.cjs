const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const http=require('node:http');
const os=require('node:os');
const {createCapture}=require('./visual_capture.cjs');
const capture=createCapture('attendance');
const {execFileSync}=require('node:child_process');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5174';
const db=process.env.DATABASE_URL;
const ids=Object.fromEntries(['teacher','alpha','zulu','class'].map(k=>[k,randomUUID()]));
const tokens=Object.fromEntries(['teacher','alpha','zulu'].map(k=>[k,randomUUID()]));
const prefix='attendance-ui-'+randomUUID().slice(0,8);
const extraStudents=Array.from({length:51},(_,i)=>({id:randomUUID(),name:'Page student '+String(i+1).padStart(3,'0'),no:'P'+String(i+1).padStart(3,'0')}));
const sql=statement=>execFileSync('psql',[db,'-v','ON_ERROR_STOP=1','-Atq'],{input:statement,encoding:'utf8',env:{...process.env,PGCLIENTENCODING:'UTF8'}}).trim();
const endpoint='/classes/'+ids.class+'/attendance';
const errors=[];
let browser,proxy,oldSettings,campusUrl,delayCampus=false;
const proxyKey=randomUUID().replaceAll('-','')+randomUUID().replaceAll('-','');
async function screenshot(page,name,target){
 if(target)await target.scrollIntoViewIfNeeded();
 await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
 const g=await page.evaluate(()=>({width:innerWidth,doc:document.documentElement.scrollWidth,overflow:[...document.querySelectorAll('.attendance-screen .panel,.attendance-table tbody tr,.attendance-table tbody td,.attendance-pin-wrap,.attendance-method-option')].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&(r.left< -1||r.right>innerWidth+1||e.scrollWidth>e.clientWidth+2)&&!e.closest('.attendance-table')?.matches(':has(table[style])');}).map(e=>e.className)}));
 assert.ok(g.doc<=g.width+1,name+' page overflow '+JSON.stringify(g));
 assert.deepEqual(g.overflow,[],name+' attendance layout overflow');
 await capture(page,name);
 const jpeg=await page.screenshot({type:'jpeg',quality:54,animations:'disabled'});
 const parts=jpeg.toString('base64').match(/.{1,6000}/g)||[];
 parts.forEach((part,i)=>console.log('MOOC_ATTENDANCE_VISUAL '+name+' '+(i+1)+'/'+parts.length+' '+part));
}
async function startCampus(){
 const ip=Object.values(os.networkInterfaces()).flat().find(i=>i&&i.family==='IPv4'&&!i.internal)?.address;
 assert.ok(ip,'test runner must provide a non-loopback network address');
 const backend=new URL(process.env.SMARTCOURSE_ATTENDANCE_BACKEND||'http://127.0.0.1:18314');
 proxy=http.createServer((req,res)=>{
  if(req.url!=='/attendance'||!['POST','OPTIONS'].includes(req.method)){res.writeHead(404).end();return;}
  if(delayCampus&&req.method==='POST'){req.resume();const timer=setTimeout(()=>{if(!res.destroyed)res.writeHead(503).end();},8000);res.on('close',()=>clearTimeout(timer));return;}
  const headers={'content-type':req.headers['content-type']||'application/json',origin:req.headers.origin||'', 'x-smartcourse-attendance-proxy':proxyKey,'x-smartcourse-attendance-ip':req.socket.remoteAddress};
  for(const name of ['access-control-request-method','access-control-request-headers','access-control-request-private-network'])if(req.headers[name])headers[name]=req.headers[name];
  const upstream=http.request(new URL('/api/v1/attendance/network-proof',backend),{method:req.method,headers},answer=>{res.writeHead(answer.statusCode,answer.headers);answer.pipe(res);});
  upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});req.pipe(upstream);
 });
 await new Promise((resolve,reject)=>{proxy.once('error',reject);proxy.listen(0,ip,resolve);});
 campusUrl='http://'+ip+':'+proxy.address().port+'/attendance';
 oldSettings=sql("SELECT COALESCE((SELECT jsonb_object_agg(k,v) FROM system_settings s CROSS JOIN LATERAL jsonb_each(s.value) e(k,v) WHERE s.key='runtime' AND k IN ('ATTENDANCE_NETWORK_URL','ATTENDANCE_NETWORK_PROXY_SECRET')),'{}'::jsonb)");
 const value=JSON.stringify({ATTENDANCE_NETWORK_URL:'',ATTENDANCE_NETWORK_PROXY_SECRET:''});
 sql("INSERT INTO system_settings(key,value) VALUES('runtime','"+value+"'::jsonb) ON CONFLICT(key) DO UPDATE SET value=system_settings.value||EXCLUDED.value");
 return ip;
}
async function api(role,path,method='GET',body){
 const res=await fetch(origin+'/api/v1'+path,{method,headers:{cookie:'smartcourse_session='+tokens[role],origin,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 const result=await res.json();assert.ok(res.ok,method+' '+path+' '+JSON.stringify(result));return result;
}
async function pageFor(role,mobile=false,slowList=false){
 const context=await browser.newContext(mobile?{viewport:{width:390,height:844},isMobile:true,hasTouch:true,geolocation:{latitude:35,longitude:139,accuracy:12},permissions:['geolocation']}:{viewport:{width:1440,height:900}});
 await context.addCookies([{name:'smartcourse_session',value:tokens[role],url:origin,httpOnly:true,sameSite:'Lax'}]);
 const page=await context.newPage();page.setDefaultTimeout(25000);
 page.on('pageerror',error=>errors.push(error.message));
 page.on('dialog',dialog=>void dialog.accept());
 await page.goto(origin+'/?class='+ids.class+'&tab=attendance');await page.locator('.shell').waitFor();
 await page.getByRole('heading',{name:'课程考勤',exact:true}).waitFor();
 if(slowList){
  const empty=page.getByText('暂无考勤记录。',{exact:true});
  await empty.waitFor();
  const listUrl=origin+'/api/v1'+endpoint;
  let reads=0;
  const slowRead=async route=>{
   reads++;
   const response=await route.fetch();
   await new Promise(resolve=>setTimeout(resolve,6200));
   await route.fulfill({response});
  };
  await page.route(listUrl,slowRead);
  try{
   await page.locator('.attendance-screen').getByRole('button',{name:'刷新',exact:true}).click();
   await page.getByText('正在读取考勤…',{exact:true}).waitFor();
   await empty.waitFor();
   assert.equal(reads,1,'the live list subscription must not repeat an outstanding manual read');
  }finally{await page.unroute(listUrl,slowRead);}
 }
 return {page,context};
}
function setup(){
 for(const role of ['teacher','alpha','zulu']){
  const name=role==='teacher'?'Attendance teacher':role==='alpha'?'Alpha':'Zulu';
  const no=role==='alpha'?'002':role==='zulu'?'001':'';
  sql(`INSERT INTO users(id,username,display_name,platform_role,student_no) VALUES('${ids[role]}','${prefix}-${role}','${name}','${role==='teacher'?'teacher':'student'}','${no}');
       INSERT INTO sessions(token,user_id,expires_at) VALUES('${tokens[role]}','${ids[role]}',now()+interval '1 hour');`);
 }
 sql(`INSERT INTO classes(id,owner_id,name) VALUES('${ids.class}','${ids.teacher}','${prefix}');
      INSERT INTO members(class_id,user_id,role) VALUES('${ids.class}','${ids.teacher}','teacher'),('${ids.class}','${ids.alpha}','student'),('${ids.class}','${ids.zulu}','student');`);
}
function cleanup(){
 const users=[ids.teacher,ids.alpha,ids.zulu,...extraStudents.map(s=>s.id)].map(id=>"'"+id+"'").join(',');
 sql(`DELETE FROM audit_log WHERE class_id='${ids.class}' OR actor_id IN (${users});
      DELETE FROM attendance_sessions WHERE class_id='${ids.class}';
      DELETE FROM members WHERE class_id='${ids.class}';
      DELETE FROM classes WHERE id='${ids.class}';
      DELETE FROM sessions WHERE user_id IN (${users});
      DELETE FROM users WHERE id IN (${users});`);
}
(async()=>{
 try{
  setup();const campusIp=await startCampus();browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROME});
  const teacher=await pageFor('teacher',false,true);
  const page=teacher.page;
  await page.getByRole('button',{name:'新建考勤',exact:true}).click();
  await page.getByLabel('考勤名称',{exact:true}).fill('课堂考勤 01');
  await page.getByText('管理员尚未配置校内考勤接口地址',{exact:true}).waitFor();
  assert.ok(await page.getByRole('checkbox',{name:'启用校内网络考勤',exact:true}).isDisabled());
  await screenshot(page,'01-teacher-create-desktop',page.getByRole('heading',{name:'新建考勤',exact:true}));
  await page.getByRole('button',{name:'保存考勤',exact:true}).click();
  const roster=page.getByRole('region',{name:'学生考勤名单'});
  await roster.waitFor();
  const body=roster.locator('tbody');
  assert.match(await body.locator('tr').first().innerText(),/Zulu/);
  await roster.getByRole('button',{name:'姓名',exact:true}).click();
  assert.match(await body.locator('tr').first().innerText(),/Alpha/);
  const toggle=roster.getByRole('switch',{name:'Alpha出勤'});
  assert.equal(await toggle.isChecked(),false);
  assert.match(await body.locator('tr').filter({hasText:'Alpha'}).innerText(),/待考勤/);
  await roster.getByRole('button',{name:'将 Zulu 设置为缺勤',exact:true}).click();
  assert.match(await body.locator('tr').filter({hasText:'Zulu'}).innerText(),/缺勤/);
  await toggle.check();
  const manualBefore=(await api('teacher',endpoint)).items.find(a=>a.title==='课堂考勤 01');
  const manualUrl=origin+'/api/v1'+endpoint+'/'+manualBefore.id;
  let releaseRefresh;
  const refreshGate=new Promise(resolve=>{releaseRefresh=resolve;});
  await page.route(manualUrl,async route=>{
   if(route.request().method()!=='GET')return route.continue();
   await refreshGate;
   await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'暂时无法读取名单'})});
  });
  try{
   await page.getByRole('button',{name:'批量保存出勤状态',exact:true}).click();
   await page.getByText('出勤状态已保存。',{exact:true}).waitFor();
   await page.getByText('正在刷新考勤名单…',{exact:true}).waitFor();
  }finally{releaseRefresh();}
  await page.getByRole('alert').filter({hasText:'修改已保存，但未能刷新考勤名单'}).waitFor();
  await page.unroute(manualUrl);
  const manualRow=page.getByRole('row').filter({hasText:'课堂考勤 01'});
  await manualRow.getByText('1 / 2',{exact:true}).waitFor();
  await manualRow.getByRole('button',{name:'管理',exact:true}).click();
  await roster.waitFor();
  const manual=(await api('teacher',endpoint)).items.find(a=>a.title==='课堂考勤 01');
  assert.equal(manual.present_count,1);
  const manualDetail=await api('teacher',endpoint+'/'+manual.id);
  const absent=manualDetail.items.find(s=>s.id===ids.zulu);
  assert.equal(absent.present,false);assert.equal(absent.source,'manual');
  await screenshot(page,'02-teacher-roster-desktop',roster);
  await page.setViewportSize({width:390,height:844});
  await page.getByLabel('学生考勤名单排序方式').selectOption('display_name');
  assert.match(await body.locator('tr').first().innerText(),/Alpha/);
  await screenshot(page,'03-teacher-roster-mobile',roster);
  await page.setViewportSize({width:1440,height:900});
  await page.getByRole('button',{name:'返回考勤列表',exact:true}).click();
  await page.getByRole('button',{name:'新建考勤',exact:true}).click();
  await page.getByLabel('考勤名称',{exact:true}).fill('课堂考勤 02');
  await page.getByText('管理员尚未配置校内考勤接口地址',{exact:true}).waitFor();
  const config=JSON.stringify({ATTENDANCE_NETWORK_URL:campusUrl,ATTENDANCE_NETWORK_PROXY_SECRET:proxyKey});
  sql("UPDATE system_settings SET value=value||'"+config+"'::jsonb WHERE key='runtime'");
  await page.getByRole('button',{name:'重新检测',exact:true}).click();
  await page.getByText('校内考勤接口可用',{exact:true}).waitFor();
  await page.getByRole('checkbox',{name:'启用校内网络考勤',exact:true}).check();
  await page.waitForFunction(value=>[...document.querySelectorAll('input')].some(e=>e.value===value),campusIp+'/16');
  assert.equal(await page.getByLabel('考勤网段（CIDR）').inputValue(),campusIp+'/16');
  assert.ok((await page.locator('.attendance-network-tools').innerText()).includes(campusIp));
  await page.getByText('启用四位动态码',{exact:true}).click();
  await page.getByText('启用精确位置考勤',{exact:true}).click();
  await page.getByLabel('纬度',{exact:true}).fill('35');await page.getByLabel('经度',{exact:true}).fill('139');
  await screenshot(page,'04-teacher-network-settings-desktop',page.getByText('考勤网段（CIDR）',{exact:true}));
  await page.getByRole('button',{name:'保存考勤',exact:true}).click();
  await page.getByRole('region',{name:'学生考勤名单'}).waitFor();
  const event=(await api('teacher',endpoint)).items.find(a=>a.title==='课堂考勤 02');
  await page.waitForFunction(()=>/^\d{4}$/.test(document.querySelector('[aria-label="当前考勤动态码"]')?.textContent||''));
  await screenshot(page,'05-teacher-code-desktop',page.getByLabel('当前考勤动态码'));
  await page.getByRole('button',{name:'大屏展示',exact:true}).click();
  const display=page.getByRole('dialog');
  await display.waitFor();
  await page.waitForFunction(()=>/^\d{4}$/.test(document.querySelector('[aria-label="大屏考勤码"]')?.textContent||''));
  const previousCode=await page.getByLabel('大屏考勤码').innerText();
  const bounds=await display.boundingBox();
  assert.ok(bounds&&bounds.width>=1439&&bounds.height>=899,'projection fills the viewport');
  await screenshot(page,'05a-teacher-presentation-desktop');
  await page.waitForFunction(old=>{const value=document.querySelector('[aria-label="大屏考勤码"]')?.textContent||'';return /^\d{4}$/.test(value)&&value!==old;},previousCode,{timeout:15000});
  await page.setViewportSize({width:390,height:720});
  await screenshot(page,'05b-teacher-presentation-mobile');
  await page.setViewportSize({width:1440,height:900});
  await page.getByRole('button',{name:'退出大屏',exact:true}).click();
  await display.waitFor({state:'hidden'});
  sql(`UPDATE attendance_sessions SET rotation_seconds=120,radius_m=100,max_accuracy_m=50,starts_at=now()-interval '30 seconds' WHERE id='${event.id}'`);
  const student=await pageFor('zulu',true);
  const row=student.page.getByRole('row').filter({hasText:'课堂考勤 02'});
  await screenshot(student.page,'06-student-list-mobile',row);
  await row.getByRole('button',{name:'自主考勤',exact:true}).click();
  await screenshot(student.page,'07-student-checkin-mobile',student.page.getByRole('heading',{name:'课堂考勤 02',exact:true}));
  const submissions=[];
  const track=req=>{if(req.method()==='POST'&&(req.url()===campusUrl||req.url().endsWith('/attendance/'+event.id+'/submit')))submissions.push(req.url());};
  student.page.on('request',track);
  await student.page.getByRole('button',{name:'开始考勤',exact:true}).click();
  const input=student.page.getByRole('textbox',{name:'四位动态码'});
  await input.waitFor();
  await screenshot(student.page,'08-student-code-mobile',student.page.locator('.attendance-pin-wrap'));
  const {code}=await api('teacher',endpoint+'/'+event.id+'/code');
  assert.deepEqual(submissions,[]);
  await input.fill(code);
  await student.page.getByText('考勤成功，已记录出勤。',{exact:true}).waitFor();
  student.page.off('request',track);
  assert.deepEqual(submissions,[campusUrl]);
  await screenshot(student.page,'09-student-success-mobile',student.page.locator('.attendance-success'));
  const detail=await api('teacher',endpoint+'/'+event.id);
  assert.equal(detail.items.find(r=>r.id===ids.zulu).present,true);
  assert.equal(detail.items.find(r=>r.id===ids.zulu).source,'self');
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('.attendance-table tbody tr')).some(row=>row.textContent.includes('Zulu')&&row.querySelector('[role=switch]')?.checked));
  const second=await pageFor('alpha',true);
  await second.page.getByRole('row').filter({hasText:'课堂考勤 02'}).getByRole('button',{name:'自主考勤',exact:true}).click();
  await second.page.getByRole('button',{name:'开始考勤',exact:true}).click();
  await second.page.getByRole('textbox',{name:'四位动态码'}).fill((await api('teacher',endpoint+'/'+event.id+'/code')).code);
  await second.page.getByRole('alert').filter({hasText:'考勤未通过，请重试或联系教师。'}).waitFor();
  assert.ok(!(await second.page.locator('.attendance-screen').innerText()).includes(campusIp));
  await screenshot(second.page,'10-student-failure-mobile',second.page.locator('.attendance-checkin'));
  await second.page.getByRole('button',{name:'开始考勤',exact:true}).click();
  const retry=second.page.getByRole('textbox',{name:'四位动态码'});
  await retry.waitFor();
  const retryCode=(await api('teacher',endpoint+'/'+event.id+'/code')).code;
  delayCampus=true;
  const begin=performance.now();
  try{
   await retry.fill(retryCode);
   await second.page.getByRole('alert').filter({hasText:'无法连接考勤服务，请确认已连接校内网络后重试。'}).waitFor();
   const elapsed=performance.now()-begin;
   assert.ok(elapsed>=3200&&elapsed<5200,'campus timeout: '+elapsed);
   await screenshot(second.page,'10a-student-timeout-mobile',second.page.locator('.attendance-checkin'));
  }finally{delayCampus=false;}
  assert.equal((await api('teacher',endpoint+'/'+event.id)).items.find(r=>r.id===ids.alpha).present,false);
  await second.context.close();
  sql("UPDATE attendance_sessions SET ends_at=now()-interval '1 second',starts_at=now()-interval '1 hour' WHERE class_id='"+ids.class+"'");
  await page.getByRole('tab',{name:'学习与成绩统计',exact:true}).click();
  await page.getByRole('tab',{name:'考勤统计',exact:true}).click();
  await page.getByRole('img',{name:'各项考勤出勤与缺勤人数'}).waitFor();
  await screenshot(page,'11-statistics-desktop',page.getByRole('heading',{name:'考勤统计',exact:true}));
  await page.setViewportSize({width:360,height:800});
  await screenshot(page,'12-statistics-mobile',page.getByRole('heading',{name:'考勤统计',exact:true}));
  sql("INSERT INTO users(id,username,display_name,platform_role,student_no) VALUES "+extraStudents.map(s=>`('${s.id}','${prefix}-${s.no}','${s.name}','student','${s.no}')`).join(',')+
      "; INSERT INTO members(class_id,user_id,role) VALUES "+extraStudents.map(s=>`('${ids.class}','${s.id}','student')`).join(','));
  const start=new Date(Date.now()-60000).toISOString(),end=new Date(Date.now()+3600000).toISOString();
  const large=await api('teacher',endpoint,'POST',{title:'大班考勤',starts_at:start,ends_at:end,code_enabled:false,location_enabled:false,network_enabled:false});
  await page.getByRole('tab',{name:'考勤',exact:true}).click();
  const rosterStream=page.waitForResponse(response=>{
   const url=new URL(response.url());
   return response.status()===200&&url.pathname==='/api/v1'+endpoint+'/events'&&url.searchParams.get('attendance_id')===large.id;
  });
  await page.getByRole('row').filter({hasText:'大班考勤'}).getByRole('button',{name:'管理',exact:true}).click();
  assert.match(await (await rosterStream).headerValue('content-type'),/^text\/event-stream/);
  const largeRoster=page.getByRole('region',{name:'学生考勤名单'});
  const pagination=page.getByRole('navigation',{name:'学生考勤名单分页'});
  const rows=largeRoster.locator('tbody tr');
  await pagination.getByText('1 / 2 页 · 53 条',{exact:true}).waitFor();
  assert.equal(await rows.count(),50);
  await pagination.getByRole('button',{name:'下一页'}).click();
  await pagination.getByText('2 / 2 页 · 53 条',{exact:true}).waitFor();
  assert.equal(await rows.count(),3);
  const search=page.getByRole('textbox',{name:'搜索学生',exact:true});
  await search.fill('Page student 051');
  await rows.filter({hasText:'Page student 051'}).waitFor();
  assert.equal(await rows.count(),1);
  await search.fill('');
  await pagination.getByText('1 / 2 页 · 53 条',{exact:true}).waitFor();
  await pagination.getByRole('button',{name:'下一页'}).click();
  const pageLayout=await pagination.evaluate(el=>{
   const [previous,next]=[...el.querySelectorAll('button')].map(b=>b.getBoundingClientRect());
   return {topDifference:Math.abs(previous.top-next.top),widthDifference:Math.abs(previous.width-next.width),overflow:el.scrollWidth>el.clientWidth+1};
  });
  assert.ok(pageLayout.topDifference<=1&&pageLayout.widthDifference<=1&&!pageLayout.overflow,'mobile pagination controls align');
  await screenshot(page,'13-large-roster-pagination-mobile',pagination);
  await page.getByRole('button',{name:'全部出勤',exact:true}).click();
  await page.getByText('待保存 53 项修改',{exact:true}).waitFor();
  await page.getByRole('button',{name:'批量保存出勤状态',exact:true}).click();
  await page.getByText('出勤状态已保存。',{exact:true}).waitFor();
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('button')).some(button=>button.textContent?.trim()==='刷新名单'&&!button.disabled));
  const largeDetail=await api('teacher',endpoint+'/'+large.id);
  assert.equal(largeDetail.items.length,53);
  assert.ok(largeDetail.items.every(s=>s.present));
  const lastStudent=extraStudents.at(-1);
  const target=largeDetail.items.find(s=>s.id===lastStudent.id);
  const largeUrl=origin+'/api/v1'+endpoint+'/'+large.id;
  const refreshRoster=page.getByRole('button',{name:'刷新名单',exact:true});
  const lastStatus=largeRoster.getByRole('switch',{name:lastStudent.name+'出勤',exact:true});
  await page.clock.install();
  let detailReads=0,releaseRead,storeSnapshot,failSnapshot;
  const holdResponse=new Promise(resolve=>{releaseRead=resolve;});
  const snapshot=new Promise((resolve,reject)=>{storeSnapshot=resolve;failSnapshot=reject;});
  const slowRoster=async route=>{
   if(route.request().method()!=='GET'||++detailReads!==1)return route.continue();
   try{
    // Capture a real snapshot before the other client edits the record.
    const response=await route.fetch();
    assert.equal(response.status(),200);
    assert.equal((await response.json()).items.find(s=>s.id===target.id).present,true);
    storeSnapshot();
    await holdResponse;
    await route.fulfill({response});
   }catch(error){failSnapshot(error);await route.abort().catch(()=>{});}
  };
  await page.route(largeUrl,slowRoster);
  try{
   assert.equal(await lastStatus.isChecked(),true);
   const requestStarted=page.waitForRequest(req=>req.url()===largeUrl&&req.method()==='GET');
   await refreshRoster.click();
   await requestStarted;
   await snapshot;
   await api('teacher',endpoint+'/'+large.id+'/records','POST',{rows:[{user_id:target.id,present:false,version:target.version}]});
   await page.clock.runFor(7000);
   assert.equal(detailReads,1,'the pushed roster change must not issue another GET during a slow manual read');
   assert.equal(await refreshRoster.isDisabled(),true);
   assert.equal(await lastStatus.isChecked(),true,'an in-flight action preserves the displayed snapshot');
   assert.equal(await rows.count(),3);
   releaseRead();
   await page.waitForFunction(label=>[...document.querySelectorAll('input[role=switch]')].some(input=>input.getAttribute('aria-label')===label&&!input.checked),lastStudent.name+'出勤');
   assert.equal(detailReads,1,'the real SSE snapshot wins over the stale response without another GET');
  }finally{releaseRead();await page.unroute(largeUrl,slowRoster);}

  let failedReads=0;
  const failedManualRead=route=>{
   failedReads++;
   return route.fulfill({status:503,json:{error:'名单手动刷新测试失败'}});
  };
  await page.route(largeUrl,failedManualRead);
  const readError=page.getByRole('alert').filter({hasText:'名单手动刷新测试失败'});
  try{
   await refreshRoster.click();
   await readError.waitFor();
   await page.getByText('名单最后更新：',{exact:false}).waitFor();
   assert.equal(await rows.count(),3,'a failed manual read preserves the current roster page');
   assert.equal(await lastStatus.isChecked(),false);
   await page.clock.runFor(7000);
   assert.equal(failedReads,1,'a failed manual read must not start an automatic retry');
  }finally{await page.unroute(largeUrl,failedManualRead);}
  const recovered=page.waitForResponse(res=>res.url()===largeUrl&&res.request().method()==='GET'&&res.status()===200);
  await refreshRoster.click();
  await recovered;
  await readError.waitFor({state:'hidden'});
  console.log('PASS attendance real roster push, slow read coalescing, and manual failure recovery');
  // Both the HTTP list and the live attendance-list event must see the same
  // fixture. Mocking only a list GET lets the authoritative event undo it.
  const priorTotal=(await api('teacher',endpoint)).items.length;
  sql("INSERT INTO attendance_sessions(id,class_id,created_by,title,starts_at,ends_at,code_secret,rotation_seconds,radius_m,max_accuracy_m) "+
      "SELECT gen_random_uuid(),class_id,created_by,'分页考勤 '||n,starts_at+n*interval '1 second',ends_at+n*interval '1 second',"+
      "'disabled-fixture-code',7,100,100 FROM attendance_sessions CROSS JOIN generate_series(1,50) n WHERE id='"+large.id+"';");
  const total=priorTotal+50;
  assert.equal((await api('teacher',endpoint)).items.length,total);
  await page.getByRole('button',{name:'返回考勤列表',exact:true}).click();
  const listPagination=page.getByRole('navigation',{name:'考勤列表分页'});
  await listPagination.getByText('1 / 2 页 · '+total+' 条',{exact:true}).waitFor();
  await listPagination.getByRole('button',{name:'下一页'}).click();
  await listPagination.getByText('2 / 2 页 · '+total+' 条',{exact:true}).waitFor();
  await page.getByRole('row').filter({hasText:'大班考勤'}).getByRole('button',{name:'管理',exact:true}).click();
  await largeRoster.waitFor();
  await page.getByRole('button',{name:'返回考勤列表',exact:true}).click();
  await listPagination.getByText('2 / 2 页 · '+total+' 条',{exact:true}).waitFor();
  await page.getByRole('row').filter({hasText:'大班考勤'}).waitFor();
  console.log('PASS attendance real list pagination agrees with the live snapshots and preserves page on return');
  const historyTeacher=(await api('teacher',endpoint)).items;
  const historyStudent=(await api('zulu',endpoint)).items;
  const inserted=historyTeacher.filter(a=>a.title.startsWith('分页考勤 '));
  assert.equal(inserted.length,50);assert(!historyStudent.some(a=>inserted.some(t=>t.id===a.id)),'student snapshot must omit unassigned teacher history');
  const historyDay=new Date(inserted[0].starts_at).toISOString().slice(0,10);
  const historyCount=inserted.filter(a=>new Date(a.starts_at).toISOString().slice(0,10)===historyDay).length;
  await page.getByLabel('搜索考勤',{exact:true}).fill('分页考勤 ');
  await page.getByLabel('开始日期（UTC）',{exact:true}).fill(historyDay);
  await page.getByLabel('结束日期（UTC）',{exact:true}).fill(historyDay);
  await listPagination.getByText('1 / 1 页 · '+historyCount+' 条',{exact:true}).waitFor();
  await page.getByRole('button',{name:'重置筛选',exact:true}).click();
  await listPagination.getByText('1 / 2 页 · '+total+' 条',{exact:true}).waitFor();
  console.log('PASS actual PG authorized teacher and student history scope, date filters and page reset');
  await student.context.close();await teacher.context.close();
  assert.deepEqual(errors,[]);
  console.log('PASS attendance teacher switches, sorting, mobile automatic code submission, geolocation and statistics');
 }finally{
  if(browser)await browser.close();
  if(proxy)await new Promise(resolve=>proxy.close(resolve));
  if(oldSettings!==undefined)sql("UPDATE system_settings SET value=(value-'ATTENDANCE_NETWORK_URL'-'ATTENDANCE_NETWORK_PROXY_SECRET')||'"+oldSettings.replaceAll("'","''")+"'::jsonb WHERE key='runtime'");
  cleanup();
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
