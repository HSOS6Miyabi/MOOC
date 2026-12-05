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
async function api(context,route,method='GET',body,expected=200){
 const response=await context.request.fetch(app+'/api/v1'+route,{method,headers:{Origin:app},...(body===undefined?{}:{data:body})});
 assert.equal(response.status(),expected,route+' '+(await response.text()).slice(0,500));
 return response.status()===204?null:response.json();
}
async function snap(page,name){
 for(const [size,width,height] of [['desktop',1440,900],['mobile',390,844]]){
  await page.setViewportSize({width,height});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  check(name+' '+size+' fits viewport',await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  const file=path.join(out,name+'-'+size+'.jpg');
  const jpeg=await page.screenshot({path:file,type:'jpeg',quality:58,fullPage:true});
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
  const log=fs.openSync(path.join(out,'smartcourse.log'),'w');
  const env={...process.env,DATABASE_URL:process.env.DATABASE_URL||'postgres://smartcourse:smartcourse-local-development@127.0.0.1:5432/smartcourse',PUBLIC_URL:app,BIND_ADDRESS:'127.0.0.1:18425',ADMIN_TOKEN:adminToken,STORAGE_PATH:path.join(out,'storage'),CAS_URL:'',CAS_SOURCES_JSON:JSON.stringify(sources),LDAP_URL:'',IDENTITY_SYNC_MODE:'refresh'};
  server=spawn(path.join(root,'target/debug/smartcourse'),[],{cwd:root,env,stdio:['ignore',log,log]});
  await ready(app+'/api/v1/auth/options');
  browser=await chromium.launch({headless:true});
  const context=await browser.newContext({viewport:{width:1440,height:900}});
  const page=await context.newPage();page.setDefaultTimeout(30000);
  async function signIn(ctx,p,source,invite){
   await p.goto(app+(invite||'/'));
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
  const opts=await api(context,'/auth/options');
  check('All three CAS sources are exposed and LDAP remains a single flag',opts.cas_sources.length===3&&opts.ldap===false);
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
  await page.getByRole('button',{name:'保存个人资料',exact:true}).click();
  await page.getByText('个人资料已保存。',{exact:true}).waitFor();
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
  const admin=await browser.newContext({viewport:{width:1440,height:900}});
  await api(admin,'/auth/admin','POST',{token:adminToken});
  await api(admin,'/admin/users','POST',{user_id:alpha.id,role:'teacher'});
  const classroom=await api(context,'/classes','POST',{name:'非管理员创建的教学班',description:'权限测试'},201);
  const collection=await api(context,'/collections','POST',{name:'非管理员创建的课程集',description:'课程管理测试',kind:'course'});
  const adminPage=await admin.newPage();await adminPage.goto(app);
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
  await dialog.getByRole('button',{name:'保存个人资料'}).click();
  await dialog.getByText('个人资料已保存。').waitFor();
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
  fs.writeFileSync(path.join(out,'result.json'),JSON.stringify({passed:checks.length,checks},null,2));
 }finally{
  if(browser)await browser.close();if(server)server.kill('SIGTERM');
  try{fs.writeFileSync(path.join(out,'casdoor.log'),execFileSync('docker',['logs',container],{maxBuffer:10*1024*1024,stdio:['ignore','pipe','pipe']}));}catch{}
  try{execFileSync('docker',['rm','-f',container],{stdio:'inherit'});}catch{}
 }
}
main().catch(error=>{fs.writeFileSync(path.join(out,'result.json'),JSON.stringify({passed:checks.length,checks,error:String(error.stack||error)},null,2));console.error(error);process.exitCode=1;});
