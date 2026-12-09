'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium,firefox,webkit}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5174';
const out=process.env.SMARTCOURSE_VISUAL_DIR||'.local/ui-visual';
async function run(engine,name,viewport,reducedMotion='no-preference'){
 const browser=await engine.launch({headless:true,...(name==='chromium-desktop'?{args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']}: {})});
 try{
  const context=await browser.newContext({viewport,reducedMotion});
  if(name==='chromium-mobile')await context.addInitScript(()=>{const original=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(type,...args){if(type==='webgl'||type==='webgl2'||type==='experimental-webgl')return null;return original.call(this,type,...args);};});
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  let loginBody=null,authenticated=false,joinPosted=false;
  let releaseOptions;
  const optionsGate=new Promise(resolve=>{releaseOptions=resolve;});
  await page.route('**/api/v1/**',async route=>{
   const req=route.request(),url=new URL(req.url());
   const reply=(status,json)=>route.fulfill({status,json});
   switch(url.pathname){
    case '/api/v1/auth/branding':return reply(200,{});
    case '/api/v1/auth/options':await optionsGate;return reply(200,{cas:true,ldap:true,cas_sources:[{id:'test',label:'校园统一认证'}]});
    case '/api/v1/me':return authenticated?reply(200,{user:{id:'student-test',username:'student',display_name:'测试学生',platform_role:'student'}}):reply(401,{error:'未登录'});
    case '/api/v1/classes':return reply(200,{items:[]});
    case '/api/v1/features':return reply(200,{modules:['content','knowledge','discussion','assessments','statistics','insights','evaluation','assistant','teaching','construction','workspace','notifications','integrations','recycle','templates','reports'].map(id=>({id,enabled:true,site_enabled:true,class_enabled:true}))});
    case '/api/v1/auth/ldap':loginBody=req.postDataJSON();if(loginBody.password!=='valid-password')return reply(401,{error:'账号或密码错误'});authenticated=true;return reply(200,{});
    case '/api/v1/join/test-invitation':joinPosted=true;return reply(200,{status:'pending'});
    case '/api/v1/auth/logout':authenticated=false;return reply(200,{});
    case '/api/v1/access-events':return route.fulfill({status:200,contentType:'text/event-stream',body:'event: ready\ndata: {}\n\n'});
    default:return reply(200,{items:[],configured:false,enabled:false});
   }
  });
  await page.goto(origin);
  const hero=page.locator('.landing-hero');
  await hero.waitFor();
  await page.getByText('正在读取登录方式…',{exact:true}).waitFor();
  assert.equal(await page.getByLabel('管理员密钥').count(),0,'No credential field until authentication options arrive');
  releaseOptions();
  await page.getByLabel('机构账号').waitFor({state:'attached'});
  assert.equal(await page.title(),'智慧课程平台');
  assert.ok(await hero.getByRole('heading',{level:1}).isVisible());
  assert.ok(await hero.evaluate(el=>el.getBoundingClientRect().height>=innerHeight-1),'Hero fills the first viewport');
  await page.waitForFunction(()=>[...document.querySelectorAll('.landing-art img')].every(img=>img.complete&&img.naturalWidth===1920));
  assert.equal(await page.locator('.landing-art-layer.is-active').count(),1);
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
  if(reducedMotion==='reduce'){
   assert.ok(await hero.getByRole('button',{name:'播放轮播'}).isVisible());
   assert.equal(await page.locator('.landing-art-layer.is-active img').evaluate(el=>getComputedStyle(el).animationName),'none');
  }else if(name==='chromium-desktop'){
   // The focused carousel remains paused until the user explicitly resumes it.
   const play=hero.getByRole('button',{name:'播放轮播'});await play.click();
   await page.mouse.move(12,12);
   await page.waitForFunction(()=>document.querySelector('.landing-progress')!==null);
   await page.getByRole('heading',{name:'让智慧相伴，让学习更深入。'}).waitFor({timeout:11000});
   await hero.getByRole('button',{name:'暂停轮播'}).click();
   await hero.getByRole('button',{name:'显示智慧课程'}).click();
  }
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No horizontal overflow');
  fs.mkdirSync(out,{recursive:true});
  await page.screenshot({path:path.join(out,'homepage-'+name+'.png'),animations:'disabled'});
  const header=page.locator('.landing-fixed-header');
  await header.getByRole('button',{name:'打开首页目录'}).click();
  const directory=header.getByRole('navigation',{name:'页面章节'});
  await directory.getByRole('link',{name:/课程知识/}).waitFor();
  if(reducedMotion==='reduce')assert.ok(await header.getByRole('button',{name:'开启动态效果'}).isDisabled());
  else{
   await header.getByRole('button',{name:'关闭动态效果'}).click();
   assert.equal(await page.locator('.landing-page').getAttribute('data-motion'),'off');
   assert.equal(await page.evaluate(()=>localStorage.getItem('smartcourse-home-motion')),'off');
   assert.equal(await page.locator('.landing-dust i').first().evaluate(el=>getComputedStyle(el).animationName),'none');
   await header.getByRole('button',{name:'开启动态效果'}).click();
   assert.equal(await page.locator('.landing-page').getAttribute('data-motion'),'on');
  }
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
  if(reducedMotion==='reduce')assert.equal(await page.locator('.hs-network-pulse').first().evaluate(el=>getComputedStyle(el).animationName),'none');
  await knowledge.getByRole('button',{name:'三维知识空间'}).click();
  await scene.waitFor();
  const journey=page.locator('#journey');
  await journey.scrollIntoViewIfNeeded();
  await journey.getByRole('button',{name:'预览实践与评价'}).click();
  await page.waitForFunction(()=>document.querySelector('#journey')?.getAttribute('data-stage')==='2');
  if(name==='chromium-desktop'){
   await page.waitForFunction(()=>{const rect=document.querySelectorAll('.hs-story-step')[2]?.getBoundingClientRect();return rect&&Math.abs(rect.top+rect.height/2-innerHeight/2)<20;});
   await journey.locator('.hs-story-step').nth(3).evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
   await page.waitForFunction(()=>document.querySelector('#journey')?.getAttribute('data-stage')==='3');
  }
  if(reducedMotion==='reduce')assert.equal(await journey.getAttribute('data-scroll-driven'),'false');
  for(const section of ['#showcase','#knowledge','#journey','#experience']){
   await page.locator(section).scrollIntoViewIfNeeded();
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No horizontal overflow in '+section);
   await page.screenshot({path:path.join(out,'homepage-'+name+'-'+section.slice(1)+'.png'),animations:'disabled'});
  }
  await hero.getByRole('link',{name:'进入教学空间'}).click();
  await page.getByRole('heading',{name:'登录教学空间'}).scrollIntoViewIfNeeded();
  await page.getByLabel('机构账号').fill('student');
  await page.getByLabel('密码',{exact:true}).fill('invalid');
  await page.getByRole('button',{name:'进入教学空间'}).click();
  await page.getByText('账号或密码错误',{exact:true}).waitFor();
  assert.deepEqual(loginBody,{username:'student',password:'invalid'});
  await page.getByRole('button',{name:'管理员入口'}).click();
  assert.ok(await page.getByLabel('管理员密钥').isVisible());
  await page.getByRole('button',{name:'使用机构账号登录'}).click();
  await page.goto(origin+'/join/test-invitation');
  await page.getByRole('link',{name:'校园统一认证'}).waitFor();
  const href=new URL(await page.getByRole('link',{name:'校园统一认证'}).getAttribute('href'),origin);
  assert.equal(href.searchParams.get('return_to'),'/join/test-invitation');
  assert.equal(href.searchParams.get('source'),'test');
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
  await page.getByRole('button',{name:'退出登录'}).click();
  await hero.waitFor();
  assert.deepEqual(errors,[]);
  console.log('Homepage passed: '+name);
 }finally{await browser.close();}
}
(async()=>{
 await run(chromium,'chromium-desktop',{width:1440,height:900});
 await run(chromium,'chromium-mobile',{width:390,height:720},'reduce');
 await run(firefox,'firefox-desktop',{width:1280,height:800},'reduce');
 await run(webkit,'webkit-mobile',{width:360,height:640},'reduce');
})().catch(e=>{console.error(e);process.exitCode=1;});
