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
 SITE_LOGIN_TITLE:'探索知识\n启迪未来',SITE_LOGIN_DESCRIPTION:'课程、实践和交流汇聚于此。',SITE_LOGIN_BADGE:'求知 · 实践 · 创新',SITE_LOGIN_FORM_TITLE:'登录示范大学教学平台',SITE_LOGIN_FORM_DESCRIPTION:'请使用学校统一账号登录。',SITE_LOGIN_BUTTON:'进入平台',SITE_LOGIN_ACCENT_COLOR:'#b5e0f5',SITE_LOGIN_BACKGROUND_COLOR:'#17283b',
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
async function brandingSection(page,section,field){
 const label='站点与品牌分类';
 const editor=page.locator('#runtime-'+field);
 if(page.viewportSize().width>760){
  const button=page.getByRole('group',{name:label,exact:true}).getByRole('button',{name:section,exact:true});
  await button.click();
  await editor.waitFor({state:'visible'});
  assert.equal(await button.getAttribute('aria-pressed'),'true',section+' desktop choice is selected');
 }else{
  const select=page.getByRole('combobox',{name:label,exact:true});
  await select.selectOption({label:section});
  await editor.waitFor({state:'visible'});
  assert.equal((await select.locator('option:checked').textContent()).trim(),section,section+' mobile choice is selected');
 }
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
async function chooseBrandFile(page,picker,file,accept){
 const input=picker.locator('input[type="file"]');
 check(await input.getAttribute('accept')===accept,'brand picker preserves accept');
 check(await input.isHidden(),'brand picker uses hidden native input');
 const opened=page.waitForEvent('filechooser');
 await picker.locator('.upload-picker-button').click();
 await (await opened).setFiles(file);
 check(await input.inputValue()==='','brand picker clears native selection for retry');
}
async function captureBrandPicker(page,picker,name,width,height){
 await page.setViewportSize({width,height});
 await picker.scrollIntoViewIfNeeded();
 if(await picker.evaluate(el=>el.classList.contains('upload-picker-compact'))){
  const label=await picker.locator('input[type="file"]').getAttribute('aria-label');
  check(!!label&&await picker.getByRole('button',{name:'选择'+label,exact:true}).count()===1,name+' exposes a contextual native chooser button');
 }
 await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
 const geometry=await picker.evaluate(el=>{const b=el.getBoundingClientRect(),button=el.querySelector('.upload-picker-button').getBoundingClientRect();return {width:button.width,height:button.height,fits:button.left>=b.left-1&&button.right<=b.right+1,overflow:document.documentElement.scrollWidth-innerWidth};});
 check(geometry.width>=44&&geometry.height>=44&&geometry.fits&&geometry.overflow<=1,name+' accessible picker and no overflow');
 await capture(page,name);
}
async function checkColorControls(page){
 const rows=await page.locator('.branding-grid .sso-color-field').evaluateAll(fields=>fields.map(field=>{
  const bounds=field.getBoundingClientRect();
  const picker=field.querySelector('input[type="color"]').getBoundingClientRect();
  const text=field.querySelector('input[type="text"]').getBoundingClientRect();
  const button=field.querySelector('button').getBoundingClientRect();
  return Math.abs(picker.width-42)<=1&&text.width>0&&[text,picker,button].every(rect=>rect.left>=bounds.left-1&&rect.right<=bounds.right+1);
 }));
 check(rows.length===2&&rows.every(Boolean),'login color controls fit '+page.viewportSize().width);
}
async function context(browser,role){
 const ctx=await browser.newContext({viewport:{width:1440,height:900}});
 if(role)await ctx.addCookies([{name:'smartcourse_session',value:sessions[role],url:origin,httpOnly:true,sameSite:'Lax'}]);
 return ctx;
}
async function main(){
 const before=sql("SELECT value::text FROM system_settings WHERE key='runtime'");
 let browser,tokenId;const appearanceProviders=[];
 sql('BEGIN; INSERT INTO users(id,username,display_name,platform_role) VALUES '+roles.map(r=>"('"+users[r]+"','branding-"+users[r]+"','品牌测试"+r+"','"+r+"')").join(',')+'; INSERT INTO sessions(token,user_id,expires_at) VALUES '+roles.map(r=>"('"+sessions[r]+"','"+users[r]+"',now()+interval '1 day')").join(',')+'; COMMIT;');
 try{
  const initial=await api(null,'/auth/branding');
  check(Object.keys(initial).length===28&&Object.keys(initial).filter(key=>key!=='avatar_policy').length===27&&initial.avatar_policy==='off'&&Object.keys(initial.landing).length===40&&!JSON.stringify(initial).includes('PASSWORD'),'public branding contains only presentation fields');
  await api(null,'/admin/runtime-settings','PATCH',{values:{SITE_NAME:'No'}},401);
  for(const role of ['teacher','student'])await api(role,'/admin/runtime-settings','PATCH',{values:{SITE_NAME:'No'}},403);
  for(const values of [{SITE_NAME:' '},{SITE_NAME:'a'.repeat(81)},{SITE_NAME:'bad\u0000value'},{SITE_LOGO:'https://example.invalid/logo.png'},{SITE_LOGO:'data:image/svg+xml;base64,PHN2Zz4='},{SITE_FAVICON:'data:image/png;base64,AAAA'}]){
   await api('admin','/admin/runtime-settings','PATCH',{values},400);
  }
  for(const values of [
   {SITE_LOGIN_ACCENT_COLOR:'invalid'},
   {SITE_LOGIN_BACKGROUND_COLOR:'#ffffff'},
   {SITE_SSO_APPEARANCES_JSON:JSON.stringify({'cas:default':{foreground:'#164844'}})},
   {SITE_SSO_APPEARANCES_JSON:JSON.stringify({'cas:default':{logo:'data:image/svg+xml;base64,PHN2Zz4='}})}
  ])await api('admin','/admin/runtime-settings','PATCH',{values},400);
  const casFixtures=[{id:'brand-school',label:'校园 CAS',url:'https://cas.example.invalid',enabled:true},{id:'brand-disabled',label:'停用 CAS',url:'https://disabled.example.invalid',enabled:false}];
  await api('admin','/admin/runtime-settings','PATCH',{values:{CAS_SOURCES_JSON:JSON.stringify(casFixtures),SITE_SSO_APPEARANCES_JSON:'{}'}});
  for(const protocol of ['oidc','oauth2','saml']){
   const settings=protocol==='oauth2'?{authorization_endpoint:'https://oauth.example.invalid/authorize',token_endpoint:'https://oauth.example.invalid/token',userinfo_endpoint:'https://oauth.example.invalid/userinfo',subject_field:'id',username_field:'name',client_id:'appearance-test',client_secret:'appearance-fixture-secret'}:{issuer:'https://issuer.example.invalid',client_id:'appearance-test',client_secret:'appearance-fixture-secret',...(protocol==='saml'?{idp_hint:'school'}:{})};
   const provider=await api('admin','/admin/identity-providers','POST',{protocol,label:'Appearance '+protocol,settings});appearanceProviders.push(provider.id);
   await api('admin','/admin/identity-providers/'+provider.id,'PATCH',{enabled:protocol!=='saml'});
  }
  const revision=sql("SELECT value->>'_identity_revision' FROM system_settings WHERE key='runtime'");
  browser=await chromium.launch({headless:true});
  const ctx=await context(browser,'admin'),page=await ctx.newPage();
  page.setDefaultTimeout(30000);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin);await page.getByRole('button',{name:'系统管理',exact:true}).click();await tab(page,'运行配置');await tab(page,'站点与品牌');
  await page.locator('#runtime-SITE_NAME').waitFor();
  await snap(page,'settings-default-desktop',1440,900);
  await brandingSection(page,'教学工作区','SITE_AVATAR_POLICY');
  const avatarPolicy=page.getByLabel('头像策略',{exact:true});
  check(await avatarPolicy.inputValue()==='off','default avatar policy makes no request');
  await avatarPolicy.selectOption('recommend');
  await page.getByRole('button',{name:'保存运行配置',exact:true}).click();
  await page.getByText('运行配置已保存。',{exact:true}).waitFor();
  check((await api(null,'/auth/branding')).avatar_policy==='recommend','recommended avatar policy is persisted and publicly provided');
  await page.getByRole('dialog',{name:'裁剪头像',exact:true}).getByRole('button',{name:'稍后设置'}).click();
  await api('admin','/admin/runtime-settings','PATCH',{reset:['SITE_AVATAR_POLICY']});
  check((await api(null,'/auth/branding')).avatar_policy==='off','restoring avatar policy returns default');
  await page.reload();
  await tab(page,'站点与品牌');
  await page.locator('#runtime-SITE_NAME').waitFor();
  const sections=[
   ['站点标识',['SITE_NAME','SITE_SHORT_NAME','SITE_BROWSER_TITLE','SITE_DESCRIPTION']],
   ['登录页面',['SITE_LOGIN_TITLE','SITE_LOGIN_DESCRIPTION','SITE_LOGIN_BADGE','SITE_LOGIN_FORM_TITLE','SITE_LOGIN_FORM_DESCRIPTION','SITE_LOGIN_BUTTON','SITE_LOGIN_ACCENT_COLOR','SITE_LOGIN_BACKGROUND_COLOR']],
   ['教学工作区',['SITE_HOME_TITLE','SITE_HOME_EYEBROW','SITE_HOME_DESCRIPTION','SITE_WORKSPACE_LABEL','SITE_WORKSPACE_TAGLINE','SITE_FOOTER']],
   ['外部接入',['SITE_API_TITLE','SITE_API_DESCRIPTION','SITE_MCP_NAME','SITE_MCP_DESCRIPTION']],
   ['公开首页轮播',['SITE_LANDING_SLIDE_1_TITLE','SITE_LANDING_SLIDE_1_DESCRIPTION','SITE_LANDING_SLIDE_2_TITLE']],
   ['公开首页平台介绍',['SITE_LANDING_FEATURES_TITLE','SITE_LANDING_FEATURE_1_TITLE']],
   ['公开首页教学场景',['SITE_LANDING_EXPERIENCE_TITLE','SITE_LANDING_EXPERIENCE_CHIP','SITE_LANDING_STUDENT_TITLE']]
  ];
  for(const [section,keys] of sections){
   await brandingSection(page,section,keys[0]);
   for(const key of keys)await page.locator('#runtime-'+key).fill(config[key]);
  }
  await brandingSection(page,'站点标识','SITE_NAME');
  check(await page.locator('#runtime-SITE_NAME').inputValue()===config.SITE_NAME,'brand drafts survive section changes');
  const images=await page.evaluate(()=>{
   const canvas=document.createElement('canvas');canvas.width=180;canvas.height=90;let ctx=canvas.getContext('2d');ctx.fillStyle='#174c79';ctx.fillRect(0,0,180,90);ctx.fillStyle='#e4bd63';ctx.fillRect(20,20,140,50);const logo=canvas.toDataURL('image/png');
   canvas.width=64;canvas.height=64;ctx=canvas.getContext('2d');ctx.fillStyle='#174c79';ctx.fillRect(0,0,64,64);ctx.fillStyle='#e4bd63';ctx.fillRect(12,12,40,40);return {logo,icon:canvas.toDataURL('image/webp',1)};
  });
  const siteLogoPicker=page.locator('.runtime-setting').filter({has:page.locator('#runtime-SITE_LOGO')}).locator('.upload-picker');
  const faviconPicker=page.locator('.runtime-setting').filter({has:page.locator('#runtime-SITE_FAVICON')}).locator('.upload-picker');
  await chooseBrandFile(page,siteLogoPicker,{name:'not-image.txt',mimeType:'text/plain',buffer:Buffer.from('synthetic fixture')},'image/*');
  await page.getByText('请选择图片文件。',{exact:true}).waitFor();
  await chooseBrandFile(page,siteLogoPicker,{name:'logo.png',mimeType:'image/png',buffer:Buffer.from(images.logo.split(',')[1],'base64')},'image/*');
  await page.getByAltText('站点 Logo预览',{exact:true}).waitFor();
  await chooseBrandFile(page,faviconPicker,{name:'favicon.webp',mimeType:'image/webp',buffer:Buffer.from(images.icon.split(',')[1],'base64')},'image/*');
  await page.getByAltText('浏览器标签页图标预览',{exact:true}).waitFor();
  for(const [device,width,height] of [['desktop',1440,900],['mobile',390,844],['narrow',320,720]]){
   await captureBrandPicker(page,siteLogoPicker,'site-logo-picker-'+device,width,height);
   await captureBrandPicker(page,faviconPicker,'favicon-picker-'+device,width,height);
  }
  await page.setViewportSize({width:1440,height:900});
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
  await tab(page,'身份认证');
  await page.getByRole('button',{name:'登录按钮外观',exact:true}).click();
  const appearance=page.getByRole('region',{name:'单点登录按钮外观'});
  await appearance.getByLabel('认证源',{exact:true}).selectOption('cas:brand-school');
  await appearance.getByLabel('按钮显示名称',{exact:true}).fill('示范大学 CAS 登录');
  await appearance.getByLabel('按钮背景颜色',{exact:true}).fill('#005539');
  await appearance.getByLabel('按钮文字颜色',{exact:true}).fill('#ffffff');
  const ssoLogoPicker=appearance.locator('.upload-picker');
  const ssoInput=ssoLogoPicker.locator('input[type=file]'),ssoButton=ssoLogoPicker.getByRole('button',{name:'选择 Logo',exact:true});
  async function chooseSsoLogo(payload){
   check(await ssoInput.getAttribute('accept')==='image/*,.svg'&&await ssoInput.isHidden(),'institution logo preserves native selection policy');
   await page.bringToFront();await ssoButton.waitFor({state:'visible'});await ssoButton.focus();
   await page.waitForFunction(el=>document.hasFocus()&&document.activeElement===el&&!el.disabled,await ssoButton.elementHandle());
   const opened=page.waitForEvent('filechooser');await ssoButton.press('Enter');const native=await opened;
   assert.equal(await native.element().evaluate((el,expected)=>el===expected,await ssoInput.elementHandle()),true,'native chooser belongs to institution logo input');
   await native.setFiles(payload);
   check(await ssoInput.inputValue()==='','institution logo clears native selection for retry');
   await page.waitForFunction(()=>!document.querySelector('.sso-appearance-editor .upload-picker-button')?.disabled,{},{timeout:60000});
   check(await ssoButton.evaluate(el=>document.activeElement===el),'institution logo reading retains picker keyboard focus');
  }
  await chooseSsoLogo({name:'oversized-logo.png',mimeType:'image/png',buffer:Buffer.alloc(10*1024*1024+1)});
  await appearance.getByText('请选择不超过 10 MiB 的图片文件。',{exact:true}).waitFor();
  const syntheticLogo={name:'logo.svg',mimeType:'image/svg+xml',buffer:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="180" height="90" viewBox="0 0 180 90"><rect width="180" height="90" fill="#ffffff"/><circle cx="90" cy="45" r="30" fill="#005539"/></svg>')};
  await chooseSsoLogo(syntheticLogo);
  const logoPreview=appearance.locator('.login-provider-mark img');await logoPreview.waitFor({timeout:60000});
  const beforeSelection=await logoPreview.getAttribute('src');await ssoInput.setInputFiles([]);
  check(await logoPreview.getAttribute('src')===beforeSelection,'cancelling institution logo selection preserves preview');
  await chooseSsoLogo(syntheticLogo);await logoPreview.waitFor({timeout:60000});
  const squareLogo={name:'square-logo.svg',mimeType:'image/svg+xml',buffer:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="#005539"/></svg>')};
  async function assertLogoBounds(){
   check(await logoPreview.evaluate(img=>{const r=img.getBoundingClientRect(),m=img.parentElement.getBoundingClientRect();return r.width>0&&r.height>0&&r.left>=m.left-1&&r.right<=m.right+1&&r.top>=m.top-1&&r.bottom<=m.bottom+1&&getComputedStyle(img).objectFit==='contain';}),'institution logo fits preview mark with contain sizing');
  }
  for(const [device,width,height] of [['desktop',1440,900],['mobile',390,844],['narrow',320,720]]){
   await page.setViewportSize({width,height});
   await chooseSsoLogo(squareLogo);await assertLogoBounds();
   await chooseSsoLogo(syntheticLogo);await assertLogoBounds();
   await captureBrandPicker(page,ssoLogoPicker,'sso-logo-picker-'+device,width,height);
  }
  await page.setViewportSize({width:1440,height:900});
  check(await appearance.locator('.login-provider-custom').evaluate(el=>getComputedStyle(el).backgroundColor)==='rgb(0, 85, 57)','CAS button preview uses configured color');
  await appearance.getByLabel('认证源',{exact:true}).selectOption('cas:brand-disabled');
  await appearance.getByLabel('按钮显示名称',{exact:true}).fill('停用源外观');
  for(let i=0;i<appearanceProviders.length;i++){
   await appearance.getByLabel('认证源',{exact:true}).selectOption('federation:'+appearanceProviders[i]);
   await appearance.getByLabel('按钮显示名称',{exact:true}).fill('示范大学 '+['OIDC','OAuth 2.0','SAML'][i]);
   await appearance.getByLabel('按钮背景颜色',{exact:true}).fill('#17365d');
   await appearance.getByLabel('按钮文字颜色',{exact:true}).fill('#ffffff');
  }
  const appearanceResponse=page.waitForResponse(r=>r.request().method()==='PATCH'&&new URL(r.url()).pathname==='/api/v1/admin/runtime-settings');
  await page.getByRole('button',{name:'保存运行配置',exact:true}).click();
  assert.equal((await appearanceResponse).status(),200,'Save SSO appearance');
  await page.getByText('运行配置已保存。',{exact:true}).waitFor();
  check(sql("SELECT value->>'_identity_revision' FROM system_settings WHERE key='runtime'")===revision,'appearance changes preserve CAS authentication revision');
  const authOptions=await api(null,'/auth/options');
  check(authOptions.appearances['cas:brand-school'].label==='示范大学 CAS 登录'&&authOptions.appearances['cas:brand-school'].logo.startsWith('data:image/avif;base64,'),'public CAS appearance contains validated raster logo');
  check(authOptions.appearances['federation:'+appearanceProviders[0]].label==='示范大学 OIDC'&&authOptions.appearances['federation:'+appearanceProviders[1]].label==='示范大学 OAuth 2.0','federated appearances are independent');
  check(!authOptions.appearances['cas:brand-disabled']&&!authOptions.appearances['federation:'+appearanceProviders[2]]&&!JSON.stringify(authOptions).includes('appearance-fixture-secret'),'disabled appearances and credentials remain private');
  await appearance.getByLabel('认证源',{exact:true}).selectOption('cas:brand-school');
  check(await appearance.getByLabel('按钮显示名称',{exact:true}).inputValue()==='示范大学 CAS 登录','saved appearance can be reopened');
  await snap(page,'sso-appearance-desktop',1440,900);await snap(page,'sso-appearance-mobile',390,844);
  await page.setViewportSize({width:1440,height:900});
  await tab(page,'站点与品牌');
  for(const [device,width,height,overview] of [
   ['desktop',1440,900,'settings-saved-desktop'],
   ['mobile',390,844,'settings-mobile'],
   ['narrow',320,720,'settings-narrow']
  ]){
   await page.setViewportSize({width,height});
   const [section,keys]=sections[0];
   await brandingSection(page,section,keys[0]);
   await snap(page,overview,width,height);
   for(let index=1;index<sections.length;index++){
    const [detail,detailKeys]=sections[index];
    if(device==='narrow'&&detail!=='登录页面')continue;
    await brandingSection(page,detail,detailKeys[0]);
    await snap(page,'settings-section-'+index+'-'+device,width,height);
    if(detail==='登录页面')await checkColorControls(page);
   }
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
  check(await login.locator('.login-panel').evaluate(el=>getComputedStyle(el).backgroundColor)==='rgb(23, 40, 59)','configured login background');
  check(await login.getByRole('button',{name:config.SITE_LOGIN_BUTTON,exact:true}).evaluate(el=>getComputedStyle(el).backgroundColor)==='rgb(181, 224, 245)','configured login primary color');
  const cas=login.getByRole('link',{name:'示范大学 CAS 登录',exact:true});
  await cas.waitFor();
  await cas.locator('img').waitFor();
  await cas.locator('img').evaluate(img=>img.decode());
  check(await cas.evaluate(el=>getComputedStyle(el).backgroundColor)==='rgb(0, 85, 57)','public SSO button uses configured color');
  check((await cas.getAttribute('href')).includes('source=brand-school'),'appearance does not change CAS provider destination');
  for(let i=0;i<2;i++){
   const link=login.getByRole('link',{name:'示范大学 '+['OIDC','OAuth 2.0'][i],exact:true});
   await link.waitFor();check((await link.getAttribute('href')).includes(appearanceProviders[i]),'configured federation destination '+i);
  }
  check(await login.getByRole('link',{name:'停用源外观',exact:true}).count()===0&&await login.getByRole('link',{name:'示范大学 SAML',exact:true}).count()===0,'disabled providers have no sign-in buttons');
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
  await page.setViewportSize({width:1440,height:900});await tab(page,'身份认证');await page.getByRole('button',{name:'登录按钮外观',exact:true}).click();
  const resetAppearance=page.getByRole('region',{name:'单点登录按钮外观'});
  await resetAppearance.getByLabel('认证源',{exact:true}).selectOption('cas:brand-school');
  await resetAppearance.getByRole('button',{name:'恢复默认样式',exact:true}).click();
  check(await resetAppearance.getByLabel('按钮显示名称',{exact:true}).inputValue()===''&&await resetAppearance.locator('.login-provider-mark img').count()===0,'reset clears logo and label');
  const resetResponse=page.waitForResponse(r=>r.request().method()==='PATCH'&&new URL(r.url()).pathname==='/api/v1/admin/runtime-settings');
  await page.getByRole('button',{name:'保存运行配置',exact:true}).click();assert.equal((await resetResponse).status(),200);
  await page.getByText('运行配置已保存。',{exact:true}).waitFor();
  check(!(await api(null,'/auth/options')).appearances['cas:brand-school'],'reset persists default CAS appearance');
  await login.reload();await login.getByRole('link',{name:'校园 CAS',exact:true}).waitFor();
  await page.setViewportSize({width:390,height:844});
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
  await api('admin','/admin/runtime-settings','PATCH',{reset:[...Object.keys(config),'SITE_LOGO','SITE_FAVICON','SITE_SSO_APPEARANCES_JSON','CAS_SOURCES_JSON']});
  const restored=await api(null,'/auth/branding');check(restored.name===initial.name&&restored.logo_url===initial.logo_url&&restored.favicon_url===initial.favicon_url,'restoration returns deployment defaults');
  check(errors.length===0,'no browser runtime errors');console.log('BRANDING_CHECKS:'+checks);
 }finally{
  if(browser)await browser.close();
  if(appearanceProviders.length)sql('DELETE FROM identity_providers WHERE id IN ('+appearanceProviders.map(id=>"'"+id+"'").join(',')+')');
  if(tokenId)sql("DELETE FROM integration_tokens WHERE id='"+tokenId+"'");
  if(before)sql("UPDATE system_settings SET value='"+before.replaceAll("'","''")+"'::jsonb WHERE key='runtime'");else sql("DELETE FROM system_settings WHERE key='runtime'");
  sql("DELETE FROM sessions WHERE user_id IN ("+roles.map(r=>"'"+users[r]+"'").join(',')+")");
 }
}
main().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
