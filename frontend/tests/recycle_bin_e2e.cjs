'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {createCapture}=require('./visual_capture.cjs');
const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5174';
const database=process.env.DATABASE_URL;
const capture=createCapture('recycle-bin');
const id=Object.fromEntries(['teacher','student','outsider','class','collection','item','comment','privateComment','conversation'].map(key=>[key,randomUUID()]));
const sessions=Object.fromEntries(['teacher','student','outsider'].map(key=>[key,randomUUID()]));
const sql=statement=>execFileSync('psql',[database,'-v','ON_ERROR_STOP=1','-Atq','-c',statement],{encoding:'utf8'});
const errors=[];
let browser;

async function open(role,viewport){
 const context=await browser.newContext({viewport});
 await context.addCookies([{name:'smartcourse_session',value:sessions[role],url:origin,httpOnly:true,sameSite:'Lax'}]);
 const page=await context.newPage();
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto(origin);
 await page.locator('.shell').waitFor();
 if(viewport.width<760)await page.getByRole('button',{name:'打开导航'}).click();
 await page.getByRole('button',{name:'回收站',exact:true}).click();
 await page.getByRole('heading',{name:'回收站',exact:true}).waitFor();
 await page.getByText(/内容在回收站保留 90 天/).waitFor();
 return {context,page};
}
async function layout(page,name){
 await capture(page,name);
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' page has no horizontal overflow');
 assert.equal(await page.getByRole('button',{name:'问 AI',exact:true}).count(),0,'recycle page leaves room for restore controls');
 const rows=page.locator('.responsive-record-table tbody tr');
 for(const time of await page.locator('time').all()){
  assert.match(await time.innerText(),/^\d{4}\/\d{2}\/\d{2}\s\d{2}:\d{2}$/,'Chinese 24-hour date format');
 }
 for(const row of await rows.all()){
  assert.ok(await row.evaluate(el=>{const r=el.getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth+1;}),name+' row fits viewport');
 }
}
async function restore(page,name){
 const button=page.getByRole('button',{name:'恢复 '+name,exact:true});
 await button.click();
 await page.getByRole('status').filter({hasText:'已恢复：'+name}).waitFor();
 await button.waitFor({state:'detached'});
}
async function main(){
 sql("INSERT INTO users(id,username,display_name,platform_role) VALUES "+['teacher','student','outsider'].map(role=>"('"+id[role]+"','recycle-"+id[role]+"','"+({teacher:'回收站教师',student:'回收站学生',outsider:'班外学生'})[role]+"','"+(role==='teacher'?'teacher':'student')+"')").join(',')+"; INSERT INTO sessions(token,user_id,expires_at) VALUES "+['teacher','student','outsider'].map(role=>"('"+sessions[role]+"','"+id[role]+"',now()+interval '1 day')").join(',')+";");
 sql("INSERT INTO classes(id,owner_id,name) VALUES ('"+id.class+"','"+id.teacher+"','回收站功能测试教学班'); INSERT INTO members(class_id,user_id,role) VALUES ('"+id.class+"','"+id.teacher+"','teacher'),('"+id.class+"','"+id.student+"','student'); INSERT INTO collections(id,owner_id,kind,name,deleted) VALUES ('"+id.collection+"','"+id.teacher+"','resource','已删除的共享资料集',true); INSERT INTO class_collections(class_id,collection_id) VALUES ('"+id.class+"','"+id.collection+"'); INSERT INTO items(id,collection_id,title,kind,body_markdown,deleted) VALUES ('"+id.item+"','"+id.collection+"','数据库实验讲义与附图','content','正文',true); INSERT INTO comments(id,class_id,author_id,target_kind,body,deleted) VALUES ('"+id.comment+"','"+id.class+"','"+id.student+"','class','学生讨论与附图',true),('"+id.privateComment+"','"+id.class+"','"+id.teacher+"','class','教师讨论',true); INSERT INTO ai_conversations(id,user_id,class_id,title,deleted_at) VALUES ('"+id.conversation+"','"+id.student+"','"+id.class+"','个人 AI 历史会话',now());");
 browser=await chromium.launch({headless:true});
 const teacher=await open('teacher',{width:1440,height:900});
 await teacher.page.getByRole('row').filter({hasText:'数据库实验讲义与附图'}).getByText('先恢复所属内容').waitFor();
 assert.equal(await teacher.page.getByText('个人 AI 历史会话',{exact:true}).count(),0);
 await layout(teacher.page,'teacher-desktop');
 await teacher.page.setViewportSize({width:390,height:720});
 await layout(teacher.page,'teacher-mobile');
 await teacher.page.setViewportSize({width:320,height:720});
 await layout(teacher.page,'teacher-small-mobile');
 await teacher.page.setViewportSize({width:1440,height:900});
 await teacher.page.getByPlaceholder('名称或所属位置').fill('数据库实验讲义');
 await teacher.page.getByRole('button',{name:'查询',exact:true}).click();
 await teacher.page.getByRole('row').filter({hasText:'数据库实验讲义与附图'}).waitFor();
 await teacher.page.getByPlaceholder('名称或所属位置').fill('');
 await teacher.page.getByRole('button',{name:'查询',exact:true}).click();
 await teacher.page.getByRole('checkbox',{name:'选择 已删除的共享资料集',exact:true}).check();
 await teacher.page.getByRole('checkbox',{name:'选择 数据库实验讲义与附图',exact:true}).check();
 await teacher.page.getByRole('button',{name:'批量恢复',exact:true}).click();
 await teacher.page.getByText('已恢复 2 项，失败 0 项。',{exact:true}).waitFor();
 assert.equal(await teacher.page.getByRole('button',{name:'永久清理选中项'}).count(),0);
 await teacher.context.close();

 const student=await open('student',{width:390,height:720});
 await student.page.getByRole('row').filter({hasText:'学生讨论与附图'}).waitFor();
 assert.equal(await student.page.getByText('教师讨论',{exact:true}).count(),0);
 await layout(student.page,'student-mobile');
 await student.page.getByLabel('内容类型').selectOption('conversation');
 await student.page.getByRole('row').filter({hasText:'个人 AI 历史会话'}).waitFor();
 await restore(student.page,'个人 AI 历史会话');
 await student.page.getByLabel('内容类型').selectOption('comment');
 await restore(student.page,'学生讨论与附图');
 await student.page.getByText('回收站没有符合条件的内容。',{exact:true}).waitFor();
 await student.context.close();

 const outsider=await open('outsider',{width:1440,height:900});
 await outsider.page.getByText('回收站没有符合条件的内容。',{exact:true}).waitFor();
 await layout(outsider.page,'empty-recycle-bin');
 await outsider.context.close();
 assert.deepEqual(errors,[]);
 console.log('PASS recycle bin desktop and mobile, parent restoration, student privacy, filtering, empty state');
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{
 if(browser)await browser.close();
 sql("DELETE FROM ai_conversations WHERE id='"+id.conversation+"'; DELETE FROM comments WHERE id IN ('"+id.comment+"','"+id.privateComment+"'); DELETE FROM items WHERE id='"+id.item+"'; DELETE FROM class_collections WHERE collection_id='"+id.collection+"'; DELETE FROM collections WHERE id='"+id.collection+"'; DELETE FROM members WHERE class_id='"+id.class+"'; DELETE FROM classes WHERE id='"+id.class+"'; DELETE FROM sessions WHERE user_id IN ('"+id.teacher+"','"+id.student+"','"+id.outsider+"'); DELETE FROM users WHERE id IN ('"+id.teacher+"','"+id.student+"','"+id.outsider+"');");
});
