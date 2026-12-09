const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5174';
const db=process.env.DATABASE_URL;
const ids=Object.fromEntries(['teacher','alpha','zulu','class'].map(k=>[k,randomUUID()]));
const tokens=Object.fromEntries(['teacher','alpha','zulu'].map(k=>[k,randomUUID()]));
const prefix='attendance-ui-'+randomUUID().slice(0,8);
const sql=statement=>execFileSync('psql',[db,'-v','ON_ERROR_STOP=1','-Atq','-c',statement],{encoding:'utf8'}).trim();
const endpoint='/classes/'+ids.class+'/attendance';
const errors=[];
let browser;
async function api(role,path,method='GET',body){
 const res=await fetch(origin+'/api/v1'+path,{method,headers:{cookie:'smartcourse_session='+tokens[role],origin,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 const result=await res.json();assert.ok(res.ok,method+' '+path+' '+JSON.stringify(result));return result;
}
async function pageFor(role,mobile=false){
 const context=await browser.newContext(mobile?{viewport:{width:390,height:844},isMobile:true,hasTouch:true,geolocation:{latitude:35,longitude:139,accuracy:12},permissions:['geolocation']}:{viewport:{width:1440,height:900}});
 await context.addCookies([{name:'smartcourse_session',value:tokens[role],url:origin,httpOnly:true,sameSite:'Lax'}]);
 const page=await context.newPage();page.setDefaultTimeout(25000);
 page.on('pageerror',error=>errors.push(error.message));
 page.on('dialog',dialog=>void dialog.accept());
 await page.goto(origin+'/?class='+ids.class+'&tab=attendance');await page.locator('.shell').waitFor();
 await page.getByRole('heading',{name:'课程考勤',exact:true}).waitFor();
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
 const users=['teacher','alpha','zulu'].map(k=>"'"+ids[k]+"'").join(',');
 sql(`DELETE FROM audit_log WHERE class_id='${ids.class}' OR actor_id IN (${users});
      DELETE FROM attendance_sessions WHERE class_id='${ids.class}';
      DELETE FROM members WHERE class_id='${ids.class}';
      DELETE FROM classes WHERE id='${ids.class}';
      DELETE FROM sessions WHERE user_id IN (${users});
      DELETE FROM users WHERE id IN (${users});`);
}
(async()=>{
 try{
  setup();browser=await chromium.launch({headless:true});
  const teacher=await pageFor('teacher');
  const page=teacher.page;
  await page.getByRole('button',{name:'新建考勤',exact:true}).click();
  await page.getByLabel('考勤名称',{exact:true}).fill('Manual attendance');
  await page.getByRole('button',{name:'保存考勤',exact:true}).click();
  const roster=page.getByRole('region',{name:'学生考勤名单'});
  await roster.waitFor();
  const body=roster.locator('tbody');
  assert.match(await body.locator('tr').first().innerText(),/Zulu/);
  await roster.getByRole('button',{name:'姓名',exact:true}).click();
  assert.match(await body.locator('tr').first().innerText(),/Alpha/);
  const toggle=roster.getByRole('switch',{name:'Alpha出勤'});
  assert.equal(await toggle.isChecked(),false);
  await toggle.check();
  await page.getByRole('button',{name:'批量保存出勤状态',exact:true}).click();
  await page.getByText('出勤状态已保存。',{exact:true}).waitFor();
  const manual=(await api('teacher',endpoint)).items.find(a=>a.title==='Manual attendance');
  assert.equal(manual.present_count,1);
  const start=new Date(Date.now()-30000).toISOString(),end=new Date(Date.now()+3600000).toISOString();
  const event=await api('teacher',endpoint,'POST',{title:'Mobile check-in',starts_at:start,ends_at:end,code_enabled:true,location_enabled:true,latitude:35,longitude:139});
  sql(`UPDATE attendance_sessions SET rotation_seconds=120,radius_m=100,max_accuracy_m=50,starts_at=now()-interval '30 seconds' WHERE id='${event.id}'`);
  const student=await pageFor('zulu',true);
  const row=student.page.getByRole('row').filter({hasText:'Mobile check-in'});
  await row.getByRole('button',{name:'自主考勤',exact:true}).click();
  await student.page.getByRole('button',{name:'获取位置并准备考勤',exact:true}).click();
  const input=student.page.getByRole('textbox',{name:'四位动态码'});
  await input.waitFor();
  const {code}=await api('teacher',endpoint+'/'+event.id+'/code');
  await input.fill(code);
  await student.page.getByText('考勤成功，已记录出勤。',{exact:true}).waitFor();
  const detail=await api('teacher',endpoint+'/'+event.id);
  assert.equal(detail.items.find(r=>r.id===ids.zulu).present,true);
  assert.equal(detail.items.find(r=>r.id===ids.zulu).source,'self');
  await page.getByRole('tab',{name:'学习与成绩统计',exact:true}).click();
  await page.getByRole('tab',{name:'考勤统计',exact:true}).click();
  await page.getByRole('img',{name:'各项考勤出勤与缺勤人数'}).waitFor();
  await student.context.close();await teacher.context.close();
  assert.deepEqual(errors,[]);
  console.log('PASS attendance teacher switches, sorting, mobile automatic code submission, geolocation and statistics');
 }finally{
  if(browser)await browser.close();
  cleanup();
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
