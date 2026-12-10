'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {createCapture}=require('./visual_capture.cjs');
const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5174';
const sql=statement=>execFileSync('psql',[process.env.DATABASE_URL,'-v','ON_ERROR_STOP=1','-Atq','-c',statement],{encoding:'utf8'}).trim();
const capture=createCapture('branding');
let checks=0;
const check=(value,message)=>{assert.ok(value,message);checks++;console.log('[branding] '+message);};
const roles=['admin','teacher','student'];
const users=Object.fromEntries(roles.map(role=>[role,randomUUID()]));
const sessions=Object.fromEntries(roles.map(role=>[role,randomUUID()]));
const config={
 SITE_NAME:'示范大学智慧教学与实践平台',SITE_SHORT_NAME:'示范大学',SITE_BROWSER_TITLE:'示范大学 · 在线教学门户',SITE_DESCRIPTION:'面向全校师生的数字化教学服务。',
 SITE_LOGIN_TITLE:'探索知识\n启迪未来',SITE_LOGIN_DESCRIPTION:'课程、实践和交流汇聚于此。',SITE_LOGIN_BADGE:'求知 · 实践 · 创新',SITE_LOGIN_FORM_TITLE:'登录示范大学教学平台',SITE_LOGIN_FORM_DESCRIPTION:'请使用学校统一账号登录。',SITE_LOGIN_BUTTON:'进入平台',
 SITE_HOME_TITLE:'我的学习与教学',SITE_HOME_EYEBROW:'学习与实践',SITE_HOME_DESCRIPTION:'探索课程，开展教学与实践。',
 SITE_WORKSPACE_LABEL:'教学门户',SITE_WORKSPACE_TAGLINE:'教学相长',SITE_FOOTER:'© 示范大学 教学服务中心',
 SITE_LANDING_SLIDE_1_TITLE:'示范大学课程\n开启新旅程',SITE_LANDING_SLIDE_1_DESCRIPTION:'可配置的公开首页介绍。',SITE_LANDING_SLIDE_2_TITLE:'示范大学 AI\n智能学习',SITE_LANDING_FEATURES_TITLE:'平台教学能力\n覆盖教学过程',SITE_LANDING_FEATURE_1_TITLE:'示范大学课程资料',SITE_LANDING_EXPERIENCE_TITLE:'面向师生的教学场景',SITE_LANDING_EXPERIENCE_CHIP:'示范大学教学空间',SITE_LANDING_STUDENT_TITLE:'学生学习服务',SITE_API_TITLE:'示范大学教学 API',SITE_API_DESCRIPTION:'教学应用开放接口。',SITE_MCP_NAME:'Example University MCP',SITE_MCP_DESCRIPTION:'示范大学 AI 接入服务。'
};
async function api(role,path,method='GET',body,expected=200,token){
 const response=await fetch(origin+'/api/v1'+path,{method,headers:{...(role?{cookie:'smartcourse_session='+sessions[role]}:{}),...(token?{authorization:'Bearer '+token}:{}),origin,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 const content=await response.text();
 assert.equal(response.status,expected,method+' '+path+' '+content.slice(0,300));checks++;return content?JSON.parse(content):null;
}
async function tab(page,label){
 if(page.viewportSize().width>760)await page.getByRole('tab',{name:label,exact:true}).click();
 else await page.getByLabel(label==='运行配置'?'系统管理页面':'运行配置分类',{exact:true}).selectOption({label});
}
async function snap(page,name,width,height){
 await page.setViewportSize({width,height});await page.evaluate(()=>window.scrollTo(0,0));
 await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
 const w=await page.evaluate(()=>({doc:document.documentElement.scrollWidth,viewport:innerWidth}));
 check(w.doc<=w.viewport+1,name+' no horizontal overflow');await capture(page,name);
 if(process.env.SMARTCOURSE_VISUAL_DIR&&['settings-saved-desktop','settings-mobile','settings-section-4-desktop','login-desktop','login-mobile','login-long-narrow','teacher-desktop','teacher-navigation'].includes(name)){
  const jpeg=(await page.screenshot({type:'jpeg',quality:76,animations:'disabled'})).toString('base64');
  const chunks=jpeg.match(/.{1,12000}/g)||[];
  chunks.forEach((chunk,i)=>console.log(`MOOC_VISUAL branding-${name} ${i+1}/${chunks.length} ${chunk}`));
 }
}
async function context(browser,role){
 const ctx=await browser.newContext({viewport:{width:1440,height:900}});
 if(role)await ctx.addCookies([{name:'smartcourse_session',value:sessions[role],url:origin,httpOnly:true,sameSite:'Lax'}]);
 return ctx;
}
async function main(){
 const before=sql("SELECT value::text FROM system_settings WHERE key='runtime'");
 let browser,tokenId;
 sql('BEGIN; INSERT INTO users(id,username,display_name,platform_role) VALUES '+roles.map(r=>"('"+users[r]+"','branding-"+users[r]+"','品牌测试"+r+"','"+r+"')").join(',')+'; INSERT INTO sessions(token,user_id,expires_at) VALUES '+roles.map(r=>"('"+sessions[r]+"','"+users[r]+"',now()+interval '1 day')").join(',')+'; COMMIT;');
 try{
  const initial=await api(null,'/auth/branding');
  check(Object.keys(initial).length===25&&Object.keys(initial.landing).length===40&&!JSON.stringify(initial).includes('PASSWORD'),'public branding contains only presentation fields');
  await api(null,'/admin/runtime-settings','PATCH',{values:{SITE_NAME:'No'}},401);
  for(const role of ['teacher','student'])await api(role,'/admin/runtime-settings','PATCH',{values:{SITE_NAME:'No'}},403);
  for(const values of [{SITE_NAME:' '},{SITE_NAME:'a'.repeat(81)},{SITE_NAME:'bad\u0000value'},{SITE_LOGO:'https://example.invalid/logo.png'},{SITE_LOGO:'data:image/svg+xml;base64,PHN2Zz4='},{SITE_FAVICON:'data:image/png;base64,AAAA'}]){
   await api('admin','/admin/runtime-settings','PATCH',{values},400);
  }
  browser=await chromium.launch({headless:true});
  const ctx=await context(browser,'admin'),page=await ctx.newPage();
  page.setDefaultTimeout(30000);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin);await page.getByRole('button',{name:'系统管理',exact:true}).click();await tab(page,'运行配置');await tab(page,'站点与品牌');
  await page.locator('#runtime-SITE_NAME').waitFor();
  await snap(page,'settings-default-desktop',1440,900);
  const sections=[
   ['站点标识',['SITE_NAME','SITE_SHORT_NAME','SITE_BROWSER_TITLE','SITE_DESCRIPTION']],
   ['登录页面',['SITE_LOGIN_TITLE','SITE_LOGIN_DESCRIPTION','SITE_LOGIN_BADGE','SITE_LOGIN_FORM_TITLE','SITE_LOGIN_FORM_DESCRIPTION','SITE_LOGIN_BUTTON']],
   ['教学工作区',['SITE_HOME_TITLE','SITE_HOME_EYEBROW','SITE_HOME_DESCRIPTION','SITE_WORKSPACE_LABEL','SITE_WORKSPACE_TAGLINE','SITE_FOOTER']],
   ['外部接入',['SITE_API_TITLE','SITE_API_DESCRIPTION','SITE_MCP_NAME','SITE_MCP_DESCRIPTION']],
   ['公开首页轮播',['SITE_LANDING_SLIDE_1_TITLE','SITE_LANDING_SLIDE_1_DESCRIPTION','SITE_LANDING_SLIDE_2_TITLE']],
   ['公开首页平台介绍',['SITE_LANDING_FEATURES_TITLE','SITE_LANDING_FEATURE_1_TITLE']],
   ['公开首页教学场景',['SITE_LANDING_EXPERIENCE_TITLE','SITE_LANDING_EXPERIENCE_CHIP','SITE_LANDING_STUDENT_TITLE']]
  ];
  for(const [section,keys] of sections){
   await page.getByRole('group',{name:'站点与品牌分类'}).getByRole('button',{name:section,exact:true}).click();
   for(const key of keys)await page.locator('#runtime-'+key).fill(config[key]);
  }
  await page.getByRole('group',{name:'站点与品牌分类'}).getByRole('button',{name:'站点标识',exact:true}).click();
  check(await page.locator('#runtime-SITE_NAME').inputValue()===config.SITE_NAME,'brand drafts survive section changes');
  const images=await page.evaluate(()=>{
   const canvas=document.createElement('canvas');canvas.width=180;canvas.height=90;let ctx=canvas.getContext('2d');ctx.fillStyle='#174c79';ctx.fillRect(0,0,180,90);ctx.fillStyle='#e4bd63';ctx.fillRect(20,20,140,50);const logo=canvas.toDataURL('image/png');
   canvas.width=64;canvas.height=64;ctx=canvas.getContext('2d');ctx.fillStyle='#174c79';ctx.fillRect(0,0,64,64);ctx.fillStyle='#e4bd63';ctx.fillRect(12,12,40,40);return {logo,icon:canvas.toDataURL('image/webp',1)};
  });
  await page.locator('#runtime-SITE_LOGO').setInputFiles({name:'logo.png',mimeType:'image/png',buffer:Buffer.from(images.logo.split(',')[1],'base64')});
  await page.getByAltText('站点 Logo预览',{exact:true}).waitFor();
  await page.locator('#runtime-SITE_FAVICON').setInputFiles({name:'favicon.webp',mimeType:'image/webp',buffer:Buffer.from(images.icon.split(',')[1],'base64')});
  await page.getByAltText('浏览器标签页图标预览',{exact:true}).waitFor();
  const saveResponse=page.waitForResponse(r=>r.request().method()==='PATCH'&&new URL(r.url()).pathname==='/api/v1/admin/runtime-settings');
  await page.getByRole('button',{name:'保存运行配置',exact:true}).click();
  const saved=await saveResponse;
  assert.equal(saved.status(),200,'Save AVIF branding: '+(await saved.text()).slice(0,300));
  await page.getByText('运行配置已保存。',{exact:true}).waitFor();
  await page.waitForFunction(title=>document.title===title,config.SITE_BROWSER_TITLE);
  check(await page.locator('.desktop-brand').innerText()===config.SITE_NAME,'saved site name updates current desktop');
  const publicData=await api(null,'/auth/branding');
  check(publicData.name===config.SITE_NAME&&publicData.home_title===config.SITE_HOME_TITLE&&publicData.footer===config.SITE_FOOTER,'public branding reflects saved values');
  check(publicData.logo_url.startsWith('/api/v1/auth/branding/logo?v=')&&publicData.favicon_url.startsWith('/api/v1/auth/branding/favicon?v='),'public image URLs are same-origin and versioned');
  check(publicData.logo_mime_type==='image/avif'&&publicData.favicon_mime_type==='image/avif','public image media types reflect the saved format');
  for(const path of [publicData.logo_url,publicData.favicon_url]){
   const res=await fetch(origin+path);check(res.ok&&res.headers.get('content-type')==='image/avif'&&res.headers.get('x-content-type-options')==='nosniff','safe public AVIF response');
   const bytes=Buffer.from(await res.arrayBuffer());check(bytes.subarray(4,12).toString()==='ftypavif','public asset contains AVIF bytes');
  }
  await api(null,'/auth/branding/secret','GET',undefined,404);
  await snap(page,'settings-saved-desktop',1440,900);
  await snap(page,'settings-mobile',390,844);
  await snap(page,'settings-narrow',320,720);
  for(const [section] of sections.slice(1)){
   await page.getByRole('group',{name:'站点与品牌分类'}).getByRole('button',{name:section,exact:true}).click();
   const suffix=sections.findIndex(s=>s[0]===section);
   await snap(page,'settings-section-'+suffix+'-desktop',1440,900);
   await snap(page,'settings-section-'+suffix+'-mobile',390,844);
  }
  const guest=await context(browser),login=await guest.newPage();await login.emulateMedia({reducedMotion:'reduce'});
  await login.goto(origin);await login.locator('.landing-hero').waitFor();
  check(await login.title()===config.SITE_BROWSER_TITLE,'guest browser title');
  check(await login.locator('meta[name="description"]').getAttribute('content')===config.SITE_DESCRIPTION,'guest page description');
  check((await login.locator('link[rel="icon"]').getAttribute('href')).includes(publicData.favicon_url),'guest favicon');
  await login.waitForFunction(()=>{const img=document.querySelector('.site-logo');return img?.complete&&img.naturalWidth>0;});
  check(await login.locator('.landing-header .site-logo').evaluate(img=>img.complete&&img.naturalWidth>0),'guest logo renders');
  check(await login.locator('.landing-header .site-brand-name').innerText()===config.SITE_NAME,'public homepage brand name');
  check(await login.locator('.hs-window-name').innerText()===config.SITE_NAME,'product showcase uses configured site name');
  check(await login.locator('.hs-role-hub').innerText()===config.SITE_LANDING_EXPERIENCE_CHIP,'role artwork uses configured tagline');
  check(await login.locator('.landing-footer .site-brand-name').innerText()===config.SITE_NAME,'public footer brand name');
  check(await login.getByRole('heading',{name:'示范大学课程开启新旅程'}).count()===1,'public hero configurable title');
  check(await login.getByText(config.SITE_LANDING_SLIDE_1_DESCRIPTION,{exact:true}).count()===1,'public hero configurable introduction');
  await login.getByRole('button',{name:'下一张',exact:true}).click();
  await login.getByRole('heading',{name:'示范大学 AI智能学习'}).waitFor();
  await login.getByRole('button',{name:'上一张',exact:true}).click();
  check(await login.getByRole('heading',{name:'平台教学能力覆盖教学过程'}).count()===1,'public features configurable title');
  check(await login.getByRole('heading',{name:'示范大学课程资料'}).count()===1,'public feature configurable name');
  check(await login.getByRole('heading',{name:'面向师生的教学场景'}).count()===1,'public experience configurable title');
  check(await login.getByRole('heading',{name:'学生学习服务'}).count()===1,'public role configurable title');
  check(await login.locator('.site-footer').innerText()===config.SITE_FOOTER,'guest footer');
  for(const width of [1440,390,320]){
   await login.setViewportSize({width,height:900});
   await login.locator('#showcase').scrollIntoViewIfNeeded();
   check(await login.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'branded showcase fits '+width);
   await capture(login,'showcase-'+width);
   await login.locator('#experience').scrollIntoViewIfNeeded();
   check(await login.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'branded experience fits '+width);
   await capture(login,'experience-'+width);
  }
  await login.locator('.landing-header-login').click();
  await login.waitForURL(origin+'/login');
  await login.getByRole('heading',{name:config.SITE_LOGIN_FORM_TITLE,exact:true}).waitFor();
  await login.setViewportSize({width:1440,height:900});
  check(await login.getByRole('heading',{name:'探索知识 启迪未来'}).isVisible(),'guest login title');
  check(await login.getByText(config.SITE_LOGIN_BADGE,{exact:true}).isVisible(),'guest tagline');
  await login.getByRole('button',{name:config.SITE_LOGIN_BUTTON,exact:true}).waitFor();
  check(await login.locator('.site-footer').innerText()===config.SITE_FOOTER,'sign-in footer');
  await login.locator('.login-brand .site-logo').waitFor();
  check(await login.locator('.login-brand .site-logo').getAttribute('src')===publicData.logo_url,'configured sign-in logo');
  await snap(login,'login-desktop',1440,900);await snap(login,'login-mobile',390,844);await snap(login,'login-narrow',320,720);
  check(!await login.locator('.login-promo').isVisible(),'promotional panel is hidden on narrow screens');
  await login.locator('#login').scrollIntoViewIfNeeded();await capture(login,'login-form-narrow');
  for(const role of ['teacher','student']){
   const user=await context(browser,role),p=await user.newPage();await p.goto(origin);
   await p.getByRole('heading',{name:config.SITE_HOME_TITLE,exact:true}).waitFor();
   check(await p.locator('.desktop-brand').innerText()===config.SITE_NAME,role+' desktop branding');
   check(await p.getByText(config.SITE_HOME_DESCRIPTION,{exact:true}).isVisible(),role+' homepage description');
   check(await p.locator('.site-footer').innerText()===config.SITE_FOOTER,role+' footer');
   await snap(p,role+'-desktop',1440,900);
   await snap(p,role+'-mobile',390,844);
   check(await p.locator('.mobile-topbar .site-brand-name').innerText()===config.SITE_SHORT_NAME,role+' mobile short name');
   await p.getByRole('button',{name:'打开导航',exact:true}).click();
   check(await p.locator('.mobile-nav-heading .site-brand-name').innerText()===config.SITE_NAME,role+' mobile drawer name');
   await snap(p,role+'-navigation',320,720);
   await user.close();
  }
  const key=await api('admin','/integrations/tokens','POST',{name:'branding verification',days:1},201);tokenId=key.id;
  const openapi=await api(null,'/openapi.json','GET',undefined,200,key.token);
  check(openapi.info.title===config.SITE_API_TITLE&&openapi.info.description.startsWith(config.SITE_API_DESCRIPTION),'OpenAPI title and description');
  check(openapi.info['x-logo'].url.endsWith(publicData.logo_url),'OpenAPI logo');
  const mcp=await api(null,'/mcp','POST',{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'branding-test',version:'1'}}},200,key.token);
  check(mcp.result.serverInfo.name===config.SITE_MCP_NAME&&mcp.result.serverInfo.description===config.SITE_MCP_DESCRIPTION,'MCP server identity');
  check(mcp.result.instructions.includes(config.SITE_MCP_DESCRIPTION)&&mcp.result.serverInfo.icons[0].src.endsWith(publicData.logo_url)&&mcp.result.serverInfo.icons[0].mimeType==='image/avif','MCP instructions and logo');
  // Verify long names and untrusted text are rendered as text, without changing navigation geometry.
  await api('admin','/admin/runtime-settings','PATCH',{values:{SITE_NAME:'大学'.repeat(40),SITE_SHORT_NAME:'教学服务'.repeat(10),SITE_LOGIN_TITLE:'<script>alert(1)</script>',SITE_LOGIN_DESCRIPTION:'介绍'.repeat(300)}});
  await login.setViewportSize({width:1440,height:900});
  await login.reload();await login.getByRole('heading',{name:'<script>alert(1)</script>',exact:true}).waitFor();
  check(await login.locator('.site-login-title script').count()===0,'branding content is rendered as text');await snap(login,'login-long-narrow',320,720);
  check(await login.getByText('查看站点介绍',{exact:true}).isVisible(),'long mobile description can be expanded');
  await login.getByText('查看站点介绍',{exact:true}).click();
  check(await login.locator('.site-description-mobile[open] .site-description').innerText()==='介绍'.repeat(300),'complete mobile description remains accessible');
  const runtimeUrl=page.url();
  await page.reload();
  await page.getByLabel('系统管理页面',{exact:true}).waitFor();
  check(page.url()===runtimeUrl&&new URL(runtimeUrl).searchParams.get('section')==='runtime'&&await page.getByLabel('系统管理页面',{exact:true}).locator('option:checked').innerText()==='运行配置','runtime settings route survives reload');
  await page.getByRole('button',{name:'打开导航',exact:true}).click();
  await page.getByRole('button',{name:config.SITE_HOME_TITLE,exact:true}).click();
  await page.getByRole('heading',{name:config.SITE_HOME_TITLE,exact:true}).waitFor();
  check(new URL(page.url()).search===''&&await page.locator('.mobile-topbar .site-brand-name').innerText()==='教学服务'.repeat(10),'workspace navigation displays the updated branding');
  await snap(page,'workspace-long-narrow',320,720);
  await api('admin','/admin/runtime-settings','PATCH',{reset:[...Object.keys(config),'SITE_LOGO','SITE_FAVICON']});
  const restored=await api(null,'/auth/branding');check(restored.name===initial.name&&restored.logo_url===initial.logo_url&&restored.favicon_url===initial.favicon_url,'restoration returns deployment defaults');
  check(errors.length===0,'no browser runtime errors');console.log('BRANDING_CHECKS:'+checks);
 }finally{
  if(browser)await browser.close();
  if(tokenId)sql("DELETE FROM integration_tokens WHERE id='"+tokenId+"'");
  if(before)sql("UPDATE system_settings SET value='"+before.replaceAll("'","''")+"'::jsonb WHERE key='runtime'");else sql("DELETE FROM system_settings WHERE key='runtime'");
  sql("DELETE FROM sessions WHERE user_id IN ("+roles.map(r=>"'"+users[r]+"'").join(',')+")");
 }
}
main().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
