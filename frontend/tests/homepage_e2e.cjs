'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium,firefox,webkit}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5174';
const out=process.env.SMARTCOURSE_VISUAL_DIR||'.local/ui-visual';
async function run(engine,name,viewport,reducedMotion='no-preference'){
 const browser=await engine.launch({headless:true});
 try{
  const context=await browser.newContext({viewport,reducedMotion});
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  let loginBody=null,authenticated=false,joinPosted=false;
  await page.route('**/api/v1/**',async route=>{
   const req=route.request(),url=new URL(req.url());
   const reply=(status,json)=>route.fulfill({status,json});
   switch(url.pathname){
    case '/api/v1/auth/branding':return reply(200,{});
    case '/api/v1/auth/options':return reply(200,{cas:true,ldap:true,cas_sources:[{id:'test',label:'校园统一认证'}]});
    case '/api/v1/me':return authenticated?reply(200,{user:{id:'student-test',username:'student',display_name:'测试学生',platform_role:'student'}}):reply(401,{error:'未登录'});
    case '/api/v1/classes':return reply(200,{items:[]});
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
  const showcase=page.locator('#showcase');
  const tablist=showcase.getByRole('tablist',{name:'产品体验'});
  const courseTab=tablist.getByRole('tab',{name:/沉浸式课程/});
  await courseTab.scrollIntoViewIfNeeded();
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
  if(reducedMotion==='reduce')assert.equal(await page.locator('.hs-network-pulse').first().evaluate(el=>getComputedStyle(el).animationName),'none');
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
  if(viewport.width<=760)await page.getByRole('button',{name:'打开导航'}).click();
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
