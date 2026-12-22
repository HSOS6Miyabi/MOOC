'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {fixturePlugin}=require('./code_editor_viewport_e2e.cjs');
const root=path.resolve(__dirname,'..');
const red=process.env.SC_RENAME_BASELINE==='1';
const tick=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const hasFocus=loc=>loc.evaluate(e=>e===document.activeElement);
async function scenario(browser,base,w,role){
 const ctx=await browser.newContext({viewport:{width:w,height:900},hasTouch:w<768,isMobile:w<768,serviceWorkers:'block'});
 const page=await ctx.newPage();page.setDefaultTimeout(6500);
 let invoked=0;
 try{
  await ctx.route('**/*',route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.origin!==base)return route.abort();
   if(!url.pathname.startsWith('/api/v1/'))return route.continue();
   if(/\/(run|trial|submit)$/.test(url.pathname)){invoked++;return route.abort();}
   if(url.pathname.endsWith('/attempts/mock-attempt')&&req.method()==='GET')return route.fulfill({json:{
    id:'mock-attempt',version:0,title:'合成重命名验证',mode:'homework',status:'working',can_manage:false,editor_gateway_enabled:false,
    deadline:new Date(Date.now()+3600000).toISOString(),config:{single_session:false,require_fullscreen:false,restrict_browser:false,disable_copy_paste:false},
    questions:[{id:'one',type:'java',language:'java',points:10,prompt:'合成题',entrypoint:'Main',starter_files:[{name:'Main.java',content:'class Main {}'}]}],answers:{}
   }});
   return route.fulfill({json:{}});
  });
  let name='Main.java';
  if(role==='teacher'){
   await page.goto(base+'/tests/java_run_layout_mock.html?author');
   await page.getByRole('tab',{name:'学生代码与样例'}).click();
   await page.getByRole('button',{name:'添加初始源码',exact:true}).click();
   await page.getByRole('textbox',{name:'新文件名',exact:true}).fill(name);
   await page.getByRole('button',{name:'创建',exact:true}).click();
  }else if(role==='student'){
   await page.goto(base+'/tests/code_editor_mock.html?attempt=1');
  }else{
   name='src/pkg/Wrong.java';
   await page.goto(base+'/tests/code_editor_mock.html?workspace=1&readonly=1');
  }
  const tab=page.getByRole('button',{name,exact:true});
  await tab.waitFor();
  const keyButton=page.getByRole('button',{name:'重命名 '+name,exact:true});
  const dialog=page.getByRole('dialog',{name:'重命名 Java 文件',exact:true});
  if(role==='readonly'){
   assert.equal(await keyButton.count(),0);await tab.press('F2');await tick(page);
   assert.equal(await dialog.count(),0);assert.equal(await tab.getAttribute('aria-keyshortcuts'),null);
   console.log(JSON.stringify({w,role,readonlyNoRename:true}));return;
  }
  assert.equal(await keyButton.getAttribute('title'),'重命名 (F2)');
  await keyButton.press('F2');
  if(red){
   await tick(page);
   assert.equal(await dialog.count(),0,'advertised F2 on focused icon does nothing in baseline');
   await keyButton.click();await dialog.waitFor();
   await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
   assert(await hasFocus(keyButton),'existing click→Escape returns focus');
  }else{
   await dialog.waitFor();
   assert.equal(await keyButton.getAttribute('aria-keyshortcuts'),'F2');
   assert.equal(await tab.getAttribute('aria-keyshortcuts'),'F2');
   assert(await hasFocus(dialog.getByRole('textbox')));
   await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
   assert(await hasFocus(keyButton),'icon F2→Escape returns focus to icon');
  }
  await tab.press('F2');await dialog.waitFor();
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  assert(await hasFocus(tab),'existing tab F2→Escape returns focus to tab');
  if(!red){
   await keyButton.press('F2');await dialog.waitFor();
   await dialog.getByRole('textbox').fill('Renamed.java');
   await dialog.getByRole('button',{name:'保存',exact:true}).click();
   await page.getByRole('button',{name:'Renamed.java',exact:true}).waitFor();
   const newButton=page.getByRole('button',{name:'重命名 Renamed.java',exact:true});
   assert(await hasFocus(newButton),'saving rename preserves the triggering icon DOM focus');
   if(role==='teacher'){
    const state=JSON.parse(await page.getByTestId('question-fixture').textContent());
    assert.deepEqual(state.starter_files.map(x=>x.name),['Renamed.java']);
   }
  }
  assert.equal(invoked,0);
  console.log(JSON.stringify({w,role,buttonF2:!red,tabF2:true,restore:true,actualRename:!red}));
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
  for(const width of [320,390,1440])for(const role of ['teacher','student','readonly'])await scenario(browser,base,width,role);
 }finally{await browser?.close();await server.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
