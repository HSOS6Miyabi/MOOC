'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

async function main(){
 const {createServer}=await import('vite');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-admin-ui-'));
 const server=await createServer({root:path.resolve(__dirname,'..'),cacheDir,server:{host:'127.0.0.1',port:5197,strictPort:true}});
 let browser;
 const users=[
  {id:'current-admin',username:'current-admin',display_name:'当前管理员',platform_role:'admin',enabled:true,sessions:1},
  {id:'teacher-id',username:'local:teacher.account',display_name:'测试教师',platform_role:'teacher',enabled:true,sessions:2},
  {id:'disabled-id',username:'disabled.account',display_name:'停用测试用户',platform_role:'student',enabled:false,sessions:0}
 ];
 const writes=[],errors=[];
 try{
  await server.listen();
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(20000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/v1/**',async route=>{
   const request=route.request(),url=new URL(request.url()),method=request.method();
   if(method==='GET'&&url.pathname==='/api/v1/admin/directory'){
    await route.fulfill({json:{items:users,total:users.length}});return;
   }
   if(method==='GET'&&url.pathname==='/api/v1/admin/users/teacher-id/profile'){
    await route.fulfill({json:{...users[1],email:'',student_no:'',department:'',phone:'',bio:'',identity_source:'local'}});return;
   }
   if(method==='POST'&&url.pathname==='/api/v1/admin/local-accounts'){
    const body=request.postDataJSON();writes.push({path:url.pathname,body});
    users.push({id:'new-id',username:body.username.toLowerCase(),display_name:body.display_name,platform_role:body.role,enabled:true,sessions:0});
    await route.fulfill({json:{ok:true}});return;
   }
   if(method==='POST'&&url.pathname==='/api/v1/admin/users'){
    const body=request.postDataJSON();writes.push({path:url.pathname,body});
    const user=users.find(u=>u.id===body.user_id);assert(user);user.platform_role=body.role;
    await route.fulfill({json:{ok:true}});return;
   }
   errors.push('Unexpected API request '+method+' '+url.pathname);
   await route.fulfill({status:404,json:{error:'Unexpected request'}});
  });
  await page.goto('http://127.0.0.1:5197/tests/system_admin_authorization_mock.html');
  const button=name=>page.getByRole('button',{name,exact:true});
  const dialog=page.getByRole('dialog',{name:'新增本地账号',exact:true});
  await button('新增本地账号').click();await dialog.waitFor();
  await dialog.getByLabel('登录账号',{exact:true}).fill('new.admin');
  await dialog.getByLabel('姓名',{exact:true}).fill('新管理员');
  await dialog.getByRole('combobox').selectOption('admin');
  await dialog.getByLabel('新密码',{exact:true}).fill('sample-password-123');
  await dialog.getByLabel('确认新密码',{exact:true}).fill('sample-password-123');
  const create=dialog.getByRole('button',{name:'创建账号',exact:true});
  const confirmation=dialog.getByLabel('再次输入登录账号以确认授权',{exact:true});
  assert(await create.isDisabled(),'Administrator creation requires the login account');
  await confirmation.fill('wrong.account');assert(await create.isDisabled());
  await confirmation.fill('new.admin');assert(await create.isEnabled());
  await dialog.getByRole('combobox').selectOption('teacher');
  assert.equal(await confirmation.count(),0);assert(await create.isEnabled());
  await dialog.getByRole('combobox').selectOption('admin');
  assert(await create.isDisabled(),'Switching roles clears the previous confirmation');
  await confirmation.fill('new.admin');await create.click();
  await page.getByText('已创建系统管理员，登录账号为 new.admin。',{exact:true}).waitFor();
  assert.deepEqual(writes[0],{path:'/api/v1/admin/local-accounts',body:{username:'new.admin',display_name:'新管理员',role:'admin',password:'sample-password-123',confirm_username:'new.admin'}});

  assert.equal(await button('设为系统管理员').count(),0);
  const currentRole=page.getByLabel('当前管理员的角色',{exact:true});
  const teacherRole=page.getByLabel('测试教师的角色',{exact:true});
  const teacherRow=page.getByRole('row').filter({hasText:'测试教师'});
  assert.equal(await teacherRow.locator('.identity-account-name').textContent(),'teacher.account');
  await teacherRow.getByRole('button',{name:'编辑资料',exact:true}).click();
  const profile=page.getByRole('dialog',{name:'编辑用户资料',exact:true});
  await profile.getByLabel('登录账号',{exact:true}).waitFor();
  assert.equal(await profile.getByLabel('登录账号',{exact:true}).inputValue(),'teacher.account');
  assert.equal(await profile.locator('.identity-account-name').textContent(),'teacher.account');
  await profile.getByRole('button',{name:'关闭',exact:true}).click();
  assert(await currentRole.isDisabled(),'The current administrator cannot change their own role');
  assert.equal(await teacherRole.inputValue(),'teacher');
  await teacherRole.selectOption('admin');
  const roleDialog=page.getByRole('dialog',{name:'确认角色变更',exact:true});
  await roleDialog.waitFor();
  const save=roleDialog.getByRole('button',{name:'确认角色变更',exact:true});
  const input=roleDialog.getByLabel(/输入目标账号以确认/);
  assert.equal(await roleDialog.locator('#role-target strong').textContent(),'teacher.account');
  assert.equal(await roleDialog.locator('.identity-account-name').textContent(),'teacher.account');
  assert(await save.isDisabled());await input.fill('other.account');assert(await save.isDisabled());
  await roleDialog.getByRole('button',{name:'取消',exact:true}).click();assert.equal(writes.length,1);
  assert.equal(await teacherRole.inputValue(),'teacher');
  await teacherRole.selectOption('admin');
  assert.equal(await input.inputValue(),'');await input.fill('teacher.account');assert(await save.isEnabled());
  await save.click();
  await page.getByText('测试教师 的角色已更新。',{exact:true}).waitFor();
  assert.deepEqual(writes[1],{path:'/api/v1/admin/users',body:{user_id:'teacher-id',role:'admin',confirm_username:'local:teacher.account',expected_role:'teacher'}});
  await page.waitForFunction(()=>document.querySelector('select[aria-label="测试教师的角色"]')?.value==='admin');
  assert.equal(await teacherRole.inputValue(),'admin');
  assert.equal(await button('设为系统管理员').count(),0);
  await teacherRole.selectOption('teacher');
  await roleDialog.waitFor();
  assert(await save.isDisabled());await input.fill('teacher.account');await save.click();
  await page.waitForFunction(()=>document.querySelector('select[aria-label="测试教师的角色"]')?.value==='teacher');
  assert.deepEqual(writes[2],{path:'/api/v1/admin/users',body:{user_id:'teacher-id',role:'teacher',confirm_username:'local:teacher.account',expected_role:'admin'}});
  assert.deepEqual(errors,[]);
  console.log('PASS system administrator creation and promotion confirmation, cancellation, request payload and refresh');
 }finally{
  if(browser)await browser.close();
  await server.close();
 }
}
main().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
