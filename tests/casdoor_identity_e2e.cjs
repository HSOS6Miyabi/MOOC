'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawn,execFileSync}=require('node:child_process');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const root=path.resolve(__dirname,'..');
const out=path.join(root,'.local/casdoor-identity');
fs.mkdirSync(out,{recursive:true});
const app='http://127.0.0.1:18425',door='http://127.0.0.1:18426';
const adminToken='casdoor-integration-admin-token-2026';
const password='CasdoorStudent2026!';
const container='smartcourse-casdoor-'+(process.env.GITHUB_RUN_ID||process.pid);
const checks=[];
const check=(name,value)=>{assert.ok(value,name);checks.push(name);console.log('PASS',name);};
const sources=[
 {id:'alpha',label:'甲校统一身份认证',url:door+'/cas/mooc-alpha/mooc-alpha',validation_path:'p3/serviceValidate',attributes:{departmentNumber:'affiliation'}},
 {id:'beta',label:'乙校统一身份认证',url:door+'/cas/mooc-beta/mooc-beta',validation_path:'serviceValidate'},
 {id:'legacy-v1',label:'CAS 1.0',url:door+'/cas/mooc-alpha/mooc-alpha',validation_path:'validate'}
];
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function ready(url,seconds=180){
 const until=Date.now()+seconds*1000;
 while(Date.now()<until){try{if((await fetch(url,{signal:AbortSignal.timeout(2000)})).ok)return;}catch{}await sleep(1000);}
 throw Error('Service did not become ready: '+url);
}
async function stopServer(child,label,timeoutMs=25000){
 if(!child)return {exitCode:null,signal:null};
 if(child.exitCode!==null){
  if(child.exitCode!==0)throw Error(label+' exited with code '+child.exitCode+' before SIGTERM validation');
  return {exitCode:child.exitCode,signal:child.signalCode};
 }
 return new Promise((resolve,reject)=>{
  let settled=false;
  const timer=setTimeout(()=>{
   if(settled)return;
   settled=true;child.removeListener('exit',onExit);
   try{child.kill('SIGKILL');}catch{}
   reject(Error(label+' did not exit within '+timeoutMs+' ms after SIGTERM'));
  },timeoutMs);
  const onExit=(code,signal)=>{
   if(settled)return;
   settled=true;clearTimeout(timer);
   if(code===0)resolve({exitCode:code,signal});
   else reject(Error(label+' exited with code '+code+' and signal '+signal+' after SIGTERM'));
  };
  child.once('exit',onExit);
  child.kill('SIGTERM');
 });
}
async function api(context,route,method='GET',body,expected=200){
 const response=await context.request.fetch(app+'/api/v1'+route,{method,headers:{Origin:app},...(body===undefined?{}:{data:body})});
 assert.equal(response.status(),expected,route+' '+(await response.text()).slice(0,500));
 return response.status()===204?null:response.json();
}
async function snap(page,name,target){
 for(const [size,width,height] of [['desktop',1440,900],['mobile',390,844]]){
  await page.setViewportSize({width,height});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  check(name+' '+size+' fits viewport',await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  if(target)await target.scrollIntoViewIfNeeded();
  const file=path.join(out,name+'-'+size+'.jpg');
  const jpeg=await page.screenshot({path:file,type:'jpeg',quality:58,fullPage:!(await page.locator('dialog[open]').count()),animations:'disabled'});
  const parts=jpeg.toString('base64').match(/.{1,6000}/g)||[];
  for(let i=0;i<parts.length;i++)console.log('MOOC_VISUAL '+name+'-'+size+' '+(i+1)+'/'+parts.length+' '+parts[i]);
 }
 await page.setViewportSize({width:1440,height:900});
}
function startCasdoor(){
 const organizations=['alpha','beta'].map(key=>({owner:'admin',name:'mooc-'+key,displayName:'MOOC '+key,passwordType:'bcrypt',passwordOptions:['AtLeast6'],languages:['en'],defaultApplication:'mooc-'+key,accountItems:[{name:'Name',visible:true,viewRule:'Public',modifyRule:'Admin'},{name:'Display name',visible:true,viewRule:'Public',modifyRule:'Self'},{name:'Email',visible:true,viewRule:'Public',modifyRule:'Self'},{name:'Phone',visible:true,viewRule:'Public',modifyRule:'Self'},{name:'Affiliation',visible:true,viewRule:'Public',modifyRule:'Self'}]}));
 const applications=['alpha','beta'].map(key=>({owner:'admin',name:'mooc-'+key,organization:'mooc-'+key,displayName:'MOOC '+key,category:'Default',type:'CAS',enablePassword:true,enableSignUp:false,signinMethods:[{name:'Password',displayName:'Password',rule:'All'}],clientId:'mooc-'+key+'-integration',clientSecret:'mooc-'+key+'-test-client-secret',cert:'cert-built-in',redirectUris:(key==='alpha'?['alpha','legacy-v1']:['beta']).map(source=>app+'/api/v1/auth/cas/callback/'+source),tokenFormat:'JWT',expireInHours:24,grantTypes:['authorization_code']}));
 const users=['alpha','beta'].map(key=>({owner:'mooc-'+key,name:'student',type:'normal-user',password,displayName:key==='alpha'?'Alpha Student':'Beta Student',email:key+'@example.test',phone:'1234567890',affiliation:'Engineering',signupApplication:'mooc-'+key,isAdmin:false}));
 const file=path.join(out,'init_data.json');fs.writeFileSync(file,JSON.stringify({organizations,applications,users}),{mode:0o644});
 execFileSync('docker',['run','-d','--name',container,'-p','127.0.0.1:18426:8000','-e','driverName=sqlite','-e','dataSourceName=file:/tmp/casdoor.db?cache=shared','-e','dbName=casdoor','-e','runmode=prod','-e','origin='+door,'-e','initAdminPassword=CasdoorTestAdministrator2026!','-e','initDataFile=/init_data.json','--mount','type=bind,src='+file+',dst=/init_data.json,readonly','casbin/casdoor:v4.34.0'],{stdio:'inherit'});
}
async function main(){
 let browser,server;
 try{
  startCasdoor();await ready(door+'/api/health',240);
  execFileSync('python3',['-c',"import sys; sys.path.insert(0,'tests'); import real_identity_integration as r; r.OUT.mkdir(parents=True,exist_ok=True); r.start_ldap()"],{cwd:root,env:{...process.env,GITHUB_RUN_ID:process.env.GITHUB_RUN_ID||'local'},stdio:'inherit'});
  const log=fs.openSync(path.join(out,'smartcourse.log'),'w');
  const env={...process.env,DATABASE_URL:process.env.DATABASE_URL||'postgres://smartcourse:smartcourse-local-development@127.0.0.1:5432/smartcourse',PUBLIC_URL:app,BIND_ADDRESS:'127.0.0.1:18425',ADMIN_TOKEN:adminToken,STORAGE_PATH:path.join(out,'storage'),CAS_URL:sources[0].url,CAS_VALIDATION_PATH:'unsupported',CAS_SOURCES_JSON:JSON.stringify(sources.slice(0,2)),LDAP_URL:'',IDENTITY_SYNC_MODE:'refresh'};
  server=spawn(path.join(root,'target/debug/smartcourse'),[],{cwd:root,env,stdio:['ignore',log,log]});
  await ready(app+'/api/v1/auth/options');
  browser=await chromium.launch({headless:true});
  const context=await browser.newContext({viewport:{width:1440,height:900}});
  const page=await context.newPage();page.setDefaultTimeout(30000);
  async function signIn(ctx,p,source,invite){
   await p.goto(app+(invite||'/login'));
   await p.getByRole('link',{name:source.label,exact:true}).waitFor();
   if(source.id==='alpha'&&!invite)await snap(p,'01-cas-sources');
   await p.getByRole('link',{name:source.label,exact:true}).click();
   await p.waitForURL(url=>url.origin===door);
   const passwordInput=p.locator('input[type=password]:visible').first();
   await passwordInput.waitFor();
   const username=p.locator('input#username:visible,input[name=username]:visible,input[autocomplete=username]:visible,input[type=text]:visible').first();
   await username.fill('student');await passwordInput.fill(password);
   const submit=p.locator('button[type=submit]:visible').first();
   await submit.click();
   await p.waitForURL(url=>url.origin===app,{timeout:60000});
   await p.locator('.shell').waitFor({timeout:60000});
   const me=(await api(ctx,'/me')).user;
   check('Real Casdoor '+source.validation_path+' signs in as '+source.id,me.username==='cas:'+source.id+':student');
   return me;
  }
  const admin=await browser.newContext({viewport:{width:1440,height:900}});
  await api(admin,'/auth/admin','POST',{token:adminToken});
  const adminPage=await admin.newPage();await adminPage.goto(app);
  await adminPage.getByRole('button',{name:'系统管理',exact:true}).click();
  await adminPage.getByRole('tab',{name:'运行配置',exact:true}).click();
  await adminPage.locator('#runtime-CAS_URL').waitFor();
  const field=(response,key)=>response.fields.find(item=>item.key===key);
  const savedSources=async()=>JSON.parse(field(await api(admin,'/admin/runtime-settings'),'CAS_SOURCES_JSON').value);
  const save=async()=>{adminPage.once('dialog',dialog=>dialog.accept());await adminPage.getByRole('button',{name:'保存运行配置',exact:true}).click();await adminPage.getByText('运行配置已保存。',{exact:true}).waitFor();};
  const available=await api(context,'/auth/options');
  check('An invalid default provider does not hide independent CAS providers',available.cas&&available.cas_sources.length===2);
  const invalidStart=await context.request.get(app+'/api/v1/auth/cas?source=default',{maxRedirects:0});
  check('Invalid default provider cannot initiate CAS login',invalidStart.status()===400);
  await api(admin,'/admin/runtime-settings','PATCH',{values:{CAS_VALIDATION_PATH:'unsupported'}},400);
  const protocol=adminPage.locator('#runtime-CAS_VALIDATION_PATH');
  check('Existing invalid protocol remains visible in the selector',await protocol.inputValue()==='unsupported');
  await protocol.selectOption('p3/serviceValidate');
  await adminPage.locator('#runtime-CAS_URL').fill('');
  await snap(adminPage,'00-legacy-cas-protocol',protocol);
  await save();
  check('CAS protocol selection persists a supported path',field(await api(admin,'/admin/runtime-settings'),'CAS_VALIDATION_PATH').value==='p3/serviceValidate');
  await adminPage.getByRole('button',{name:'独立 CAS 认证源',exact:true}).click();
  const initial=await api(admin,'/admin/runtime-settings');
  check('Environment CAS sources are available for administration',JSON.parse(field(initial,'CAS_SOURCES_JSON').value).length===2&&field(initial,'CAS_SOURCES_JSON').source==='environment');
  await snap(adminPage,'00a-identity-settings',adminPage.getByRole('region',{name:'CAS 认证源列表'}));
  await adminPage.getByRole('button',{name:'添加 CAS 认证源',exact:true}).click();
  const casDialog=adminPage.getByRole('dialog',{name:'添加 CAS 认证源'});
  await casDialog.getByLabel('认证源名称',{exact:true}).fill(sources[2].label);
  await casDialog.getByLabel('认证源标识',{exact:true}).fill(sources[2].id);
  await casDialog.getByLabel('CAS 服务根地址',{exact:true}).fill(sources[2].url);
  await casDialog.getByLabel('CAS 协议',{exact:true}).selectOption('validate');
  check('CAS editor calculates the exact provider callback',await casDialog.getByLabel('CAS 回调地址',{exact:true}).inputValue()===app+'/api/v1/auth/cas/callback/legacy-v1');
  await snap(adminPage,'00b-cas-source-edit',casDialog.getByLabel('认证源名称',{exact:true}));
  await casDialog.getByText('个人资料属性映射',{exact:true}).click();
  await snap(adminPage,'00b2-cas-mapping',casDialog.getByLabel('电子邮箱属性',{exact:true}));
  await adminPage.setViewportSize({width:390,height:844});
  await casDialog.getByRole('button',{name:'确认修改',exact:true}).click();
  await casDialog.waitFor({state:'hidden'});
  check('Unsaved CAS settings do not affect authentication',(await api(context,'/auth/options')).cas_sources.length===2);
  await save();
  await adminPage.setViewportSize({width:1440,height:900});
  const sourceRow=adminPage.getByRole('row').filter({hasText:'legacy-v1'});
  await sourceRow.waitFor();
  check('A CAS source created through the UI becomes available immediately',(await api(context,'/auth/options')).cas_sources.some(s=>s.id==='legacy-v1'));
  await sourceRow.getByRole('button',{name:'测试',exact:true}).click();
  await adminPage.getByText('CAS 连接检查通过。',{exact:true}).waitFor();
  await api(admin,'/admin/runtime-settings','PATCH',{values:{CAS_SOURCES_JSON:JSON.stringify([sources[0],sources[0]])}},400);
  await sourceRow.getByRole('button',{name:'停用',exact:true}).click();await save();
  check('Disabled CAS source is absent from login options',!(await api(context,'/auth/options')).cas_sources.some(s=>s.id==='legacy-v1'));
  await sourceRow.getByRole('button',{name:'启用',exact:true}).click();await save();
  check('CAS source enabled again without changing its identity',(await savedSources()).find(s=>s.id==='legacy-v1').enabled===true);
  await adminPage.getByRole('button',{name:'LDAP 目录认证',exact:true}).click();
  await adminPage.locator('#runtime-LDAP_URL').fill('ldap://127.0.0.1:18417');
  await adminPage.locator('#runtime-LDAP_BASE_DN').fill('dc=smartcourse,dc=test');
  await adminPage.locator('#runtime-LDAP_BIND_DN').fill('cn=reader,dc=smartcourse,dc=test');
  await adminPage.locator('#runtime-LDAP_BIND_PASSWORD').fill('local-test-directory-reader');
  await adminPage.locator('#runtime-LDAP_ALLOW_INSECURE').check();
  await adminPage.locator('#runtime-LDAP_USER_ATTRIBUTE').fill('mail');
  await adminPage.locator('#runtime-LDAP_CAS_ATTRIBUTE').fill('cn');
  await adminPage.locator('#runtime-LDAP_DEPARTMENT_ATTRIBUTE').fill('ou');
  await snap(adminPage,'00c-ldap-edit',adminPage.locator('#runtime-LDAP_URL'));
  await snap(adminPage,'00d-ldap-attributes',adminPage.locator('#runtime-LDAP_DEPARTMENT_ATTRIBUTE'));
  await adminPage.setViewportSize({width:390,height:844});await save();
  await adminPage.setViewportSize({width:1440,height:900});
  await adminPage.getByRole('button',{name:'测试已保存的 LDAP 配置',exact:true}).click();
  await adminPage.getByText('LDAP 连接检查通过。',{exact:true}).waitFor();
  const configured=await api(admin,'/admin/runtime-settings');
  check('LDAP binding password is never returned by the administration API',field(configured,'LDAP_BIND_PASSWORD').configured&&field(configured,'LDAP_BIND_PASSWORD').value===null&&!JSON.stringify(configured).includes('local-test-directory-reader'));
  check('Stored LDAP password is not populated into the editor',await adminPage.locator('#runtime-LDAP_BIND_PASSWORD').inputValue()==='');
  await adminPage.getByRole('button',{name:'资料同步',exact:true}).click();
  await adminPage.locator('#runtime-IDENTITY_SYNC_MODE').selectOption('preserve');await save();
  check('Synchronization strategy is stored through the administration UI',field(await api(admin,'/admin/runtime-settings'),'IDENTITY_SYNC_MODE').value==='preserve');
  await snap(adminPage,'00e-identity-configured',adminPage.locator('#runtime-IDENTITY_SYNC_MODE'));
  await adminPage.locator('#runtime-IDENTITY_SYNC_MODE').selectOption('refresh');await save();
  const ldapContext=await browser.newContext();
  const ldapUser=(await api(ldapContext,'/auth/ldap','POST',{username:'student@example.test',password:'directory-test-password'})).user;
  check('Real OpenLDAP login succeeds using settings entered through the UI',ldapUser.username==='directory-student'&&ldapUser.department==='Teaching Lab');
  await api(ldapContext,'/admin/runtime-settings','GET',undefined,403);
  await api(ldapContext,'/admin/runtime-settings','PATCH',{values:{IDENTITY_SYNC_MODE:'preserve'}},403);
  const opts=await api(context,'/auth/options');
  check('All three CAS sources and one LDAP login are exposed',opts.cas_sources.length===3&&opts.ldap===true&&!JSON.stringify(opts).includes('local-test-directory-reader'));
  const previousServer=server;server=null;
  const previousStop=await stopServer(previousServer,'API restart for saved identity settings');
  check('API exits with code 0 after SIGTERM before identity settings restart',previousStop.exitCode===0);
  server=spawn(path.join(root,'target/debug/smartcourse'),[],{cwd:root,env:{...env,CAS_SOURCES_JSON:'',LDAP_URL:''},stdio:['ignore',log,log]});
  await ready(app+'/api/v1/auth/options');
  check('Database authentication configuration survives restart without environment providers',(await api(context,'/auth/options')).cas_sources.length===3&&(await api(context,'/auth/options')).ldap===true);
  const ldapAfterRestart=await browser.newContext();
  check('Saved LDAP credentials survive restart',(await api(ldapAfterRestart,'/auth/ldap','POST',{username:'student@example.test',password:'directory-test-password'})).user.id===ldapUser.id);
  const alpha=await signIn(context,page,sources[0]);
  let profile=await api(context,'/me/profile');
  check('Casdoor display name, email, phone and mapped department imported',profile.display_name==='Alpha Student'&&profile.email==='alpha@example.test'&&profile.phone==='1234567890'&&profile.department==='Engineering');
  await page.getByRole('button',{name:'个人资料',exact:true}).click();
  await page.getByRole('heading',{name:'个人资料',exact:true}).waitFor();
  await page.getByLabel('姓名',{exact:true}).fill('自定义姓名');
  await page.getByLabel('电子邮箱',{exact:true}).fill('custom@example.test');
  await page.getByLabel('联系电话',{exact:true}).fill('5551234');
  await page.getByLabel('个人简介',{exact:true}).fill('个人资料集成测试');
  await snap(page,'02-profile-edit');
  let releaseProfileSave,profileSaveStarted;
  const profileSaveGate=new Promise(resolve=>{releaseProfileSave=resolve;});
  const profileSaveRequest=new Promise(resolve=>{profileSaveStarted=resolve;});
  await page.route('**/api/v1/me/profile',async route=>{
   if(route.request().method()!=='PATCH')return route.continue();
   profileSaveStarted();await profileSaveGate;await route.continue();
  });
  try{
   await page.getByRole('button',{name:'保存个人资料',exact:true}).click();
   await profileSaveRequest;
   check('Profile inputs cannot overwrite changes during a pending save',await page.getByLabel('姓名',{exact:true}).isDisabled()&&await page.getByLabel('个人简介',{exact:true}).isDisabled());
  }finally{releaseProfileSave();}
  await page.getByText('个人资料已保存。',{exact:true}).waitFor();
  await page.unroute('**/api/v1/me/profile');
  check('Profile changes persist', (await api(context,'/me/profile')).email==='custom@example.test');
  await api(context,'/me/profile','PATCH',{student_no:'unauthorized'},403);
  await api(context,'/admin/users/'+alpha.id+'/profile','GET',undefined,403);
  await api(context,'/admin/collections','GET',undefined,403);
  await api(context,'/auth/logout','POST',{},204);
  await context.clearCookies();await signIn(context,page,sources[0]);
  profile=await api(context,'/me/profile');
  check('CAS refresh preserves manual profile changes',profile.display_name==='自定义姓名'&&profile.phone==='5551234'&&profile.bio==='个人资料集成测试');
  const betaContext=await browser.newContext();const betaPage=await betaContext.newPage();
  const beta=await signIn(betaContext,betaPage,sources[1]);
  check('Two CAS sources with same principal cannot share privileges or account',beta.id!==alpha.id&&beta.platform_role==='student');
  const v1Context=await browser.newContext();const v1Page=await v1Context.newPage();
  await signIn(v1Context,v1Page,sources[2]);
  await api(admin,'/admin/users','POST',{user_id:alpha.id,role:'teacher'});
  const classroom=await api(context,'/classes','POST',{name:'非管理员创建的教学班',description:'权限测试'},201);
  const collection=await api(context,'/collections','POST',{name:'非管理员创建的课程集',description:'课程管理测试',kind:'course'});
  await adminPage.goto(app);
  await adminPage.getByRole('button',{name:'系统管理',exact:true}).click();
  await adminPage.getByRole('tab',{name:'用户与角色',exact:true}).click();
  const row=adminPage.getByRole('row').filter({hasText:'cas:alpha:student'});
  await row.waitFor();await snap(adminPage,'03-admin-users');
  await row.getByRole('button',{name:'编辑资料',exact:true}).click();
  const dialog=adminPage.getByRole('dialog',{name:'编辑用户资料'});
  await dialog.getByLabel('学号或工号').fill('2026001');
  await dialog.getByLabel('院系或部门').fill('计算机学院');
  await snap(adminPage,'03-admin-user-edit');
  await adminPage.setViewportSize({width:390,height:844});
  let releaseAdminSave,adminSaveStarted;
  const adminSaveGate=new Promise(resolve=>{releaseAdminSave=resolve;});
  const adminSaveRequest=new Promise(resolve=>{adminSaveStarted=resolve;});
  await adminPage.route('**/api/v1/admin/users/*/profile',async route=>{
   if(route.request().method()!=='PATCH')return route.continue();
   adminSaveStarted();await adminSaveGate;await route.continue();
  });
  try{
   await dialog.getByRole('button',{name:'保存个人资料'}).click();
   await adminSaveRequest;
   await adminPage.keyboard.press('Escape');
   check('Administrator profile editor stays open during a pending save',await dialog.isVisible()&&await dialog.getByLabel('学号或工号').isDisabled());
  }finally{releaseAdminSave();}
  await dialog.getByText('个人资料已保存。').waitFor();
  await adminPage.unroute('**/api/v1/admin/users/*/profile');
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  await adminPage.setViewportSize({width:1440,height:900});
  check('Administrator edits institutional profile fields',(await api(context,'/me/profile')).student_no==='2026001');
  await adminPage.getByRole('tab',{name:'教学班管理',exact:true}).click();
  const classRow=adminPage.getByRole('row').filter({hasText:'非管理员创建的教学班'});
  await classRow.waitFor();await snap(adminPage,'04-admin-class-directory');
  await classRow.getByRole('button',{name:'教学班设置',exact:true}).click();
  await adminPage.getByRole('heading',{name:'非管理员创建的教学班',exact:true}).waitFor();
  check('Direct settings entry selects classroom settings',await adminPage.getByRole('tab',{name:'教学班设置',exact:true}).getAttribute('aria-selected')==='true');
  await snap(adminPage,'04-admin-class-settings');
  check('Non-member administrator enters classroom management',await adminPage.getByRole('tab',{name:'成员与入班',exact:true}).isVisible());
  check('Administrator enters without classroom membership',(await api(admin,'/classes/'+classroom.id)).my_role==='');
  await api(admin,'/classes/'+classroom.id+'/settings','PATCH',{name:'非管理员创建的教学班',description:'管理员修改教学班'});
  check('Administrator can change classroom settings',(await api(context,'/classes/'+classroom.id)).description==='管理员修改教学班');
  await api(betaContext,'/classes/'+classroom.id,'GET',undefined,403);
  await adminPage.getByRole('button',{name:'系统管理',exact:true}).click();
  await adminPage.getByRole('tab',{name:'课程与资料管理',exact:true}).click();
  const courseRow=adminPage.getByRole('row').filter({hasText:'非管理员创建的课程集'});
  await courseRow.waitFor();await snap(adminPage,'05-admin-course-directory');
  await courseRow.getByRole('button',{name:'进入管理',exact:true}).click();
  await adminPage.getByRole('heading',{name:'非管理员创建的课程集',exact:true}).waitFor();
  await snap(adminPage,'06-admin-course-management');
  check('Non-owner administrator can read and manage course',(await api(admin,'/collections/'+collection.id+'/items')).items.length===0);
  await api(admin,'/collections/'+collection.id,'PATCH',{name:'非管理员创建的课程集',description:'管理员修改课程集',published:true});
  check('Administrator can publish a non-owned collection',(await api(context,'/collections')).items.some(item=>item.id===collection.id&&item.published&&item.description==='管理员修改课程集'));
  await api(betaContext,'/collections/'+collection.id+'/items','GET',undefined,403);
  const flow=await betaContext.request.get(app+'/api/v1/auth/cas?source=beta',{maxRedirects:0});
  const callback=new URL(new URL(flow.headers().location).searchParams.get('service'));
  check('CAS source has dedicated callback path',callback.pathname==='/api/v1/auth/cas/callback/beta');
  const invalidCallback=await betaContext.request.get(app+'/api/v1/auth/cas/callback/alpha?state='+callback.searchParams.get('state')+'&ticket=ST-invalid',{maxRedirects:0});
  check('Callback source cannot be switched after starting authentication',invalidCallback.status()===403);
  const invalid=await context.request.get(app+'/api/v1/auth/cas?source=not-configured',{maxRedirects:0});
  check('Unknown CAS source rejected',invalid.status()===400);
  const finalServer=server;server=null;
  const finalStop=await stopServer(finalServer,'Casdoor identity E2E server final shutdown');
  check('API exits with code 0 after SIGTERM at end of identity E2E',finalStop.exitCode===0);
  fs.writeFileSync(path.join(out,'result.json'),JSON.stringify({passed:checks.length,checks},null,2));
 }finally{
  if(browser)await browser.close();
  let serverStopError=null;
  if(server){const finalServer=server;server=null;try{await stopServer(finalServer,'Casdoor identity E2E server cleanup');}catch(error){serverStopError=error;}}
  try{fs.writeFileSync(path.join(out,'casdoor.log'),execFileSync('docker',['logs',container],{maxBuffer:10*1024*1024,stdio:['ignore','pipe','pipe']}));}catch{}
  try{execFileSync('docker',['rm','-f',container],{stdio:'inherit'});}catch{}
  try{execFileSync('docker',['rm','-f','smartcourse-ldap-'+(process.env.GITHUB_RUN_ID||'local')],{stdio:'inherit'});}catch{}
  if(serverStopError)throw serverStopError;
 }
}
main().catch(error=>{fs.writeFileSync(path.join(out,'result.json'),JSON.stringify({passed:checks.length,checks,error:String(error.stack||error)},null,2));console.error(error);process.exitCode=1;});
