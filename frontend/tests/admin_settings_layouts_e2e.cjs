'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const root=path.resolve(__dirname,'..');
const button=(loc,name)=>loc.getByRole('button',{name,exact:true});
const label=(loc,name)=>loc.getByLabel(name,{exact:true});
const activate=async loc=>{await loc.focus();await loc.press('Enter');};
const frameSize=loc=>loc.evaluate(el=>({w:el.clientWidth,sw:el.scrollWidth}));
async function noOverflow(page,loc){
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)<=1,'document grew beyond viewport');
 const {w,sw}=await frameSize(loc);
 assert.ok(sw-w<=1,'form protruded outside its own container');
}
async function nextTab(page,next){
 await page.keyboard.press('Tab');
 assert.ok(await next.evaluate(el=>el===document.activeElement),'Tab order changed: '+await next.evaluate(el=>el.outerHTML.slice(0,200)));
}
async function layout(left,right,{wide,minLeft,minRight}){
 const [l,r]=await Promise.all([left.boundingBox(),right.boundingBox()]);
 assert.ok(l&&r,'both groups must be visible');
 if(wide){
  assert.ok(l.x+l.width<=r.x+1 && Math.abs(l.y-r.y)<=5,'wide layout needs aligned distinct columns');
  assert.ok(l.width>=minLeft&&r.width>=minRight,'wide tracks are too narrow');
 }else{
  assert.ok(Math.abs(l.x-r.x)<=1 && l.y+l.height<=r.y+1,'narrow layout must preserve top-to-bottom flow');
 }
}
function perm(code,scope_kind,label){return {code,scope_kind,label};}
async function mock(page,origin){
 const permissions=[
  perm('class.assignments.review','class','审核实验与作业'),
  perm('class.member.organizations.read','class','查看班级成员组织信息'),
  perm('directory.org.members.read','user','查看授权范围内的用户'),
  perm('directory.org.members.manage','user','维护授权范围内的成员资料'),
  perm('system.audit.read','global','查看全校操作审计'),
  perm('system.announcements.write','global','发布全校公告'),
 ];
 const roles=[{id:'role-current',name:'合成教师助理',description:'授权范围内的教学工作',permissions:['class.assignments.review']}];
 let smtp={enabled:true,url:'smtps://smtp.example.invalid:465',username:'fixture',from:'noreply@example.invalid',password_configured:true};
 const writes=[],unexpected=[],errors=[];
 page.on('pageerror',err=>errors.push(String(err)));
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==origin){await route.abort();return;}
  if(!url.pathname.startsWith('/api/v1/')){await route.continue();return;}
  const p=url.pathname.slice('/api/v1'.length),m=req.method();
  const ok=json=>route.fulfill({status:200,json});
  if(m==='GET'){
   if(p==='/features')return ok({modules:[]});
   if(p==='/admin/roles')return ok({roles,permissions,assignments:[]});
   if(p==='/admin/classrooms')return ok({items:[],total:0});
   if(p==='/academic-catalog')return ok({organizations:[]});
   if(p==='/admin/announcement-audiences')return ok({departments:[],classes:[]});
   if(p==='/admin/announcements')return ok({items:[],total:0});
   if(p==='/admin/smtp')return ok(smtp);
  }
  const data=req.postDataJSON();
  if(p==='/admin/roles'&&m==='POST'){
   writes.push({p,m,data});
   roles.push({...data,id:'fixture-new-role'});
   return ok({ok:true});
  }
  if(p==='/admin/smtp'&&m==='PATCH'){
   writes.push({p,m,data});
   const {password,clear_password,...fields}=data;
   smtp={...fields,password_configured:!clear_password&&(!!password||smtp.password_configured)};
   return ok(smtp);
  }
  if(p==='/admin/smtp/test'&&m==='POST'){
   writes.push({p,m,data});
   assert.equal(smtp.enabled,true,'server fixture must only see tests of enabled saved settings');
   return ok({ok:true});
  }
  unexpected.push(m+' '+p);
  return route.fulfill({status:404,json:{error:'Unexpected fixture request'}});
 });
 return {writes,errors,unexpected};
}

async function checkRoles(page,width,fixture,shot){
 const open=button(page,'新建角色');
 await open.waitFor();
 await activate(open);
 const dialog=page.getByRole('dialog',{name:'新建角色',exact:true});
 await dialog.waitFor();
 const name=label(dialog,'角色名称'),description=label(dialog,'角色说明'),search=label(dialog,'搜索权限');
 await layout(dialog.getByRole('region',{name:'基本信息'}),dialog.getByRole('region',{name:'权限'}),
  {wide:width>=1440,minLeft:220,minRight:500});
 await noOverflow(page,dialog);
 await name.focus();await name.fill('浏览器验证角色');
 await nextTab(page,description);await description.fill('合成角色，不涉及真实用户');
 await nextTab(page,search);
 const checks=dialog.getByRole('checkbox');
 assert.equal(await checks.count(),6,'all three permission groups retained');
 for(let i=0;i<6;i++){
  await nextTab(page,checks.nth(i));
  if(i===0)await page.keyboard.press('Space');
 }
 await nextTab(page,button(dialog,'取消'));
 await nextTab(page,button(dialog,'保存角色'));
 assert.equal(await page.evaluate(()=>document.activeElement.closest('dialog')?.matches(':modal')),true,'keyboard stayed in native modal');
 if(width<600)await dialog.evaluate(el=>{el.scrollTop=0;});
 await shot('role');
 await page.keyboard.press('Enter');
 await dialog.waitFor({state:'hidden'});
 await page.getByRole('status').filter({hasText:'角色已保存。'}).waitFor();
 const roleWrites=fixture.writes.filter(x=>x.p==='/admin/roles');
 assert.equal(roleWrites.length,1);
 assert.deepEqual(roleWrites[0].data.permissions,['class.assignments.review']);
 const edit=button(page.getByRole('row').filter({hasText:'合成教师助理'}),'编辑');
 await activate(edit);
 const editing=page.getByRole('dialog',{name:'编辑角色',exact:true});
 await editing.waitFor();
 assert.equal(await label(editing,'角色名称').inputValue(),'合成教师助理');
 assert.equal(await editing.getByRole('checkbox').first().isChecked(),true);
 const filter=label(editing,'搜索权限');
 await filter.fill('system.audit');
 assert.equal(await editing.getByRole('checkbox').count(),1,'permission search still filters across the original groups');
 await filter.fill('');
 await page.keyboard.press('Escape');
 await editing.waitFor({state:'hidden'});
 assert.ok(await edit.evaluate(el=>el===document.activeElement),'Esc restores focus to the native dialog opener');
}

async function checkSmtp(page,width,fixture,shot){
 const nav=page.getByRole('navigation',{name:'系统管理导航'});
 if(await nav.getByRole('combobox',{name:'系统管理页面'}).isVisible())await nav.getByRole('combobox',{name:'系统管理页面'}).selectOption('announcements');
 else await nav.getByRole('tab',{name:'公告与邮件'}).click();
 await page.getByRole('tab',{name:'SMTP 邮件服务',exact:true}).click();
 const setup=page.getByRole('form',{name:'邮件配置'}),test=page.getByRole('form',{name:'发送测试邮件'});
 await setup.waitFor();await test.waitFor();
 await layout(setup,test,{wide:width>=1440,minLeft:500,minRight:260});
 await noOverflow(page,page.locator('.smtp-settings-layout'));
 assert.equal(await page.locator('.smtp-settings-grid>form').count(),2);
 assert.equal(await page.locator('.smtp-settings-grid form form').count(),0);
 assert.match(await test.getAttribute('aria-describedby'),/smtp-test-note/);
 const enabled=setup.getByRole('checkbox',{name:'启用邮件通知'}),url=label(setup,'SMTP 服务地址');
 const from=label(setup,'发件人地址'),login=label(setup,'SMTP 用户名'),password=label(setup,'SMTP 密码');
 const clear=setup.getByRole('checkbox',{name:'清除已保存的密码'}),undo=button(setup,'取消修改'),save=button(setup,'保存 SMTP 配置');
 const to=label(test,'测试收件人'),send=button(test,'发送测试邮件');
 await enabled.focus();await nextTab(page,url);await url.fill('smtps://smtp-2.example.invalid:465');
 for(const input of [from,login,password,clear,undo,save,to])await nextTab(page,input);
 await to.fill('test@example.invalid');
 assert.equal(await send.isDisabled(),true,'cannot test with an unsaved form');
 await to.press('Enter');
 assert.equal(fixture.writes.filter(x=>x.p.includes('/smtp')).length,0,'dirty Enter must not send or save');
 await activate(save);
 await page.getByRole('status').filter({hasText:'SMTP 配置已保存。'}).waitFor();
 assert.equal(await send.isEnabled(),true);
 await to.fill('not-an-email');
 await to.press('Enter');
 assert.equal(fixture.writes.filter(x=>x.p.endsWith('/test')).length,0,'native email validation prevents the malformed send');
 await to.fill('test@example.invalid');
 await to.focus();await nextTab(page,send);
 await shot('smtp');
 await page.keyboard.press('Enter');
 await page.getByRole('status').filter({hasText:'测试邮件已发送。'}).waitFor();
 const requests=fixture.writes.filter(x=>x.p.includes('/smtp'));
 assert.equal(requests.length,2);
 assert.equal(requests[0].m,'PATCH');
 assert.equal(requests[0].data.url,'smtps://smtp-2.example.invalid:465');
 assert.deepEqual(requests[1],{p:'/admin/smtp/test',m:'POST',data:{to:'test@example.invalid'}});
 await enabled.uncheck();await activate(save);
 await page.getByRole('status').filter({hasText:'SMTP 配置已保存。'}).waitFor();
 assert.equal(await send.isDisabled(),true,'saved disabled SMTP cannot send');
 assert.deepEqual(fixture.unexpected,[]);
 assert.deepEqual(fixture.errors,[]);
}

async function main(){
 const {createServer}=await import(pathToFileURL(path.join(path.dirname(require.resolve('vite/package.json')),'dist/node/index.js')).href);
 const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'sc-admin-layout-browser-'));
 const out=process.env.SC_ADMIN_LAYOUT_SCREENSHOTS??scratch;
 await fs.mkdir(out,{recursive:true});
 process.env.SMARTCOURSE_API_TARGET='http://127.0.0.1:1';
 process.env.SMARTCOURSE_EDITOR_TARGET='ws://127.0.0.1:1';
 const assets=await fs.realpath(path.join(root,'node_modules'));
 const server=await createServer({root,configLoader:'runner',configFile:path.join(root,'vite.config.ts'),cacheDir:path.join(scratch,'vite'),
  server:{host:'127.0.0.1',port:0,strictPort:true,fs:{allow:[root,assets]}}});
 let browser;
 try{
  await server.listen();
  const addr=server.httpServer.address();
  assert.equal(addr.address,'127.0.0.1');
  const origin='http://127.0.0.1:'+addr.port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SC_CHROME_EXECUTABLE||undefined});
  for(const [width,height] of [[1440,1000],[1920,1080],[390,844]]){
   const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:1});
   page.setDefaultTimeout(10000);
   const fixture=await mock(page,origin);
   await page.goto(origin+'/tests/admin_settings_layouts_mock.html');
   const shot=name=>page.screenshot({path:path.join(out,width+'-'+name+'.png'),fullPage:name==='smtp',animations:'disabled'});
   await checkRoles(page,width,fixture,shot);
   await checkSmtp(page,width,fixture,shot);
   console.log('PASS',width,'role/edit keyboard & modal, SMTP saved-state & keyboard, no horizontal overflow');
   await page.close();
  }
  console.log('Synthetic screenshots:',out);
 }finally{await browser?.close();await server.close();}
}

main().catch(error=>{console.error(error);process.exitCode=1;});
