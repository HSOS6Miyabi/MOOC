'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {fixturePlugin}=require('./code_editor_viewport_e2e.cjs');
const root=path.resolve(__dirname,'..');

const red=process.env.SC_SAVE_HELP_BASELINE==='1';
const hasFocus=loc=>loc.evaluate(e=>e===document.activeElement);
async function scenario(browser,base,w,role){
 const ctx=await browser.newContext({viewport:{width:w,height:900},hasTouch:w<768,isMobile:w<768,serviceWorkers:'block'});
 const page=await ctx.newPage();page.setDefaultTimeout(6500);
 let invoked=0;let events=[];const courseDraftKey='smartcourse-course-draft:fixture-owner:fixture-collection:fixture-item';
 try{
  await ctx.route('**/*',route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.origin!==base)return route.abort();
   if(!url.pathname.startsWith('/api/v1/'))return route.continue();
   if(/\/(run|trial|submit)$/.test(url.pathname)){invoked++;return route.abort();}
   if(role==='course'){
    if(req.method()!=='GET'){invoked++;return route.abort();}
    if(url.pathname==='/api/v1/collections/fixture-collection/items'){
     return route.fulfill({json:{items:[{id:'fixture-item',title:'本地合成课程',chapter:'第一章',position:0,description:'',kind:'content',
      body_markdown:'本地正文',body_html:'<p>本地正文</p>',asset_id:null,subtitle_asset_id:null,revision:1,content_revision:1,
      reading_seconds:60,completion_ratio:0.9}]}});
    }
    return route.fulfill({json:{items:[]}});
   }
   if(url.pathname.endsWith('/attempts/mock-attempt')&&req.method()==='GET')return route.fulfill({json:{
    id:'mock-attempt',version:0,title:'合成草稿快捷键说明',mode:'homework',status:role==='readonly'?'submitted':'working',can_manage:false,editor_gateway_enabled:false,
    deadline:new Date(Date.now()+3600000).toISOString(),config:{single_session:false,require_fullscreen:false,restrict_browser:false,disable_copy_paste:false},
    questions:[{id:'one',type:'java',language:'java',points:10,prompt:'合成题',entrypoint:'Main',starter_files:[{name:'Main.java',content:'class Main {}'}]}],
    answers:role==='readonly'?{one:{files:[{name:'Main.java',content:'class Main {}'}]}}:{}
   }});
   if(url.pathname.endsWith('/attempts/mock-attempt/answers')&&req.method()==='PATCH'){
    events.push(req.postDataJSON());return route.fulfill({json:{version:events.length}});
   }
   return route.fulfill({json:{}});
  });
  if(role==='teacher'){
   await page.goto(base+'/tests/java_run_layout_mock.html?author');
   await page.getByRole('tab',{name:'学生代码与样例'}).click();
   await page.getByRole('button',{name:'添加初始源码',exact:true}).click();
   await page.getByRole('textbox',{name:'新文件名',exact:true}).fill('Main.java');
   await page.getByRole('button',{name:'创建',exact:true}).click();
  }else if(role==='course'){
   await page.goto(base+'/tests/course_blocks_mock.html');
   await page.getByRole('button',{name:'编辑',exact:true}).click();
   await page.getByRole('button',{name:'添加代码',exact:true}).click();
   const card=page.locator('[data-block-kind="code"]');
   await card.getByRole('button',{name:'Main.java',exact:true}).waitFor();
  }else await page.goto(base+'/tests/code_editor_mock.html?attempt=1');
  const workspace=role==='course'?page.locator('[data-block-kind="code"]'):page.locator('.java-file-workspace').filter({has:page.getByRole('button',{name:'Main.java',exact:true})}).first();
  const settings=workspace.getByRole('button',{name:'编辑器设置',exact:true});
  const more=role==='course'?workspace.getByRole('button',{name:'更多代码工具',exact:true}):null;
  const folded=!!more&&w<768;
  if(folded){
   await more.waitFor();
   assert.equal(await more.getAttribute('aria-expanded'),'false');
   assert.equal(await settings.isVisible(),false);
   await more.press('Enter');
   assert.equal(await more.getAttribute('aria-expanded'),'true');
  }else if(more)assert.equal(await more.isVisible(),false);
  await settings.press('Enter');
  const box=page.getByRole('dialog',{name:'编辑器设置',exact:true});await box.waitFor();
  await box.getByText('快捷键提示',{exact:true}).press('Enter');
  const copy=await box.locator('.editor-shortcuts').innerText();
  const advertised=copy.includes('Ctrl + S')&&copy.includes('Command + S');
  assert.equal(advertised,red||role==='student'||role==='course');
  if(!red&&role==='course')assert.match(copy,/本机课程草稿，不会发布/);
  assert(copy.includes('语言服务可用、光标位于函数调用内时显示'));
  await page.keyboard.press('Escape');await box.waitFor({state:'hidden'});
  assert(await hasFocus(settings));
  if(folded){
   assert.equal(await more.getAttribute('aria-expanded'),'true');
   await page.keyboard.press('Escape');
   assert(await hasFocus(more));
   assert.equal(await more.getAttribute('aria-expanded'),'false');
   await more.tap();
   await settings.waitFor();
   await page.keyboard.press('Escape');
   assert(await hasFocus(more));
   assert.equal(await more.getAttribute('aria-expanded'),'false');
  }
  if(role!=='readonly'){
   const editor=workspace.locator(w<768?'.cm-content':'textarea.inputarea');
   await editor.waitFor({state:'attached'});await editor.focus();
   await page.keyboard.insertText('class DraftShortcut {}');
   if(role==='student'){
    const save=page.waitForResponse(r=>r.url().endsWith('/attempts/mock-attempt/answers')&&r.request().method()==='PATCH'&&r.status()===200,{timeout:2500});
    await page.keyboard.press('Control+s');await save;
    assert.equal(events.length,1);assert.match(events[0].answers.one.files[0].content,/DraftShortcut/);
   }else if(role==='course'){
    await page.keyboard.press('Control+s');
    const data=await page.evaluate(key=>localStorage.getItem(key),courseDraftKey);
    assert(data?.includes('DraftShortcut'),'Ctrl+S retains the actual edited course source in local draft');
   }else{
    await page.keyboard.press('Control+s');
    const data=JSON.parse(await page.getByTestId('question-fixture').textContent());
    assert.match(data.starter_files[0].content,/DraftShortcut/);assert.equal(events.length,0);
   }
  }
  assert.equal(invoked,0);
  console.log(JSON.stringify({w,role,advertised,sameFocus:true,draftSaves:events.length,judgeCalls:invoked}));
 }finally{await ctx.close();}
}
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'dot-rename-focus-vite-'));
 const server=await createServer({configFile:false,root,cacheDir,plugins:[fixturePlugin,react()],
 server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[root,fs.realpathSync(path.join(root,'node_modules'))]}}});
 let browser;
 try{await server.listen();const base='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
  for(const width of [320,390,1440])for(const role of ['teacher','student','readonly','course'])await scenario(browser,base,width,role);
 }finally{await browser?.close();await server.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
