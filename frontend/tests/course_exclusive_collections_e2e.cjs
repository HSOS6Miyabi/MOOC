'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {createCapture}=require('./visual_capture.cjs');
// Only the official disposable integration service, never a live classroom.
assert.equal(process.env.GITHUB_ACTIONS,'true');
const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5174';
const database=process.env.DATABASE_URL;
assert.ok(['localhost','127.0.0.1'].includes(new URL(origin).hostname));
assert.ok(['localhost','127.0.0.1'].includes(new URL(database).hostname));
assert.equal(new URL(database).pathname,'/smartcourse');
const capture=createCapture('course-exclusive-collections');
const id=Object.fromEntries(['teacher','student','admin','class','second','shared','item','independentItem'].map(k=>[k,randomUUID()]));
const token=Object.fromEntries(['teacher','student','admin'].map(k=>[k,randomUUID()]));
const tag='exclusive-'+randomUUID().slice(0,8), className=tag+' 软件工程一班', secondName=tag+' 软件工程二班', sharedName=tag+' 共享材料';
const sql=statement=>execFileSync('psql',[database,'-v','ON_ERROR_STOP=1','-Atq','-c',statement],{encoding:'utf8'}).trim();
async function api(role,endpoint,method='GET',body,expected=200){
 const res=await fetch(origin+'/api/v1'+endpoint,{method,headers:{cookie:'smartcourse_session='+token[role],origin,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 const value=await res.json();assert.equal(res.status,expected,method+' '+endpoint+' '+JSON.stringify(value));return value;
}
const errors=[];
async function main(){
 sql("INSERT INTO users(id,username,display_name,platform_role) VALUES "+['teacher','student','admin'].map(r=>"('"+id[r]+"','"+tag+'-'+r+"','"+tag+' '+r+"','"+r+"')").join(',')+"; INSERT INTO sessions(token,user_id,expires_at) VALUES "+['teacher','student','admin'].map(r=>"('"+token[r]+"','"+id[r]+"',now()+interval '1 day')").join(',')+";");
 sql("INSERT INTO classes(id,owner_id,name) VALUES ('"+id.class+"','"+id.teacher+"','"+className+"'),('"+id.second+"','"+id.teacher+"','"+secondName+"'); INSERT INTO members(class_id,user_id,role) VALUES ('"+id.class+"','"+id.teacher+"','teacher'),('"+id.second+"','"+id.teacher+"','teacher'),('"+id.class+"','"+id.student+"','student'); INSERT INTO collections(id,owner_id,kind,name,published) VALUES ('"+id.shared+"','"+id.teacher+"','resource','"+sharedName+"',true); INSERT INTO class_collections(class_id,collection_id) VALUES ('"+id.class+"','"+id.shared+"'),('"+id.second+"','"+id.shared+"');");
 const browser=await chromium.launch({headless:true});
 try{
  const context=await browser.newContext({viewport:{width:1440,height:900}});
  await context.addCookies([{name:'smartcourse_session',value:token.teacher,url:origin,httpOnly:true,sameSite:'Lax'}]);
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin);await page.locator('.shell').waitFor();await page.locator('.class-card').filter({hasText:className}).click();
  const formSummary=page.locator('summary').filter({hasText:'创建课程专属集合'});
  const linkSummary=page.locator('summary').filter({hasText:'关联共享集合'});
  const form=formSummary.locator('..'),linkForm=linkSummary.locator('..');
  await formSummary.waitFor();await linkSummary.waitFor();
  assert.equal(await form.evaluate(details=>details.open),false,'exclusive creation starts collapsed');
  assert.equal(await linkForm.evaluate(details=>details.open),false,'shared linking starts collapsed');
  await formSummary.focus();await page.keyboard.press('Enter');
  assert.equal(await form.evaluate(details=>details.open),true,'exclusive creation opens from the keyboard');
  assert.equal(await linkForm.evaluate(details=>details.open),false,'the second management panel remains collapsed');
  await linkSummary.click();
  assert.equal(await linkForm.evaluate(details=>details.open),true,'shared linking opens independently');
  const refreshShared=page.getByRole('button',{name:'刷新共享集合',exact:true});
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('button')).some(button=>button.textContent?.includes('刷新共享集合')&&!button.disabled));
  assert.equal(await refreshShared.isVisible(),true,'shared collection directory can be refreshed while its panel is open');
  assert.equal(await refreshShared.isEnabled(),true);
  const sharedCard=page.locator('.class-card').filter({hasText:sharedName});await sharedCard.waitFor();
  const assertBelowCard=async card=>{
   const [tile,create,link]=await Promise.all([card.boundingBox(),form.boundingBox(),linkForm.boundingBox()]);
   assert.ok(tile&&create&&link&&tile.y+tile.height<=create.y&&create.y<link.y,'course and resource cards must appear before both management forms');
  };
  for(const width of [1440,390,320]){
   await page.setViewportSize({width,height:900});
   await assertBelowCard(sharedCard);
   await form.scrollIntoViewIfNeeded();
   await capture(page,'create-'+width);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
   const button=page.getByRole('button',{name:'创建专属集合',exact:true});
   assert.ok(await button.evaluate(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth+1;}));
  }
  await page.getByLabel('专属集合名称').fill(tag+' 专属课程集');
  await page.getByLabel('专属集合类型').selectOption('course');
  await page.getByLabel('专属集合介绍').fill('仅当前班级的合成课程说明。');
  await page.getByRole('button',{name:'创建专属集合',exact:true}).click();
  await page.getByRole('status').filter({hasText:'已创建课程专属集合'}).waitFor();
  const card=page.locator('.class-card').filter({hasText:tag+' 专属课程集'});
  await card.waitFor();assert.match(await card.innerText(),/课程专属/);
  await assertBelowCard(card);
  const rows=(await api('teacher','/classes/'+id.class+'/collections')).items;
  const dedicated=rows.find(c=>c.name===tag+' 专属课程集');
  assert.ok(dedicated);assert.equal(dedicated.exclusive_class_id,id.class);assert.equal(dedicated.published,false);
  const other=await api('teacher','/classes/'+id.class+'/collections','POST',{create_exclusive:true,kind:'resource',name:tag+' 独立删除'});
  assert.ok(other.id);
  sql("INSERT INTO items(id,collection_id,title,kind,body_markdown) VALUES ('"+id.independentItem+"','"+other.id+"','独立删除合成课件','content','保留直到永久到期');");
  await api('teacher','/collections/'+other.id,'PATCH',{deleted:true});
  assert.equal((await api('teacher','/classes/'+id.second+'/collections')).items.some(c=>c.id===dedicated.id),false);
  // Same legitimate teacher owns both classes; ordinary shared linking must reject the dedicated type.
  const invalid=await api('teacher','/classes/'+id.second+'/collections','POST',{collection_id:dedicated.id},400);
  assert.ok(JSON.stringify(invalid).includes('专属集合'));
  await api('teacher','/classes/'+id.class+'/collections/'+dedicated.id,'DELETE',undefined,400);
  await api('teacher','/collections/'+dedicated.id,'PATCH',{published:true});
  const student=(await api('student','/classes/'+id.class+'/collections')).items;
  assert.ok(student.some(c=>c.id===dedicated.id));assert.ok(student.some(c=>c.id===id.shared));
  assert.equal((await api('student','/collections')).items.some(c=>c.id===dedicated.id),false);
  sql("INSERT INTO items(id,collection_id,title,kind,body_markdown) VALUES ('"+id.item+"','"+dedicated.id+"','合成专属课件','content','保留原文');");
  // Private templates create a new independent collection, not an association onto the original.
  const template=await api('teacher','/course-templates','POST',{class_id:id.class,name:tag+' 私有模板',shared:false});
  const cloned=await api('teacher','/course-templates/'+template.id+'/instantiate','POST',{name:tag+' 独立副本'});
  const cloneRows=(await api('teacher','/classes/'+cloned.id+'/collections')).items;
  const clone=cloneRows.find(c=>c.name===dedicated.name);
  assert.ok(clone);assert.notEqual(clone.id,dedicated.id);assert.equal(clone.exclusive_class_id,cloned.id);
  assert.equal((await api('teacher','/collections/'+clone.id+'/items')).items[0].body_markdown,'保留原文');
  await api('admin','/course-templates/'+template.id,'PATCH',{shared:true},400);
  // Positive control: the other class has only the original shared collection.
  const sharedCopy=await api('teacher','/classes/'+id.second+'/copy','POST',{name:tag+' 普通共享副本'});
  assert.equal(sharedCopy.count,1);assert.equal(sharedCopy.ids.length,1);
  const sharedCopyRows=(await api('teacher','/classes/'+sharedCopy.ids[0]+'/collections')).items;
  assert.deepEqual(sharedCopyRows.map(c=>[c.id,c.exclusive_class_id]),[[id.shared,null]]);
  await api('teacher','/classes/'+id.class+'/copy','POST',{name:tag+' 禁止共享原专属'},400);
  assert.equal(sql("SELECT count(*) FROM classes WHERE name='"+tag+" 禁止共享原专属'"),'0');
  await api('teacher','/classes/'+id.class+'/delete','POST');
  assert.equal(sql("SELECT deleted::int||','||class_recycled::int FROM collections WHERE id='"+dedicated.id+"'"),'1,1');
  assert.equal(sql("SELECT deleted::int||','||class_recycled::int FROM collections WHERE id='"+other.id+"'"),'1,0');
  assert.equal(sql("SELECT deleted::int FROM collections WHERE id='"+id.shared+"'"),'0');
  assert.equal(sql("SELECT count(*) FROM content_recycle_entries WHERE collection_id IN ('"+dedicated.id+"','"+other.id+"')"),'0');
  await api('teacher','/recycle-bin/class/'+id.class+'/restore','POST');
  assert.equal(sql("SELECT deleted::int||','||class_recycled::int FROM collections WHERE id='"+dedicated.id+"'"),'0,0');
  assert.equal(sql("SELECT deleted::int||','||class_recycled::int FROM collections WHERE id='"+other.id+"'"),'1,0');
  assert.equal(sql("SELECT body_markdown FROM items WHERE id='"+id.item+"'"),'保留原文');
  await api('teacher','/classes/'+id.class+'/delete','POST');
  // Expiry is exercised in a rollback-only transaction in the disposable CI DB.
  const retention=sql("BEGIN; UPDATE classes SET deleted_at=now()-interval '91 days' WHERE id='"+id.class+"'; SELECT maintain_class_retention(90); SELECT maintain_asset_retention(1,90); SELECT (SELECT count(*) FROM classes WHERE id='"+id.class+"' AND purged_at IS NOT NULL)||','||(SELECT count(*) FROM collections WHERE id='"+dedicated.id+"' AND purged_at IS NOT NULL)||','||(SELECT count(*) FROM items WHERE id='"+id.item+"' AND purged_at IS NOT NULL)||','||(SELECT count(*) FROM collections WHERE id='"+other.id+"' AND purged_at IS NOT NULL)||','||(SELECT count(*) FROM items WHERE id='"+id.independentItem+"' AND purged_at IS NOT NULL)||','||(SELECT count(*) FROM collections WHERE id='"+id.shared+"' AND NOT deleted AND purged_at IS NULL)||','||(SELECT count(*) FROM class_collections WHERE class_id='"+id.second+"' AND collection_id='"+id.shared+"')||','||(SELECT count(*) FROM class_collections WHERE class_id='"+sharedCopy.ids[0]+"' AND collection_id='"+id.shared+"'); ROLLBACK;");
  assert.ok(retention.split(/\r?\n/).includes('1,1,1,1,1,1,1,1'),retention);
  await api('teacher','/recycle-bin/class/'+id.class+'/restore','POST');
  await context.close();assert.deepEqual(errors,[]);
  console.log('COURSE_EXCLUSIVE_COLLECTION_PASS shared retained, private independent copy, class recycle/restore/expiry, 320/390/1440');
 }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
