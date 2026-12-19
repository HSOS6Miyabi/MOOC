'use strict';

// Runs against a local Vite instance and synthetic state; no credentials or writes leave the browser.
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const categories=['announcement','membership','assessment','grade','discussion','learning'];
const all=Object.fromEntries(categories.map(key=>[key,true]));
const blank={email:'',student_no:'',department:'',phone:'',bio:'',identity_source:'local',avatar_asset_id:null,enabled:true,sessions:0};
const marker='合成 409：测试资料暂未保存。';
const roleMarker='合成 409：角色修改尚未保存。';
const emailMarker='合成 409：邮件设置未保存。';

function visibleGE(page,locator,margin=1){
 return locator.evaluate((element,margin)=>{
  const bounds=element.getBoundingClientRect();
  return bounds.width>0&&bounds.height>0&&bounds.left>=-margin&&bounds.top>=-margin&&bounds.right<=innerWidth+margin&&bounds.bottom<=innerHeight+margin;
 },margin);
}
async function savedVisible(page,inline){
 if(await visibleGE(page,inline))return true;
 const notice=page.locator('.settings-notice-viewport').filter({hasText:await inline.innerText()});
 try{
  await notice.waitFor({timeout:900});
  assert.equal(await notice.getAttribute('aria-hidden'),'true','Visual duplicate is excluded from the accessibility tree');
  return visibleGE(page,notice);
 }catch{return false;}
}
const overflow=page=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const value=(scope,label)=>scope.getByLabel(label,{exact:true});
const press=(locator,key='Enter')=>locator.press(key);
async function feedback(scope,text,page){
 const alerts=scope.getByRole('alert').filter({hasText:text});
 const float=scope.getByRole('region',{name:'操作错误'}).filter({hasText:text});
 await alerts.waitFor();
 for(const loc of [alerts,float]){
  if(await loc.count()&&await visibleGE(page,loc.first()))return true;
 }
 try{await float.first().waitFor({timeout:900});return visibleGE(page,float.first());}
 catch{return false;}
}
async function install(page,origin){
 const users=[
  {...blank,id:'qa-admin',username:'qa-admin',display_name:'合成管理员',platform_role:'admin'},
  {...blank,id:'qa-teacher',username:'local:professor.account-name.synthetic-qa-with-long-local-id',display_name:'合成教师',platform_role:'teacher'},
 ];
 let own={...blank,id:'qa-student',username:'qa-student',display_name:'合成学生',platform_role:'student'};
 let preferences={system:{...all},personal:{...all},effective:{...all},smtp_enabled:false};
 let roleWrites=0,personalWrites=0,adminWrites=0,emailWrites=0;
 const unexpected=[];
 const json=(route,payload,status=200)=>route.fulfill({status,json:payload});
 const fail=(route,string)=>json(route,{error:string,message:string},409);
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==origin){await route.abort();return;}
  if(!url.pathname.startsWith('/api/v1/')){await route.continue();return;}
  const p=url.pathname.replace('/api/v1',''),method=req.method(),write=method!=='GET',data=write?req.postDataJSON():null;
  if(p==='/auth/branding')return json(route,{});
  if(p==='/auth/options')return json(route,{cas:false,ldap:false,local:true,providers:[]});
  if(p==='/me')return json(route,{user:{...own,permission_codes:[]},maintenance_mode:'off'});
  if(p==='/me/profile'){
   if(!write)return json(route,own);
   if(personalWrites++===0)return fail(route,marker);
   own={...own,...data};
   return json(route,own);
  }
  if(p==='/me/email-preferences'){
   if(!write)return json(route,preferences);
   if(emailWrites++===0)return fail(route,emailMarker);
   preferences={...preferences,personal:{...preferences.personal,...data},effective:{...preferences.effective,...data}};
   return json(route,preferences);
  }
  if(p==='/me/mfa')return json(route,{factors:[],required:false,enforced:false,verified:true,recovery_codes_remaining:0});
  if(p==='/me/local-credentials')return json(route,{items:['qa-student']});
  if(p==='/admin/directory')return json(route,{items:users,total:users.length});
  if(p==='/admin/local-accounts'&&method==='POST'){
   const item={...blank,id:'qa-new',username:data.username,display_name:data.display_name,platform_role:data.role};
   users.push(item);
   return json(route,{ok:true});
  }
  if(p==='/admin/users/qa-teacher/profile'){
   if(!write)return json(route,users[1]);
   if(adminWrites++===0)return fail(route,marker);
   users[1]={...users[1],...data};
   return json(route,users[1]);
  }
  if(p==='/admin/users'&&method==='POST'){
   assert.deepEqual(data,{user_id:'qa-teacher',role:'admin',confirm_username:users[1].username,expected_role:'teacher'});
   if(roleWrites++===0)return fail(route,roleMarker);
   users[1]={...users[1],platform_role:data.role};
   return json(route,{ok:true});
  }
  if(p==='/classes')return json(route,{items:[]});
  if(p==='/features')return json(route,{modules:[]});
  if(!write)return json(route,{});
  unexpected.push(method+' '+p);
  return json(route,{error:'Unexpected mock API write'},404);
 });
 return {roleWrites:()=>roleWrites,unexpected};
}
async function admin(page,origin,width,notes,fixture){
 await page.goto(origin+'/tests/admin_settings_accessibility_mock.html');
 const add=button(page,'新增本地账号');
 await add.waitFor();
 assert.ok(await overflow(page)<=1,'Directory must not widen the whole viewport');
 await add.focus();await page.keyboard.press('Enter');
 const create=page.getByRole('dialog',{name:'新增本地账号'});
 await create.waitFor();
 await assertModalKeyboard(page,create);
 const controls=await create.evaluate(d=>Array.from(d.querySelectorAll('input,select,button')).map(el=>el.getBoundingClientRect()).every(r=>r.left>=-1&&r.right<=innerWidth+1));
 assert.ok(controls,'Create controls fit horizontally');
 await value(create,'登录账号').fill('new.synthetic');
 await value(create,'姓名').fill('合成本地账号');
 await value(create,'新密码').fill('synthetic-password-123');
 await value(create,'确认新密码').fill('synthetic-password-123');
 await press(button(create,'创建账号'));
 const creation=page.getByRole('status').filter({hasText:'本地账号已创建。'});
 await creation.waitFor();
 notes.creationFeedback=await savedVisible(page,creation);

 const teacherRow=page.getByRole('row').filter({hasText:'合成教师'});
 const profileOpen=button(teacherRow,'编辑资料');
 await press(profileOpen);
 const dialog=page.getByRole('dialog',{name:'编辑用户资料'});
 const bio=value(dialog,'个人简介');
 await bio.fill('管理员合成测试草稿');
 const save=button(dialog,'保存个人资料');
 await press(save);
 notes.adminProfileError=await feedback(dialog,marker,page);
 assert.equal(await bio.inputValue(),'管理员合成测试草稿');
 await press(save);
 const saved=dialog.getByRole('status').filter({hasText:'个人资料已保存。'});
 await saved.waitFor();
 notes.adminProfileSaved=await visibleGE(page,saved);
 await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});

 const teacher=page.getByRole('row').filter({hasText:'合成教师'});
 const choose=page.getByLabel('合成教师的角色',{exact:true});
 await choose.selectOption('admin');
 const role=page.getByRole('dialog',{name:'确认角色变更'});
 const account=role.getByLabel(/输入目标账号以确认/);
 await account.fill('professor.account-name.synthetic-qa-with-long-local-id');
 const apply=button(role,'确认角色变更');
 await press(apply);
 notes.roleFailureVisible=await feedback(page,roleMarker,page);
 notes.roleStayedOpen=await role.isVisible();
 notes.roleFocusReturned=notes.roleStayedOpen&&await account.evaluate(element=>document.activeElement===element);
 assert.equal(fixture.roleWrites(),1,'Only one attempt sent before retry');
 notes.roleInputRetained=notes.roleStayedOpen&&await account.inputValue()==='professor.account-name.synthetic-qa-with-long-local-id';
 if(!notes.roleStayedOpen){await choose.selectOption('admin');await account.fill('professor.account-name.synthetic-qa-with-long-local-id');}
 await press(apply);
 await page.waitForFunction(()=>document.querySelector('select[aria-label="合成教师的角色"]')?.value==='admin');
 const roleSaved=page.getByRole('status').filter({hasText:'合成教师 的角色已更新。'});
 await roleSaved.waitFor();
 notes.roleBodyOverflow=await overflow(page);
 notes.roleSavedVisible=await savedVisible(page,roleSaved);
 assert.ok(await teacher.count()===1);
 assert.equal(fixture.roleWrites(),2,'Exactly one deliberate retry sent');
 notes.directory=true;
}
async function assertModalKeyboard(page,dialog){
 const handle=await dialog.elementHandle();
 assert.ok(await page.evaluate(node=>node.contains(document.activeElement),handle),'Dialog receives initial keyboard focus');
 for(let index=0;index<12;index++){
  await page.keyboard.press('Tab');
  assert.ok(await page.evaluate(node=>document.activeElement===document.body||node.contains(document.activeElement),handle),'Tab does not reach background controls');
 }
}
async function profile(page,origin,width,notes){
 await page.goto(origin+'/');
 const shortcut=page.locator('.profile-shortcut:visible[aria-label="打开个人中心"]');
 await shortcut.waitFor();
 await press(shortcut);
 const bio=value(page,'个人简介');
 await bio.fill('保留的合成个人草稿');
 assert.ok(await overflow(page)<=1,'Own-profile settings must fit viewport');
 const save=button(page,'保存个人资料');
 await press(save);
 const password=button(page,'修改密码');
 notes.profileError=await feedback(page,marker,page);
 assert.equal(await bio.inputValue(),'保留的合成个人草稿');
 assert.equal(await password.isDisabled(),true);
 await press(save);
 const saved=page.getByRole('status').filter({hasText:'个人资料已保存。'});
 await saved.waitFor();
 notes.profileSaved=await visibleGE(page,saved);
 assert.equal(await password.isDisabled(),false);
 assert.equal(await save.isDisabled(),true);
 const learning=page.getByRole('checkbox',{name:'学情辅导'});
 await press(learning,'Space');
 notes.emailError=await feedback(page,emailMarker,page);
 assert.equal(await learning.isChecked(),true);
 await press(learning,'Space');
 const emailSaved=page.getByRole('status').filter({hasText:'邮件通知设置已保存。'});
 await emailSaved.waitFor();
 assert.equal(await learning.isChecked(),false);
 notes.emailSaved=await savedVisible(page,emailSaved);
 notes.profile=true;
}
async function main(){
 const {createServer}=await import('vite');
 const server=await createServer({root:path.resolve(__dirname,'..'),server:{host:'127.0.0.1',port:0,strictPort:true}});
 let browser;
 const results=[];
 try{
  await server.listen();
  const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  for(const width of [1440,390,320]){
   const notes={width};
   for(const [name,flow] of [['directory',admin],['profile',profile]]){
    const page=await browser.newPage({viewport:{width,height:width===1440?900:720}});
    page.setDefaultTimeout(7000);
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    try{const fixture=await install(page,origin);await flow(page,origin,width,notes,fixture);assert.deepEqual(fixture.unexpected,[]);assert.deepEqual(errors,[]);}
    catch(error){notes[name+'Error']=String(error);}
    finally{await page.close();}
   }
   results.push(notes);console.log(JSON.stringify(notes));
  }
  assert(results.every(item=>item.directory&&item.profile),'All six actual browser flows complete');
  if(process.argv.includes('--assert-role-inline')){
   assert(results.every(item=>item.roleFailureVisible&&item.roleStayedOpen&&item.roleInputRetained&&item.roleFocusReturned),'Role conflict remains visible, retains the input and restores retry focus');
   assert(results.every(item=>item.creationFeedback&&item.roleSavedVisible&&item.emailSaved),'Scoped save confirmation is visible without scrolling in every tested viewport');
  }
 }finally{
  await browser?.close();
  await server.close();
 }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
