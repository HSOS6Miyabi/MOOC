'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const net=require('node:net');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const longName='ThisFileHasAVeryLongNameForThemeToolbarAndNeedsHorizontalScroll.java';
const starter='public class Main {\n    void example() {\n        int anchor = 10;\n    }\n}\n';
const fixtureUser={id:'synthetic-theme-account',username:'theme-regression',display_name:'主题测试',platform_role:'teacher'};
const local=(req,wanted)=>new URL(req.url()).origin===wanted;
function routes(page,base,{exam=false,signedIn=true,onLogout=()=>{}}={}){
 let examOpened=false,version=0,answers={};
 return page.route('**/*',async route=>{
  const req=route.request();
  if(!local(req,base))return route.abort();
  const api=new URL(req.url()).pathname.replace(/^\/api\/v1\//,'');
  if(api.startsWith('/')||!new URL(req.url()).pathname.startsWith('/api/v1/'))return route.continue();
  const json=(data,status=200)=>route.fulfill({json:data,status});
  if(api==='auth/branding')return json({name:'主题验收演示租户',short_name:'主题验收',login_accent_color:'#7c3aed',login_background_color:'#23334d'});
  if(api==='auth/options')return json({local:true,cas:false,ldap:false});
  if(api==='me')return signedIn?json({user:fixtureUser,required_exam_id:exam?'theme-exam':null}):json({},401);
  if(api==='auth/logout'&&req.method()==='POST'){signedIn=false;onLogout();return json({});}
  if(api==='classes')return json({items:[]});
  if(api==='features')return json({modules:[{id:'workspace',enabled:true}]});
  if(api==='workspace/tasks')return json({classes:[],items:[],server_time:new Date().toISOString(),notifications:[]});
  if(api==='assessments/theme-exam')return json({id:'theme-exam',title:'主题验收考试',config:{duration_minutes:45}});
  if(api==='assessments/theme-exam/attempts')return json({items:examOpened?[{status:'working',id:'theme-attempt'}]:[]});
  if(api==='assessments/theme-exam/start'){examOpened=true;return json({attempt_id:'theme-attempt'});}
  if(api==='attempts/theme-attempt/answers'){
   answers=req.postDataJSON().answers;version++;return json({version,answers});
  }
  if(api==='attempts/theme-attempt')return json({
   id:'theme-attempt',assessment_id:'theme-exam',title:'主题验收答题',mode:'exam',status:'working',version,editor_gateway_enabled:true,
   deadline:new Date(Date.now()+25*60*1000).toISOString(),config:{single_session:false,require_fullscreen:false},
   questions:[
    {id:'q1',type:'open',points:4,prompt:'内容与输入检查'},
    {id:'q2',type:'java',points:6,prompt:'编程与全屏检查',entrypoint:'Main',judge_mode:'stdio',starter_files:[
     {name:'Main.java',content:starter},{name:longName,content:'class Other {}'},
    ]},
   ],answers
  });
  if(api==='profile'||api==='me/profile')return json({...fixtureUser,bio:'原有简介',email:'',phone:'',department:'',student_no:'',identity_source:'local'});
  if(api==='me/email-preferences')return json({system:{},personal:{},effective:{},smtp_enabled:false});
  if(api==='me/local-credentials')return json({items:[]});
  if(api==='me/mfa')return json({factors:[],recovery_remaining:0,enabled:false,configured:false});

  return json({});
 });
}

function themeInput(page,mobile){
 return mobile?page.locator('.mobile-topbar').getByRole('combobox',{name:'全站主题',exact:true})
  :page.locator('.workspace > header .desktop-header-actions').getByRole('button',{name:/^全站主题：/});
}
function controlMode(control){
 return control.evaluate(node=>node instanceof HTMLSelectElement?node.value:node.dataset.themeMode);
}
async function setThemeControl(page,control,mode){
 if(await control.evaluate(node=>node instanceof HTMLSelectElement)){await control.selectOption(mode);return;}
 for(let step=0;step<3;step++){
  const previous=await controlMode(control);
  if(previous===mode)return;
  await control.click();
  await page.waitForFunction(previous=>document.documentElement.dataset.themeMode!==previous,previous);
 }
 assert.equal(await controlMode(control),mode);
}
async function checkTheme(page,mode,resolved,{workspace=true}={}){
 await page.waitForFunction(({mode,resolved,workspace})=>{
  const h=document.documentElement;
  return h.dataset.themeMode===mode&&h.dataset.theme===resolved&&
   (h.dataset.themeSurface==='workspace')===workspace&&
   (!workspace||getComputedStyle(h).colorScheme===resolved);
 },{mode,resolved,workspace});
}
function rememberStyle(page,track){
 return page.addInitScript(track=>{
  if(!track)return;
  window.themeTimeline=[];
  new MutationObserver(()=>{
   const root=document.documentElement;
   if(root?.dataset.themeSurface==='workspace')window.themeTimeline.push(root.dataset.theme);
  }).observe(document,{attributes:true,subtree:true,attributeFilter:['data-theme','data-theme-surface']});
 },track);
}
async function contrast(page,selectors){
 const data=await page.evaluate(selectors=>{
  const cv=document.createElement('canvas');cv.width=cv.height=1;
  const context=cv.getContext('2d',{willReadFrequently:true});
  const rgb=s=>{
   context.clearRect(0,0,1,1);context.fillStyle=s;context.fillRect(0,0,1,1);
   return [...context.getImageData(0,0,1,1).data];
  };
  const luma=rgba=>rgba.slice(0,3).map(x=>x/255).map(x=>x<=0.04045?x/12.92:Math.pow((x+0.055)/1.055,2.4))
   .reduce((current,x,i)=>current+x*[.2126,.7152,.0722][i],0);
  return selectors.map(selector=>{
   const element=[...document.querySelectorAll(selector)].find(el=>el.getBoundingClientRect().width>0);
   if(!element)return {selector,missing:true};
   const color=rgb(getComputedStyle(element).color);
   let parent=element,bg=rgb(getComputedStyle(parent).backgroundColor);
   while(bg[3]===0&&parent.parentElement){parent=parent.parentElement;bg=rgb(getComputedStyle(parent).backgroundColor);}
   const levels=[luma(bg),luma(color)].sort((a,b)=>b-a);
   return {selector,foreground:color,background:bg,ratio:(levels[0]+.05)/(levels[1]+.05)};
  });
 },selectors);
 for(const value of data){assert(!value.missing,JSON.stringify(value));assert(value.ratio>=4.5,JSON.stringify(value));assert(Math.max(...value.background.slice(0,3))<150,JSON.stringify(value));}
 return data.map(({selector,ratio})=>[selector,Number(ratio.toFixed(2))]);
}

async function regular(browser,base,mobile,artifacts,width=mobile?320:1440){
 const context=await browser.newContext({viewport:{width,height:850},isMobile:mobile,hasTouch:mobile,colorScheme:'light'});
 const page=await context.newPage();page.setDefaultTimeout(12000);
 const errors=[];page.on('pageerror',err=>errors.push(err.message));
 try{
  let logouts=0;
  await routes(page,base,{onLogout:()=>logouts++});await rememberStyle(page,true);
  await page.goto(base);
  const themes=themeInput(page,mobile);
  await themes.waitFor();
  await checkTheme(page,'system','light');
  await page.emulateMedia({colorScheme:'dark'});
  await checkTheme(page,'system','dark');
  assert.equal(await controlMode(themes),'system');
  await page.emulateMedia({colorScheme:'light'});
  await checkTheme(page,'system','light');
  await themes.focus();
  if(mobile)await page.keyboard.press('End');
  else{
   assert.match(await themes.getAttribute('aria-label'),/跟随系统（当前浅色）$/);
   await page.keyboard.press('Space');await checkTheme(page,'light','light');
   assert.match(await themes.getAttribute('aria-label'),/浅色$/);
   await page.keyboard.press('Enter');
  }
  await checkTheme(page,'dark','dark');
  assert.equal(await controlMode(themes),'dark');
  const opener=page.getByRole('button',{name:'创建教学班',exact:true});
  await opener.click();
  const modal=page.getByRole('dialog',{name:'创建教学班',exact:true});
  await modal.waitFor();
  await modal.locator('input').fill('暗色对比测试');
  const c=await contrast(page,['dialog[open] .dialog','dialog[open] input','dialog[open] textarea']);
  await modal.locator('input').fill('');
  await page.keyboard.press('Escape');
  await modal.waitFor({state:'hidden'});
  await page.reload();
  await themes.waitFor();await checkTheme(page,'dark','dark');
  const timeline=await page.evaluate(()=>window.themeTimeline);
  assert(timeline.length>0&&timeline.every(value=>value==='dark'),JSON.stringify(timeline));
  const nav=page.getByRole('button',{name:'打开导航'});
  if(mobile)await nav.click();
  await page.getByRole('button',{name:'事务中心',exact:true}).click();
  await page.getByRole('heading',{name:'事务中心',exact:true}).waitFor();
  await checkTheme(page,'dark','dark');
  assert(await themes.isVisible());
  const bounding=await themes.boundingBox();
  assert(bounding.x>=0&&bounding.x+bounding.width<=width+1&&bounding.height>=44&&bounding.width>=44,JSON.stringify(bounding));
  if(mobile)assert.equal(await page.locator('.mobile-topbar .theme-switch-text').isVisible(),false);
  await page.screenshot({path:path.join(artifacts,'workspace-'+width+'-dark.png'),animations:'disabled'});
  await setThemeControl(page,themes,'light');await page.emulateMedia({colorScheme:'dark'});
  await checkTheme(page,'light','light');
  await page.reload();await themes.waitFor();await checkTheme(page,'light','light');
  await setThemeControl(page,themes,'system');await checkTheme(page,'system','dark');
  await page.emulateMedia({colorScheme:'light'});await checkTheme(page,'system','light');
  let configurationWrites=0;
  page.on('request',req=>{if(new URL(req.url()).pathname.startsWith('/api/v1/me/')&&req.method()!=='GET')configurationWrites++;});
  if(mobile)await nav.click();
  await page.getByRole('button',{name:'个人资料',exact:true}).click();
  const bio=page.getByRole('textbox',{name:'个人简介',exact:true});
  await bio.waitFor();assert.equal(await bio.inputValue(),'原有简介');
  await bio.fill('未保存配置保留测试');
  await setThemeControl(page,themes,'dark');await checkTheme(page,'dark','dark');
  assert.equal(await bio.inputValue(),'未保存配置保留测试');
  assert.equal(configurationWrites,0,'theme must not save unrelated configuration');
  assert.equal(logouts,0,'switching appearance must not sign out');
  const navPanel=page.locator('#workspace-navigation');
  const trigger=navPanel.getByRole('button',{name:'账户菜单',exact:true});
  const menu=navPanel.getByRole('group',{name:'账户操作',exact:true});
  const confirm=page.getByRole('dialog',{name:'退出登录',exact:true});
  assert.equal(await navPanel.getByRole('button',{name:'退出登录',exact:true}).count(),0);
  if(mobile){await nav.click();assert.equal(await navPanel.locator('[data-theme-switch=global]:visible').count(),0);}
  await trigger.focus();await trigger.press('Enter');await menu.waitFor();
  if(mobile)await page.waitForFunction(()=>document.querySelector('#workspace-navigation.mobile-open')?.getBoundingClientRect().left>=-0.5);
  const box=await menu.boundingBox();
  assert(box.x>=0&&box.x+box.width<=width+1&&box.y>=0&&box.y+box.height<=851,JSON.stringify(box));
  await page.screenshot({path:path.join(artifacts,'workspace-account-'+width+'.png'),animations:'disabled'});
  console.log('PASS account bounds',width,JSON.stringify(box));
  assert.equal(await trigger.getAttribute('aria-expanded'),'true');
  await page.keyboard.press('Tab');
  assert(await menu.getByRole('button',{name:'个人资料',exact:true}).evaluate(el=>el===document.activeElement));
  await page.keyboard.press('Escape');await menu.waitFor({state:'hidden'});
  assert(await trigger.evaluate(el=>el===document.activeElement));
  async function openLogout(){
   if(mobile&&!(await navPanel.evaluate(el=>el.classList.contains('mobile-open'))))await nav.click();
   await trigger.click();await menu.getByRole('button',{name:'退出登录',exact:true}).click();await confirm.waitFor();
  }
  await openLogout();
  assert(await confirm.getByRole('button',{name:'取消',exact:true}).evaluate(el=>el===document.activeElement));
  await page.keyboard.press('Escape');await confirm.waitFor({state:'hidden'});
  assert.equal(logouts,0,'cancel must not send logout');
  await openLogout();
  const delayedPrompt=page.waitForEvent('dialog');
  const submit=confirm.getByRole('button',{name:'退出登录',exact:true}).click();
  const prompt=await delayedPrompt;
  assert.match(prompt.message(),/未保存/);
  await prompt.dismiss();await submit;await confirm.waitFor({state:'hidden'});
  assert.equal(logouts,0,'a declined unsaved-change prompt must not sign out');
  if(mobile)await navPanel.getByRole('button',{name:'关闭导航',exact:true}).click();
  assert.equal(await bio.inputValue(),'未保存配置保留测试');
  await page.getByRole('button',{name:'撤销未保存的修改',exact:true}).click();
  assert.equal(await bio.inputValue(),'原有简介');
  await openLogout();
  await confirm.getByRole('button',{name:'退出登录',exact:true}).click();
  await page.locator('.shell').waitFor({state:'detached'});
  assert.equal(await page.evaluate(async()=> (await fetch('/api/v1/me')).status),401);
  assert.equal(logouts,1,'explicit confirmed logout sends exactly one POST');
  assert.deepEqual(errors,[]);
  console.log('PASS nav/dark form/refresh/keyboard/system',width,JSON.stringify(c));
 }finally{await context.close();}
}

async function coding(browser,base,mobile,artifacts){
 const width=mobile?320:1440;
 const context=await browser.newContext({viewport:{width,height:mobile?755:850},isMobile:mobile,hasTouch:mobile,colorScheme:'light'});
 const page=await context.newPage();page.setDefaultTimeout(16000);
 const errors=[];page.on('pageerror',err=>errors.push(err.message));
 let sockets=0,revision=0;const files=new Map([['Main.java',starter],[longName,'class Other {}']]);
 try{
  await routes(page,base,{exam:true});
  await page.routeWebSocket(url=>url.pathname.startsWith('/editor-ws/'),route=>{
   sockets++;route.onMessage(data=>{
    const m=JSON.parse(data.toString()),send=x=>route.send(JSON.stringify(x));
    if(!m.op)send({type:'ready',role:'writer'});
    else if(m.op==='read')send({type:'state',name:m.name,rev:revision,text:files.get(m.name)||''});
    else if(m.op==='update'){files.set(m.name,m.text);send({type:'ack',name:m.name,rev:++revision});}
    else if(m.id)send({type:'unavailable',id:m.id});
   });
  });
  await page.goto(base);await page.getByRole('button',{name:'进入考试',exact:true}).click();
  const global=themeInput(page,mobile);
  assert.equal(await page.getByRole('button',{name:'账户菜单',exact:true}).count(),0,'secure exam has no account exit action');
  const ws=page.locator('.java-file-workspace'),toolbar=ws.locator('.java-files-toolbar');
  const editor=ws.locator(mobile?'.cm-editor':'.desktop-code-editor');
  const input=editor.locator(mobile?'.cm-content':'textarea.inputarea');
  const gear=toolbar.getByRole('button',{name:'编辑器设置',exact:true});
  const preferences=ws.getByRole('dialog',{name:'编辑器设置',exact:true});
  const local=preferences.getByRole('combobox',{name:'编辑器配色',exact:true});
  const siteSettings=preferences.getByRole('combobox',{name:'全站主题',exact:true});
  const palette=ws.locator('.sc-code-palette');
  const waitEditorScheme=scheme=>palette.and(page.locator('[data-code-scheme="'+scheme+'"]')).waitFor();
  async function checkEditorThemeChoices(){
   assert.equal(await siteSettings.count(),0,'the editor settings cannot change the site theme');
   assert.deepEqual(await local.locator('option').allTextContents(),['跟随全站','深色','浅色']);
  }
  async function setEditorScheme(value,scheme){
   await gear.click();
   await preferences.waitFor();
   await checkEditorThemeChoices();
   assert.equal(await local.locator('option[value=kenvix-dark]').textContent(),'深色');
   await local.selectOption(value);
   await waitEditorScheme(scheme);
   await preferences.getByRole('button',{name:'完成',exact:true}).click();
   await preferences.waitFor({state:'hidden'});
  }
  await input.waitFor({state:'attached'});
  await gear.scrollIntoViewIfNeeded();
  assert.equal(await toolbar.getByRole('combobox',{name:'编辑器主题',exact:true}).count(),0,'one editor-theme entry, under its settings');
  const themeLabel=gear.locator('.java-toolbar-button-text');
  assert.equal(await themeLabel.isVisible(),!mobile,'narrow layouts prefer an icon, wide desktop can display a label');
  assert(await gear.locator('svg').isVisible());
  if(!mobile){
   await toolbar.evaluate(el=>el.style.maxWidth='480px');
   await themeLabel.waitFor({state:'hidden'});
   const narrow=await gear.boundingBox();
   assert(narrow.width>=44&&narrow.height>=44,'editor in a narrow desktop container keeps its tap target');
   await toolbar.evaluate(el=>el.style.removeProperty('max-width'));
   await themeLabel.waitFor({state:'visible'});
  }
  await setThemeControl(page,global,'dark');await checkTheme(page,'dark','dark');await waitEditorScheme('dark');
  const c=await contrast(page,['.workspace #sc-question-0 .panel','.workspace #sc-question-0 textarea']);
  await setEditorScheme('light','light');await checkTheme(page,'dark','dark');
  assert.equal(await controlMode(global),'dark','local settings do not recolor the site');
  await setThemeControl(page,global,'light');await checkTheme(page,'light','light');
  assert.equal(await controlMode(global),'light','the original site theme control remains available');
  await gear.click();await preferences.waitFor();
  await checkEditorThemeChoices();
  assert.equal(await local.inputValue(),'light','the site control did not change the explicit editor preference');
  await preferences.getByRole('button',{name:'完成',exact:true}).click();
  await preferences.waitFor({state:'hidden'});
  await input.focus();await page.keyboard.press('Control+Home');await page.keyboard.press('ArrowDown');await page.keyboard.press('End');
  await page.keyboard.type(' //cursor_probe');
  const line=editor.locator(mobile?'.cm-line':'.view-line').filter({hasText:'cursor_probe'});
  await line.waitFor();
  await editor.evaluate(node=>window.themeEditorBefore=node);
  const full=toolbar.getByRole('button',{name:'全屏编辑',exact:true});
  const measures=async()=>{
   const {x,y,width:w,height:h}=await gear.boundingBox();
   assert(x>=0&&x+w<=width+1&&y>=0&&h>=44&&w>=44,JSON.stringify({x,y,w,h}));
   const shape=await toolbar.evaluate(bar=>{
    const tabs=bar.querySelector('.code-tabs');
    return {page:document.documentElement.scrollWidth,bar:bar.scrollWidth,viewport:innerWidth,
            visibleTabs:tabs.clientWidth,totalTabs:tabs.scrollWidth,scrollX:getComputedStyle(tabs).overflowX};
   });
   assert(shape.page<=shape.viewport+1&&shape.bar<=shape.viewport+1,JSON.stringify(shape));
   if(mobile){
    assert(shape.visibleTabs>0&&shape.totalTabs>shape.visibleTabs&&['scroll','auto'].includes(shape.scrollX),JSON.stringify(shape));
    for(const name of ['new','focus']){
      const btn=toolbar.locator(name==='new'?'.java-new-file':'.java-focus-toggle');
      // Add is intentionally the final tab in the horizontal file strip.
      if(name==='new')await btn.evaluate(el=>el.scrollIntoView({block:'nearest',inline:'nearest'}));
      const b=await btn.boundingBox();
     assert(b.x>=0&&b.x+b.width<=width+1&&b.height>=44&&b.width>=44,JSON.stringify(b));}
   }
  };
  await measures();await full.click();
  await toolbar.getByRole('button',{name:'退出全屏',exact:true}).waitFor();
  await setEditorScheme('kenvix-dark','dark');await checkTheme(page,'light','light');
  assert(await editor.evaluate(node=>node===window.themeEditorBefore));
  assert(await line.isVisible());
  await measures();
  if(mobile)await page.screenshot({path:path.join(artifacts,'editor-fullscreen-320-dark.png'),animations:'disabled'});
  await input.focus();await page.keyboard.type('_preserved');
  await editor.locator(mobile?'.cm-line':'.view-line').filter({hasText:'cursor_probe_preserved'}).waitFor();
  await toolbar.getByRole('button',{name:'退出全屏',exact:true}).click();
  assert.equal(await controlMode(global),'light');
  assert(await editor.evaluate(node=>node===window.themeEditorBefore));
  for(let i=0;i<16&&!files.get('Main.java').includes('cursor_probe_preserved');i++)await page.waitForTimeout(60);
  assert.equal(sockets,1,'theme must keep the original LSP socket');
  assert(files.get('Main.java').includes('cursor_probe_preserved'),'draft text and caret survived both changes and full-screen');
  assert.deepEqual(errors,[]);
  console.log('PASS editor settings separate from site/fullscreen/320 boundary/draft-caret/socket',width,JSON.stringify(c));
 }finally{await context.close();}
}

async function login(browser,base){
 const context=await browser.newContext({colorScheme:'light'});
 const page=await context.newPage();
 try{
  await routes(page,base,{signedIn:false});
  await page.addInitScript(()=>localStorage.setItem('smartcourse.theme.mode','light'));
  await page.goto(base+'/login');
  await page.locator('input[name=username]').waitFor();
  await checkTheme(page,'light','light',{workspace:false});
  assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('.login-page')).colorScheme),'dark');
  assert.equal(await page.locator('[data-theme-switch]').count(),0);
  console.log('PASS unauthenticated brand/login uses its own surface');
 }finally{await context.close();}
}

async function main(){
 const {preview}=await import('vite');
 const root=path.resolve(__dirname,'..');
 assert(fs.existsSync(path.join(root,'dist/index.html')),'Run pnpm build first to test the production entry.');
 const artifacts=process.env.SMARTCOURSE_THEME_ARTIFACTS||fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-theme-'));
 const port=await new Promise((resolve,reject)=>{const probe=net.createServer();probe.once('error',reject);probe.listen(0,'127.0.0.1',()=>{const p=probe.address().port;probe.close(error=>error?reject(error):resolve(p));});});
 const server=await preview({configFile:false,root,preview:{host:'127.0.0.1',port,strictPort:true}});
 assert.equal(server.httpServer.address().address,'127.0.0.1');
 assert.equal(server.httpServer.address().port,port);
 let browser;
 try{
  const base='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,...(process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE?
   {executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE}:{})});
  for(const mobile of [false,true]){await regular(browser,base,mobile,artifacts);await coding(browser,base,mobile,artifacts);}
  await regular(browser,base,true,artifacts,390);
  await login(browser,base);
  console.log('PASS production-entry Chromium theme/account workflows (6); artifacts: '+artifacts);
 }finally{if(browser)await browser.close();await new Promise(resolve=>server.httpServer.close(resolve));}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
