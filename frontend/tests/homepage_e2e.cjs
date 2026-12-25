'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium,firefox,webkit}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5174';
const out=process.env.SMARTCOURSE_VISUAL_DIR||'.local/ui-visual';
// A single visible checkbox shares the preference across the two panels and
// passkey. Check geometry independent of DOM wrapper and disabled state.
async function checkRememberLayout(page,mode,{ldap=false,providers=[]}={}){
 const remember=page.getByRole('checkbox',{name:'记住登录',exact:true});
 assert.equal(await page.locator('input[type=checkbox][name=remember]:visible').count(),1,'Exactly one visible remember control');
 assert.equal(await remember.count(),1);assert.ok(await remember.isVisible());
 assert.equal(await page.getByText(/登录有效期由系统策略决定/).count(),0,'No redundant system-policy sentence');
 const label=await remember.evaluate(el=>{const r=el.closest('label').getBoundingClientRect();return {top:r.top,bottom:r.bottom,height:r.height};});
 const after=async locator=>{const r=await locator.boundingBox();assert.ok(r&&label.top>=r.y+r.height-2,'Remember control follows the preceding sign-in control');};
 if(mode==='unified'){
  for(const name of providers)await after(page.getByRole('link',{name,exact:true}));
  if(ldap)await after(page.getByRole('button',{name:'进入教学空间',exact:true}));
 }else if(mode==='password'){
  await after(page.getByLabel('密码',{exact:true}));
  const submit=await page.getByRole('button',{name:'进入教学空间',exact:true}).boundingBox();assert.ok(submit&&label.bottom<=submit.y+2,'Remember control appears above password submit');
 }
 return remember;
}
async function run(engine,name,viewport,reducedMotion='no-preference'){
 const browser=await engine.launch({headless:true,...(name==='chromium-desktop'?{args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']}: {})});
 try{
  const context=await browser.newContext({viewport,reducedMotion});
  if(name==='chromium-mobile')await context.addInitScript(()=>{const original=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(type,...args){if(type==='webgl'||type==='webgl2'||type==='experimental-webgl')return null;return original.call(this,type,...args);};});
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  let loginBody=null,localBody=null,adminBody=null,authenticated=false,joinPosted=false;
  let releaseOptions;
  const optionsGate=new Promise(resolve=>{releaseOptions=resolve;});
  await page.route('**/api/v1/**',async route=>{
   const req=route.request(),url=new URL(req.url());
   const reply=(status,json)=>route.fulfill({status,json});
   switch(url.pathname){
    case '/api/v1/auth/branding':return reply(200,{});
    case '/api/v1/auth/options':await optionsGate;return reply(200,{cas:true,ldap:true,remember_login_supported:true,cas_sources:[{id:'test',label:'校园统一认证'}]});
    case '/api/v1/me':return authenticated?reply(200,{user:{id:'student-test',username:'student',display_name:'测试学生',platform_role:'student'}}):reply(401,{error:'未登录'});
    case '/api/v1/classes':return reply(200,{items:[]});
    case '/api/v1/features':return reply(200,{modules:['content','knowledge','discussion','assessments','statistics','insights','evaluation','assistant','teaching','construction','workspace','notifications','integrations','recycle','templates','reports'].map(id=>({id,enabled:true,site_enabled:true,class_enabled:true}))});
    case '/api/v1/auth/local':localBody=req.postDataJSON();return reply(401,{error:'账号或密码错误'});
    case '/api/v1/auth/admin':adminBody=req.postDataJSON();return reply(401,{error:'账号或密码错误'});
    case '/api/v1/auth/ldap':loginBody=req.postDataJSON();if(loginBody.password!=='valid-password')return reply(401,{error:'账号或密码错误'});authenticated=true;return reply(200,{});
    case '/api/v1/join/test-invitation':joinPosted=true;return reply(200,{status:'pending'});
    case '/api/v1/auth/logout':authenticated=false;return reply(200,{});
    case '/api/v1/access-events':return route.fulfill({status:200,contentType:'text/event-stream',body:'event: ready\ndata: {}\n\n'});
    default:return reply(200,{items:[],configured:false,enabled:false});
   }
  });
  await page.goto(origin+'/login');
  await page.getByText('正在读取登录方式…',{exact:true}).waitFor();
  assert.equal(await page.getByLabel('密码',{exact:true}).count(),0,'No credential field until authentication options arrive');
  releaseOptions();
  await page.getByLabel('机构账号').waitFor({state:'attached'});
  assert.equal(await page.locator('.landing-hero').count(),0,'Sign-in is independent of the public homepage');
  assert.ok(await page.locator('.login-panel').evaluate(el=>{const fg=getComputedStyle(el).color.match(/\d+/g).map(Number),bg=getComputedStyle(el).backgroundColor.match(/\d+/g).map(Number);return fg.slice(0,3).every(v=>v>180)&&bg.slice(0,3).every(v=>v<65); }),'Sign-in panel uses the dark theme');
  assert.equal(await page.locator('.login-promo').isVisible(),viewport.width>1050,'Promotional panel is limited to large screens');
  await page.waitForFunction(()=>{const img=document.querySelector('.login-brand-image');return img?.complete&&img.naturalWidth>0;});
  assert.equal(await page.locator('.login-brand-image').getAttribute('src'),'/smart-course-logo-dark.svg');
  assert.ok(await page.locator('.login-panel').evaluate(el=>el.getBoundingClientRect().top===0),'Login panel begins at the top of the viewport');
  assert.ok(await page.getByRole('tabpanel',{name:'统一认证'}).getByRole('link',{name:'校园统一认证'}).evaluate(el=>!!el.querySelector('.login-provider-mark svg')),'SSO provider is inside the unified tab and displays a provider mark');
  await page.getByRole('link',{name:'返回首页'}).click();
  await page.waitForURL(origin+'/');
  const hero=page.locator('.landing-hero');
  await hero.waitFor();
  assert.equal(await page.locator('.landing-login-card').count(),0,'Public homepage does not embed sign-in credentials');
  assert.equal(await page.title(),'智慧课程平台');
  assert.ok(await hero.getByRole('heading',{level:1}).isVisible());
  assert.ok(await hero.evaluate(el=>el.getBoundingClientRect().height>=innerHeight-1),'Hero fills the first viewport');
  await page.waitForFunction(()=>[...document.querySelectorAll('.landing-art img')].every(img=>img.complete&&img.naturalWidth===1920));
  assert.equal(await page.locator('.landing-art-layer.is-active').count(),1);
  await page.mouse.move(12,12);
  const firstSlide=hero.getByRole('heading',{name:'连接知识，开启无限可能。'});
  const secondSlide=hero.getByRole('heading',{name:'让智慧相伴，让学习更深入。'});
  await firstSlide.waitFor();
  assert.equal(await page.locator('.landing-page').getAttribute('data-motion'),'on');
  assert.ok(await hero.getByRole('button',{name:'暂停轮播'}).isEnabled(),'Autoplay is enabled on arrival');
  await page.waitForFunction(()=>document.querySelector('.landing-progress')!==null);
  assert.notEqual(await page.locator('.landing-art-layer.is-active img').evaluate(el=>getComputedStyle(el).animationName),'none');
  await secondSlide.waitFor({timeout:11000});
  await hero.getByRole('button',{name:'显示智慧课程'}).click();
  await firstSlide.waitFor();
  const next=hero.getByRole('button',{name:'下一张'}),prev=hero.getByRole('button',{name:'上一张'});
  await next.click();
  await page.getByRole('heading',{name:'让智慧相伴，让学习更深入。'}).waitFor();
  await next.press('ArrowRight');
  await page.getByRole('heading',{name:'从理解到实践，见证每一次成长。'}).waitFor();
  await next.click();
  await page.getByRole('heading',{name:'连接知识，开启无限可能。'}).waitFor();
  await prev.click();
  await hero.getByRole('heading',{name:'从理解到实践，见证每一次成长。'}).waitFor();
  await hero.getByRole('button',{name:'显示智慧课程'}).click();
  assert.equal(await hero.getByRole('button',{name:'显示智慧课程'}).getAttribute('aria-current'),'true');
  const play=hero.getByRole('button',{name:'播放轮播'});
  assert.ok(await play.isEnabled(),'Playback control is available regardless of browser motion preferences');
  await play.click();
  await page.mouse.move(12,12);
  await page.waitForFunction(()=>document.querySelector('.landing-progress')!==null);
  await secondSlide.waitFor({timeout:11000});
  await hero.getByRole('button',{name:'暂停轮播'}).click();
  await page.mouse.move(12,12);
  if(name==='chromium-desktop'){
   await page.waitForTimeout(7800);
   assert.ok(await secondSlide.isVisible(),'Pausing stops automatic slide changes');
  }
  await hero.getByRole('button',{name:'显示智慧课程'}).click();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No horizontal overflow');
  fs.mkdirSync(out,{recursive:true});
  await page.screenshot({path:path.join(out,'homepage-'+name+'.png'),animations:'disabled'});
  const header=page.locator('.landing-fixed-header');
  await header.getByRole('button',{name:'打开首页目录'}).click();
  const directory=header.getByRole('navigation',{name:'页面章节'});
  await directory.getByRole('link',{name:/课程知识/}).waitFor();
  await header.getByRole('button',{name:'关闭动态效果'}).click();
  assert.equal(await page.locator('.landing-page').getAttribute('data-motion'),'off');
  assert.equal(await page.evaluate(()=>localStorage.getItem('smartcourse-home-motion')),'off');
  assert.equal(await page.locator('.landing-dust i').first().evaluate(el=>getComputedStyle(el).animationName),'none');
  assert.ok(await hero.getByRole('button',{name:'播放轮播'}).isEnabled());
  if(name==='chromium-desktop'){
   await page.reload();
   await hero.waitFor();
   await page.mouse.move(12,12);
   await firstSlide.waitFor();
   assert.equal(await page.locator('.landing-page').getAttribute('data-motion'),'off');
   assert.ok(await hero.getByRole('button',{name:'暂停轮播'}).isEnabled(),'Autoplay remains available with saved visual effects disabled');
   await secondSlide.waitFor({timeout:11000});
   await hero.getByRole('button',{name:'暂停轮播'}).click();
   await hero.getByRole('button',{name:'显示智慧课程'}).click();
   await header.getByRole('button',{name:'打开首页目录'}).click();
  }
  await header.getByRole('button',{name:'开启动态效果'}).click();
  assert.equal(await page.locator('.landing-page').getAttribute('data-motion'),'on');
  await page.keyboard.press('Escape');
  assert.equal(await header.getByRole('button',{name:'打开首页目录'}).getAttribute('aria-expanded'),'false');
  await header.getByRole('button',{name:'打开首页目录'}).click();
  await header.locator('.landing-directory').locator('a, button:enabled').last().focus();
  await page.keyboard.press('Tab');
  await directory.waitFor({state:'hidden'});
  assert.ok(await hero.evaluate(el=>el.contains(document.activeElement)),'Tab moves focus from the directory into the carousel');
  await page.getByRole('link',{name:'查看编程实践示例',exact:true}).click();
  const showcase=page.locator('#showcase');
  await showcase.getByRole('tab',{name:/编程实践/}).waitFor();
  await page.waitForFunction(()=>document.querySelector('#showcase [role=tab][aria-selected=true]')?.textContent?.includes('编程实践'));

  const tablist=showcase.getByRole('tablist',{name:'产品体验'});
  const courseTab=tablist.getByRole('tab',{name:/沉浸式课程/});
  await courseTab.click();
  assert.equal(await courseTab.getAttribute('aria-selected'),'true');
  const demoPanel=showcase.getByRole('tabpanel');
  await demoPanel.getByRole('button',{name:/数组与数据处理/}).click();
  assert.ok(await demoPanel.getByText('用数组存储数据，通过遍历完成统计与查找。').isVisible());
  await courseTab.press('ArrowRight');
  const assistantTab=tablist.getByRole('tab',{name:/AI 智慧助教/});
  assert.equal(await assistantTab.getAttribute('aria-selected'),'true');
  assert.ok(await assistantTab.evaluate(el=>el===document.activeElement));
  await demoPanel.getByRole('button',{name:'为什么程序出现数组越界？'}).click();
  await demoPanel.getByText(/数组下标从 0 开始/).waitFor();
  assert.ok(await demoPanel.getByText('第 3 章 · 数组与数据处理').isVisible());
  await tablist.getByRole('tab',{name:/编程实践/}).click();
  const evaluate=demoPanel.getByRole('button',{name:'查看示例评测'});
  await evaluate.click();
  await demoPanel.getByText('示例测试通过',{exact:true}).waitFor();
  await demoPanel.getByRole('button',{name:'收起示例评测'}).click();
  assert.equal(await demoPanel.getByText('示例测试通过',{exact:true}).count(),0);
  const insightsTab=tablist.getByRole('tab',{name:/智慧学情/});
  await insightsTab.click();
  await demoPanel.getByRole('button',{name:'作业得分率',exact:true}).click();
  assert.ok(await demoPanel.getByRole('img',{name:/作业得分率示例趋势/}).isVisible());
  assert.ok(await demoPanel.getByText('86%',{exact:true}).isVisible());
  await insightsTab.press('Home');
  assert.equal(await courseTab.getAttribute('aria-selected'),'true');
  await courseTab.press('End');
  assert.equal(await insightsTab.getAttribute('aria-selected'),'true');
  await page.locator('#knowledge').scrollIntoViewIfNeeded();
  assert.ok(await page.locator('#knowledge').getByRole('img',{name:'课程正文、文档文本、视频字幕、高频问答汇聚至课程知识库，供智能问答和资料检索使用',exact:true}).isVisible());
  assert.equal(await page.locator('#journey .hs-stage').count(),4);
  const knowledge=page.locator('#knowledge');
  const scene=knowledge.locator('.hu-scene');
  await scene.scrollIntoViewIfNeeded();
  await page.waitForFunction(()=>['webgl','fallback'].includes(document.querySelector('.hu-scene')?.getAttribute('data-renderer')));
  if(name==='chromium-desktop'){
   assert.equal(await scene.getAttribute('data-renderer'),'webgl','Chromium renders the native WebGL knowledge scene');
   await page.waitForFunction(()=>document.querySelector('.hu-canvas')?.width>320);
   assert.equal(await scene.locator('canvas').evaluate(el=>el.getContext('webgl').getError()),0);
   await knowledge.getByRole('button',{name:'向右旋转知识空间'}).click();
   await knowledge.getByRole('button',{name:'重置知识空间视角'}).click();
  }
  if(name==='chromium-mobile')assert.equal(await scene.getAttribute('data-renderer'),'fallback','No-WebGL fallback is usable');
  await knowledge.getByRole('button',{name:'视频字幕',exact:true}).click();
  assert.ok(await knowledge.getByText(/检索课程视频的字幕内容/).isVisible());
  await knowledge.getByRole('button',{name:'知识关系示意'}).click();
  await knowledge.locator('.hs-network-map').waitFor();
  assert.notEqual(await page.locator('.hs-network-pulse').first().evaluate(el=>getComputedStyle(el).animationName),'none');
  await knowledge.getByRole('button',{name:'三维知识空间'}).click();
  await scene.waitFor();
  const journey=page.locator('#journey');
  await journey.scrollIntoViewIfNeeded();
  await journey.getByRole('button',{name:'预览实践与评价'}).click();
  await page.waitForFunction(()=>document.querySelector('#journey')?.getAttribute('data-stage')==='2');
  await journey.getByRole('button',{name:'预览分析与改进'}).click();
  await page.waitForFunction(()=>document.querySelector('#journey')?.getAttribute('data-stage')==='3');
  if(viewport.width>=1200){
   assert.ok(await journey.evaluate(el=>{
    const visual=el.querySelector('.hs-story-visual').getBoundingClientRect(),steps=el.querySelector('.hs-story-steps').getBoundingClientRect(),cards=[...el.querySelectorAll('.hs-story-step')].map(card=>card.getBoundingClientRect());
    return Math.abs(visual.height-steps.height)<180&&Math.abs(cards[0].top-cards[1].top)<2&&Math.abs(cards[2].top-cards[3].top)<2;
   }),'Desktop teaching journey has two rows of cards and no large blank column');
  }
  for(const section of ['#showcase','#knowledge','#journey','#experience']){
   await page.locator(section).scrollIntoViewIfNeeded();
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No horizontal overflow in '+section);
   await page.screenshot({path:path.join(out,'homepage-'+name+'-'+section.slice(1)+'.png'),animations:'disabled'});
  }
  await header.getByRole('link',{name:'登录平台',exact:true}).click();
  await page.waitForURL(origin+'/login');
  await page.getByRole('heading',{name:'登录教学空间'}).waitFor();
  assert.equal(await page.locator('.landing-hero').count(),0);
  await page.getByRole('link',{name:'返回首页'}).click();
  await hero.waitFor();
  await hero.getByRole('link',{name:'进入教学空间'}).click();
  await page.waitForURL(origin+'/login');
  await page.getByRole('heading',{name:'登录教学空间'}).waitFor();
  await page.getByLabel('机构账号').waitFor();
  assert.equal(await page.locator('input[autocomplete="username"]').count(),1);
  assert.equal(await page.locator('input[autocomplete="current-password"]').count(),1);
  assert.ok(await page.getByRole('link',{name:'校园统一认证'}).isVisible());
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No sign-in page horizontal overflow');
  await page.screenshot({path:path.join(out,'login-'+name+'.png'),animations:'disabled'});
  const rememberLogin=await checkRememberLayout(page,'unified',{ldap:true,providers:['校园统一认证']});assert.equal(await rememberLogin.isChecked(),false);await rememberLogin.check();
  await page.getByLabel('机构账号').fill('student');
  await page.getByLabel('密码',{exact:true}).fill('invalid');
  await page.getByRole('button',{name:'显示密码'}).click();
  assert.equal(await page.getByLabel('密码',{exact:true}).getAttribute('type'),'text');
  await page.getByRole('button',{name:'隐藏密码'}).click();
  assert.equal(await page.getByLabel('密码',{exact:true}).getAttribute('type'),'password');
  await page.getByRole('button',{name:'进入教学空间'}).click();
  await page.getByText('账号或密码错误',{exact:true}).waitFor();
  assert.deepEqual(loginBody,{username:'student',password:'invalid',remember_login:true});
  await page.getByRole('tab',{name:'密码登录',exact:true}).click();
  assert.equal(await page.getByRole('link',{name:'校园统一认证'}).count(),0,'Local tab has no SSO cards');
  assert.equal(await page.getByText('或使用统一身份认证',{exact:true}).count(),0);
  assert.equal(await page.getByRole('tab',{name:'密码登录',exact:true}) .getAttribute('aria-selected'),'true');
  assert.equal(await page.getByLabel('密码',{exact:true}).inputValue(),'');await checkRememberLayout(page,'password');
  assert.equal(await page.getByLabel('用户名或邮箱',{exact:true}).getAttribute('placeholder'),'请输入用户名或邮箱');
  await page.getByLabel('用户名或邮箱',{exact:true}).fill('student');
  await page.getByLabel('密码',{exact:true}).fill('invalid-local-password');
  const localResponse=page.waitForResponse(r=>r.url().endsWith('/api/v1/auth/local')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'进入教学空间'}).click();
  await localResponse;
  await page.getByText('账号或密码错误',{exact:true}).waitFor();
  assert.deepEqual(localBody,{username:'student',password:'invalid-local-password',remember_login:true});
  assert.equal(await rememberLogin.isChecked(),true);await rememberLogin.uncheck();
  await page.getByLabel('用户名或邮箱',{exact:true}).fill('admin');
  await page.getByLabel('密码',{exact:true}).fill('invalid-admin-password');
  const adminResponse=page.waitForResponse(r=>r.url().endsWith('/api/v1/auth/admin')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'进入教学空间'}).click();
  await adminResponse;
  await page.getByText('账号或密码错误',{exact:true}).waitFor();
  assert.deepEqual(adminBody,{token:'invalid-admin-password',remember_login:false});
  await page.getByRole('tab',{name:'统一认证',exact:true}).click();
  await page.goto(origin+'/#login');
  await page.waitForURL(origin+'/login');
  await page.getByLabel('机构账号').waitFor();
  await page.goto(origin+'/?view=profile');
  await page.waitForURL(origin+'/login?view=profile');
  await page.getByLabel('机构账号').waitFor();
  await page.goto(origin+'/join/test-invitation');
  await page.getByRole('link',{name:'校园统一认证'}).waitFor();
  const href=new URL(await page.getByRole('link',{name:'校园统一认证'}).getAttribute('href'),origin);
  assert.equal(href.searchParams.get('return_to'),'/join/test-invitation');
  assert.equal(href.searchParams.get('source'),'test');assert.equal(href.searchParams.get('remember_login'),'false');
  await page.getByLabel('机构账号').fill('student');
  await page.getByLabel('密码',{exact:true}).fill('valid-password');
  await page.getByRole('button',{name:'进入教学空间'}).click();
  await page.locator('.shell').waitFor();
  await page.getByText('入班申请已提交，请等待教师审核。').waitFor();
  assert.ok(joinPosted);
  await page.evaluate(()=>{window.__homeNavigationMarker=true;});
  if(viewport.width<=760)await page.getByRole('button',{name:'打开导航'}).click();
  await page.locator('aside a.brand:visible').click();
  assert.equal(await page.evaluate(()=>window.__homeNavigationMarker),true,'Brand navigation preserves the application instance');
  if(viewport.width<=760){
   await page.locator('.mobile-topbar button[aria-controls="workspace-navigation"][aria-expanded="false"]').waitFor();
   await page.getByRole('button',{name:'打开导航'}).click();
  }
  const account=page.locator('#workspace-navigation');
  await account.getByRole('button',{name:'账户菜单',exact:true}).click();
  await account.getByRole('group',{name:'账户操作',exact:true})
   .getByRole('button',{name:'退出登录',exact:true}).click();
  const logout=page.getByRole('dialog',{name:'退出登录',exact:true});
  await logout.getByText('确定要退出当前账号吗？',{exact:true}).waitFor();
  assert.ok(authenticated,'Opening the confirmation does not log out');
  const logoutResponse=page.waitForResponse(r=>r.url().endsWith('/api/v1/auth/logout')&&r.request().method()==='POST');
  await logout.getByRole('button',{name:'退出登录',exact:true}).click();
  assert.ok((await logoutResponse).ok(),'Confirming logout succeeds');
  await hero.waitFor();
  assert.deepEqual(errors,[]);
  console.log('Homepage passed: '+name);
 }finally{await browser.close();}
}

// CI-owned, fully intercepted synthetic profile states. No real login or backend writes.
async function runLocalPasswordStates(){
 const target=new URL(origin);
 assert.ok(['127.0.0.1','localhost','[::1]'].includes(target.hostname),'Synthetic password UI fixture must use loopback');
 const browser=await chromium.launch({headless:true});
 const cases=[
  {name:'old-contract',username:'oidc:synthetic:opaque',student_no:'',credentials:{items:[]}},
  {name:'legacy-plain',username:'qa-legacy-account',student_no:'',credentials:{items:[]}},
  {name:'reauth',username:'oidc:synthetic:opaque',student_no:'20260001',credentials:{items:[],can_set_initial_password:false,initial_password_state:'reauth_required'}},
  {name:'inconsistent',username:'oidc:synthetic:opaque',student_no:'',credentials:{items:[],can_set_initial_password:false,initial_password_state:'available'}},
  {name:'stale-initial',username:'oidc:synthetic:opaque',student_no:'20260001',credentials:{items:[],can_set_initial_password:true,initial_password_state:'available'}},
  {name:'initial-success',username:'oidc:synthetic:opaque',student_no:'20260001',credentials:{items:[],can_set_initial_password:true,initial_password_state:'available'}},
  {name:'existing',username:'local:qa-student',student_no:'unused',credentials:{items:['qa-student'],can_set_initial_password:true,initial_password_state:'available'}}
 ];
 try{
  for(const fixture of cases){
   const context=await browser.newContext({viewport:{width:1440,height:900}}),page=await context.newPage();
   const user={id:'fixture-user',username:fixture.username,student_no:fixture.student_no,display_name:'合成测试学生',platform_role:'student'};
   const profile={...user,email:'',department:'',phone:'',bio:'',identity_source:fixture.name==='existing'?'local':'oidc:synthetic'};
   const writes=[],unexpected=[],errors=[];let authenticated=true;
   page.on('pageerror',error=>errors.push(error.message));
   await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),method=req.method();
    const reply=(status,json)=>route.fulfill({status,json});
    if(url.origin!==target.origin)return route.abort();
    const p=url.pathname;
    if(!p.startsWith('/api/v1/'))return ['GET','HEAD'].includes(method)?route.continue():route.abort();
    if(p==='/api/v1/me/local-credentials/password'&&method==='POST'){
     writes.push(req.postDataJSON());
     if(fixture.name==='initial-success'){authenticated=false;return reply(200,{ok:true});}
     return reply(409,{error:'合成授权已失效'});
    }
    if(method!=='GET'){unexpected.push(method+' '+p);return reply(404,{error:'不允许该合成请求'});}
    if(p==='/api/v1/me')return authenticated?reply(200,{user,mfa:null,maintenance_mode:'off'}):reply(401,{error:'未登录'});
    if(p==='/api/v1/auth/branding')return reply(200,{});
    if(p==='/api/v1/auth/options')return reply(200,{local:true,cas:false,ldap:false,providers:[]});
    if(p==='/api/v1/me/profile')return reply(200,profile);
    if(p==='/api/v1/me/local-credentials')return reply(200,fixture.credentials);
    if(p==='/api/v1/me/email-preferences')return reply(200,{system:{},personal:{},effective:{},smtp_enabled:false});
    if(p==='/api/v1/me/mfa')return reply(200,{factors:[],passkey_available:false,totp_available:false,recovery_remaining:0});
    if(p==='/api/v1/me/mfa/login-passkeys')return reply(200,{keys:[],eligible:false,can_change:false});
    if(p==='/api/v1/classes')return reply(200,{items:[]});
    if(p==='/api/v1/features')return reply(200,{modules:[]});
    if(p==='/api/v1/access-events')return route.fulfill({status:204});
    return reply(200,{items:[]});
   });
   try{
    const loaded=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/me/local-credentials'&&r.request().method()==='GET');
    await page.goto(target.origin+'/?view=profile');
    await loaded;await page.getByRole('heading',{name:'个人资料',exact:true}).waitFor();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const account=page.locator('#workspace-navigation .profile');
    const secondary=account.locator('.identity-account');
    if(fixture.name==='existing')assert.match(await secondary.innerText(),/qa-student/);
    else if(fixture.name==='legacy-plain')assert.equal(await secondary.locator('.identity-account-name').innerText(),'qa-legacy-account');
    else{
     assert.match(await secondary.innerText(),fixture.student_no?/20260001/:/未设置学工号/);
     assert.ok(!(await account.innerText()).includes('oidc:synthetic:opaque'),'No opaque SSO identifier rendered');
     assert.ok(!(await secondary.getAttribute('title')).includes('oidc:synthetic:opaque'),'No opaque SSO identifier in display title');
    }
    assert.equal(await account.locator('.user-identity').getAttribute('data-identity-username'),fixture.username,'Canonical identity stays unchanged');
    assert.equal(await account.getByRole('button',{name:/^全站主题：/}).count(),0);
    const theme=page.locator('.workspace > header .desktop-header-actions').getByRole('button',{name:/^全站主题：/});
    assert.ok(await theme.isVisible());assert.ok(await theme.evaluate(node=>node.getBoundingClientRect().width>=44&&node.getBoundingClientRect().height>=44));
    await page.setViewportSize({width:390,height:720});
    assert.ok(await page.locator('.mobile-topbar').getByRole('combobox',{name:'全站主题',exact:true}).isVisible());
    assert.equal(await theme.isVisible(),false);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await page.setViewportSize({width:1440,height:900});
    const setup=page.getByRole('button',{name:'设置密码',exact:true}),change=page.getByRole('button',{name:'修改密码',exact:true}),current=page.getByLabel('当前密码',{exact:true});
    if(['old-contract','legacy-plain','reauth','inconsistent'].includes(fixture.name)){
     assert.equal(await setup.count(),0);assert.equal(await change.count(),0);assert.equal(await current.count(),0);
     if(fixture.name==='reauth')await page.getByText(/请重新通过机构认证/).waitFor();
    }else{
     const existing=fixture.name==='existing',pw='Synthetic-password-2026!';
     await (existing?change:setup).waitFor();
     assert.equal(await current.count(),existing?1:0);
     if(existing){
      assert.equal(await current.getAttribute('required'),'');
      await current.fill('Synthetic-current-2026!');
     }else{
      await page.getByLabel('本地登录用户名',{exact:true}).fill('bad@example.test');
     }
     await page.getByLabel('新密码',{exact:true}).fill(pw);
     await page.getByLabel('确认新密码',{exact:true}).fill(pw);
     if(!existing){
      await setup.click();await page.getByText('请输入有效的本地用户名，不能使用邮箱。',{exact:true}).first().waitFor();assert.equal(writes.length,0);
      await page.getByLabel('本地登录用户名',{exact:true}).fill('qa-initial');
     }
     const posted=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/me/local-credentials/password'&&r.request().method()==='POST');
     await (existing?change:setup).click();await posted;
     assert.deepEqual(writes,existing?[{username:'qa-student',current_password:'Synthetic-current-2026!',password:pw}]:[{mode:'initial',username:'qa-initial',password:pw}]);
     if(fixture.name==='initial-success'){
      await page.waitForURL(target.origin+'/');assert.equal(authenticated,false);
     }else{
      await page.getByText('合成授权已失效',{exact:true}).first().waitFor();
      assert.equal(page.url(),target.origin+'/?view=profile');assert.equal(authenticated,true);
     }
    }
    assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
   }finally{await context.close();}
  }
 }finally{await browser.close();}
}


// CI-owned mock layout: WebAuthn start is intercepted before requesting credentials.
async function runLoginMethodsLayout(){
 const target=new URL(origin);assert.ok(['localhost','127.0.0.1','[::1]'].includes(target.hostname));
 const browser=await chromium.launch({headless:true});
 try{
  for(const [width,supported] of [[375,true],[768,true],[1440,true],[375,false]]){
   const context=await browser.newContext({viewport:{width,height:900}}),page=await context.newPage();
   const starts=[],localWrites=[],unexpected=[];
   await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),method=req.method();
    if(url.origin!==target.origin)return route.abort();
    if(!url.pathname.startsWith('/api/v1/'))return ['GET','HEAD'].includes(method)?route.continue():route.abort();
    const json=(status,value)=>route.fulfill({status,json:value});
    if(url.pathname==='/api/v1/auth/passkey/start'&&method==='POST'){starts.push({query:url.searchParams.get('remember_login'),body:req.postDataJSON()});return json(400,{error:'合成通行密钥启动已拦截'});}
    if(url.pathname==='/api/v1/auth/local'&&method==='POST'){localWrites.push(req.postDataJSON());return json(400,{error:'合成本地登录已拦截'});}
    if(method!=='GET'){unexpected.push(method+' '+url.pathname);return json(404,{error:'禁止该合成请求'});}
    if(url.pathname==='/api/v1/me')return json(401,{error:'未登录'});
    if(url.pathname==='/api/v1/auth/branding')return json(200,{});
    if(url.pathname==='/api/v1/auth/options')return json(200,{cas:true,cas_sources:[{id:'fixture',label:'校园统一认证'}],ldap:false,local:true,passkey_login:true,...(supported?{remember_login_supported:true}:{}),providers:[{id:'fixture-oidc',label:'合成 OIDC',protocol:'oidc'},{id:'fixture-oauth2',label:'合成 OAuth2',protocol:'oauth2'}]});
    unexpected.push(method+' '+url.pathname);return json(404,{error:'未知合成请求'});
   });
   try{
    await page.goto(target.origin+'/login');
    const tabs=page.getByRole('tablist',{name:'账号登录方式'}),sso=tabs.getByRole('tab',{name:'统一认证',exact:true}),local=tabs.getByRole('tab',{name:'密码登录',exact:true});
    const group=page.getByRole('group',{name:'登录方式',exact:true}),pass=group.getByRole('button',{name:'通行密钥',exact:true}),remember=page.getByRole('checkbox',{name:'记住登录',exact:true});
    await page.getByRole('link',{name:'校园统一认证'}).waitFor();
    assert.equal(await tabs.getByRole('tab').count(),2);assert.equal(await group.getByRole('button').count(),1);
    assert.equal(await sso.getAttribute('aria-selected'),'true');
    assert.equal(await page.getByRole('tabpanel',{name:'统一认证'}).getByRole('link',{name:'校园统一认证'}).count(),1);
    assert.equal(await page.locator('input[name=username]').count(),0);
    await checkRememberLayout(page,'unified',{providers:['校园统一认证','合成 OIDC','合成 OAuth2']});assert.equal(await remember.isDisabled(),!supported);assert.equal(await remember.isChecked(),false);
    const checkHref=async (name,expected)=>{const href=new URL(await page.getByRole('link',{name,exact:true}).getAttribute('href'),target.origin);assert.equal(href.searchParams.get('remember_login'),expected);return href;};
    if(!supported){
     assert.equal((await checkHref('校园统一认证',null)).searchParams.get('source'),'fixture');
     await local.click();await checkRememberLayout(page,'password');assert.equal(await remember.isDisabled(),true);
     await page.getByLabel('用户名或邮箱',{exact:true}).fill('legacy@example.invalid');await page.getByLabel('密码',{exact:true}).fill('synthetic-only-password');
     await page.getByRole('button',{name:'进入教学空间',exact:true}).click();await page.getByText('合成本地登录已拦截',{exact:true}).first().waitFor();
     assert.deepEqual(localWrites,[{username:'legacy@example.invalid',password:'synthetic-only-password'}]);
     await pass.click();await page.getByText('合成通行密钥启动已拦截',{exact:true}).first().waitFor();
     assert.deepEqual(starts,[{query:null,body:{}}]);assert.deepEqual(unexpected,[]);continue;
    }
    assert.equal((await checkHref('校园统一认证','false')).searchParams.get('source'),'fixture');assert.ok((await checkHref('合成 OIDC','false')).pathname.endsWith('/oidc/fixture-oidc'));assert.ok((await checkHref('合成 OAuth2','false')).pathname.endsWith('/oauth2/fixture-oauth2'));
    fs.mkdirSync(out,{recursive:true});await page.screenshot({path:path.join(out,'login-three-methods-unchecked-'+width+'.png'),animations:'disabled'});
    await sso.focus();await page.keyboard.press('ArrowRight');assert.equal(await local.getAttribute('aria-selected'),'true');
    assert.equal(await local.evaluate(el=>document.activeElement===el),true);
    assert.equal(await page.getByRole('link',{name:'校园统一认证'}).count(),0);
    assert.equal(await page.getByText('或使用统一身份认证',{exact:true}).count(),0);
    await page.getByLabel('用户名或邮箱',{exact:true}).waitFor();
    await checkRememberLayout(page,'password');
    assert.equal(await remember.isChecked(),false);
    for(const next of [pass,page.getByLabel('用户名或邮箱',{exact:true}),page.getByLabel('密码',{exact:true}),page.getByRole('button',{name:'显示密码',exact:true}),remember]){
     await page.keyboard.press('Tab');assert.equal(await next.evaluate(el=>document.activeElement===el),true,'Password tab keyboard order');
    }
    assert.equal(await remember.evaluate(el=>document.activeElement===el&&el.matches(':focus-visible')),true);
    assert.ok(await remember.evaluate(el=>{const style=getComputedStyle(el);return style.outlineStyle!=='none'&&parseFloat(style.outlineWidth)>=2&&el.closest('label').getBoundingClientRect().height>=44;}));await page.keyboard.press('Space');assert.equal(await remember.isChecked(),true);
    await page.screenshot({path:path.join(out,'login-three-methods-focused-'+width+'.png'),animations:'disabled'});await page.keyboard.press('Tab');assert.equal(await page.getByRole('button',{name:'进入教学空间',exact:true}).evaluate(el=>document.activeElement===el),true,'Remember precedes password submit in keyboard order');
    await sso.click();await checkRememberLayout(page,'unified',{providers:['校园统一认证','合成 OIDC','合成 OAuth2']});assert.equal(await remember.isChecked(),true);await checkHref('校园统一认证','true');await checkHref('合成 OIDC','true');await checkHref('合成 OAuth2','true');await local.click();await checkRememberLayout(page,'password');assert.equal(await remember.isChecked(),true);
    const user=page.getByLabel('用户名或邮箱',{exact:true}),password=page.getByLabel('密码',{exact:true});await user.fill('fixture@example.invalid');await password.fill('synthetic-only-password');await page.getByRole('button',{name:'进入教学空间',exact:true}).click();await page.getByText('合成本地登录已拦截',{exact:true}).first().waitFor();assert.deepEqual(localWrites,[{username:'fixture@example.invalid',password:'synthetic-only-password',remember_login:true}]);
    const bounds=await Promise.all([sso.boundingBox(),local.boundingBox(),pass.boundingBox()]);
    assert.ok(bounds.every(b=>b&&b.height>=44));assert.ok(bounds[0].x<bounds[1].x&&bounds[1].x<bounds[2].x);
    assert.ok(bounds.every(b=>Math.abs(b.y-bounds[0].y)<=1&&b.x+b.width<=width+1));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await pass.click();await page.getByText('合成通行密钥启动已拦截',{exact:true}).first().waitFor();
    assert.deepEqual(starts,[{query:'true',body:{}}]);assert.equal(await local.getAttribute('aria-selected'),'true','Passkey action does not change tab');
    assert.deepEqual(unexpected,[]);
    fs.mkdirSync(out,{recursive:true});await page.screenshot({path:path.join(out,'login-three-methods-checked-'+width+'.png'),animations:'disabled'});
   }finally{await context.close();}
  }
 }finally{await browser.close();}
}


// A cached positive options response may fail on foreground refetch.
// Only explicit local fallback is permitted, and the institutional password is cleared.
async function runCachedAuthOptionsFailure(){
 const target=new URL(origin);assert.ok(['localhost','127.0.0.1','[::1]'].includes(target.hostname));
 const browser=await chromium.launch({headless:true});
 try{
  const context=await browser.newContext({viewport:{width:375,height:720}}),page=await context.newPage();
  let failOptions=false,failedReads=0;const writes=[],unexpected=[];
  await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url()),method=req.method();
   if(url.origin!==target.origin)return route.abort();
   if(!url.pathname.startsWith('/api/v1/'))return ['GET','HEAD'].includes(method)?route.continue():route.abort();
   const json=(status,value)=>route.fulfill({status,json:value});
   if(method!=='GET'){writes.push(method+' '+url.pathname);return json(400,{error:'禁止该合成请求'});}
   if(url.pathname==='/api/v1/me')return json(401,{error:'未登录'});
   if(url.pathname==='/api/v1/auth/branding')return json(200,{});
   if(url.pathname==='/api/v1/auth/options'){
    if(failOptions){failedReads++;return json(503,{error:'合成登录方式不可用'});}
    return json(200,{cas:true,cas_sources:[{id:'fixture',label:'校园统一认证'}],ldap:true,local:true,passkey_login:true,remember_login_supported:true,providers:[]});
   }
   unexpected.push(method+' '+url.pathname);return json(404,{error:'未知合成请求'});
  });
  try{
   await page.goto(target.origin+'/login');
   const sso=page.getByRole('tab',{name:'统一认证',exact:true}),local=page.getByRole('tab',{name:'密码登录',exact:true}),pass=page.getByRole('button',{name:'通行密钥',exact:true}),remember=page.getByRole('checkbox',{name:'记住登录',exact:true});
   await page.getByLabel('机构账号',{exact:true}).waitFor();
   await checkRememberLayout(page,'unified',{ldap:true,providers:['校园统一认证']});
   assert.equal(await sso.getAttribute('aria-selected'),'true');
   await page.getByLabel('机构账号',{exact:true}).fill('fixture-institution');
   await page.getByLabel('密码',{exact:true}).fill('synthetic-institution-only');
   await remember.check();assert.equal(await remember.isChecked(),true);
   failOptions=true;
   // Simulate only the browser visibility notification used by TanStack Query.
   await page.evaluate(()=>{
    const prior=Object.getOwnPropertyDescriptor(document,'visibilityState');
    try{
     Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});window.dispatchEvent(new Event('visibilitychange'));
     Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});window.dispatchEvent(new Event('visibilitychange'));
    }finally{if(prior)Object.defineProperty(document,'visibilityState',prior);else delete document.visibilityState;}
   });
   await page.getByText('暂时无法读取登录方式，请重试。',{exact:true}).first().waitFor({timeout:15000});
   assert.ok(failedReads>=1,'Cached options actually refetched and failed');
   assert.equal(await page.locator('input[name=password]').count(),0,'No implicit local password form on options failure');
   assert.equal(await page.getByLabel('用户名或邮箱',{exact:true}).count(),0);
   assert.equal(await page.getByRole('link',{name:'校园统一认证'}).count(),0);
   await checkRememberLayout(page,'unavailable');assert.equal(await sso.isDisabled(),true);assert.equal(await pass.isDisabled(),true);assert.equal(await remember.isDisabled(),true);assert.equal(await remember.isChecked(),false);
   assert.equal(await local.isEnabled(),true);assert.deepEqual(writes,[]);
   await local.click();await page.getByLabel('用户名或邮箱',{exact:true}).waitFor();
   assert.equal(await local.getAttribute('aria-selected'),'true');assert.equal(await page.getByLabel('密码',{exact:true}).inputValue(),'','Explicit fallback clears prior institutional password');
   await checkRememberLayout(page,'password');assert.equal(await remember.isDisabled(),true);assert.equal(await remember.isChecked(),false);
   assert.deepEqual(writes,[]);assert.deepEqual(unexpected,[]);
  }finally{await context.close();}
 }finally{await browser.close();}
}

(async()=>{
 await run(chromium,'chromium-desktop',{width:1440,height:900});
 await run(chromium,'chromium-mobile',{width:390,height:720},'reduce');
 await run(firefox,'firefox-desktop',{width:1280,height:800},'reduce');
 await run(webkit,'webkit-mobile',{width:360,height:640},'reduce');
 await runLocalPasswordStates();
 await runLoginMethodsLayout();
 await runCachedAuthOptionsFailure();
})().catch(e=>{console.error(e);process.exitCode=1;});
