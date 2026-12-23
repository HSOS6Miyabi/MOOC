'use strict';
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const root=path.resolve(__dirname,'..');
async function one(browser,base,width,role){
 const page=await browser.newPage({viewport:{width,height:810},isMobile:width<500,hasTouch:width<500,serviceWorkers:'block'});
 page.setDefaultTimeout(9000);
 const writes=[],errors=[],nonLocal=[];
 let answerVersion=1;
 page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.route('**/*',route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.origin!==base){nonLocal.push(url.origin);return route.abort();}
   if(url.pathname.startsWith('/api/v1/')){
    if(req.method()==='PATCH'&&url.pathname.endsWith('/answers')){
     writes.push([req.method(),url.pathname]);return route.fulfill({json:{version:++answerVersion}});
    }
    if(req.method()!=='GET') {writes.push([req.method(),url.pathname]); return route.fulfill({json:{}});}
    if(url.pathname.endsWith('/events'))return route.fulfill({json:{}});
    if(role==='student')return route.fulfill({json:{id:'mock-attempt',version:1,title:'合成代码编辑',mode:'lab',status:'working',deadline:new Date(Date.now()+1e6).toISOString(),
      config:{single_session:false,require_fullscreen:false},questions:[{id:'q1',type:'java',points:5,entrypoint:'Main',judge_mode:'stdio',
      starter_files:[{name:'Main.java',content:'class Main {\n    String needle1;\n    String needle2;\n}\n'}]}],answers:{}}});
    return route.fulfill({status:404,json:{}});
   }
   return route.continue();
  });
  await page.routeWebSocket('**/editor-ws/**',ws=>ws.close());
  const url=role==='student'?'/tests/code_editor_mock.html?attempt=1':'/tests/java_run_layout_mock.html?author=1';
  await page.goto(base+url);
  if(role==='teacher'){
   await page.getByRole('tab',{name:'学生代码与样例',exact:true}).click();
   const starter=page.locator('[data-source-kind="starter_files"]');
   await starter.getByRole('button',{name:'添加初始源码'}).click();
   const filename=starter.getByLabel('新文件名');await filename.waitFor();
   await filename.press('Enter');
  }
  const editorSelector=role==='teacher'?'[data-source-kind="starter_files"] .shared-code-editor':'.java-file-workspace .shared-code-editor';
  const editor=page.locator(editorSelector).first();
  const input=editor.locator(width<500?'.cm-content':'.monaco-editor textarea.inputarea');
  await input.waitFor({timeout:16000});
  await input.focus();
  await page.keyboard.press('Control+f');
  const panelSelector=width<500?'.cm-panel.cm-search':'.monaco-editor .find-widget.visible';
  const panel=editor.locator(panelSelector);
  await panel.waitFor();
  const doc=editor.locator(width<500?'.cm-content':'.view-lines');
  const query=role==='teacher'?'class Main':'needle1',replacementText=role==='teacher'?'class Mentor':'needleChanged';
  const queryInput=width<500?panel.getByRole('textbox',{name:'Find',exact:true}):panel.locator('.find-part').getByRole('textbox').first();
  if(width>=500)await panel.locator('.toggle').click();
  const replacement=width<500?panel.getByRole('textbox',{name:'Replace',exact:true}):panel.locator('.replace-part').getByRole('textbox').first();
  await queryInput.fill('');
  await queryInput.pressSequentially(query);
  await queryInput.press('Enter');
  await replacement.fill('');
  await replacement.pressSequentially(replacementText);
  await panel.evaluate((searchPanel)=>{
   window.scNativeProbe={searchPanel,editorRoot:searchPanel.closest('.shared-code-editor'),view:searchPanel.closest('.cm-editor,.monaco-editor')};
  });
  const afterSave=accept=>page.waitForResponse(response=>{
   const req=response.request();
   return response.ok()&&req.method()==='PATCH'&&new URL(req.url()).pathname.endsWith('/answers')&&accept(req.postData()||'');
  },{timeout:10500});
  const saved=role==='student'?afterSave(body=>body.includes(replacementText)):null;
  await replacement.press('Enter');
  await doc.getByText(role==='teacher'?/Mentor/:/needleChanged/).first().waitFor();
  if(role==='teacher'){
   const value=JSON.parse(await page.getByTestId('question-fixture').textContent());
   assert.match(value.starter_files[0].content,/class Mentor/);
  }
  if(saved)await saved;
  const check=await editor.evaluate(root=>{
   const p=window.scNativeProbe;
   return {sameRoot:root===p.editorRoot,sameNativeView:root.querySelector('.cm-editor,.monaco-editor')===p.view,panelRetained:p.searchPanel.isConnected,
    focus:p.searchPanel.contains(document.activeElement),query:p.searchPanel.querySelector('[name=search],.find-part textarea,.find-part input')?.value||null};
  });
  assert(check.sameRoot&&check.sameNativeView&&check.panelRetained&&check.focus&&check.query===query,JSON.stringify({role,width,...check}));
  await page.keyboard.press('Escape');
  await panel.waitFor({state:'hidden'});
  assert(await input.evaluate(node=>document.activeElement===node),'Escape must return focus to the native editor without a click');
  const undoSaved=role==='student'?afterSave(body=>body.includes(query)&&!body.includes(replacementText)):null;
  await page.keyboard.press('Control+z');
  await page.waitForFunction(({editorSelector,viewSelector,query,replacementText})=>{
   const view=document.querySelector(editorSelector)?.querySelector(viewSelector);
   const code=view?.textContent?.replace(/[\s\u00a0]+/g,' ');
   return code?.includes(query)&&!code?.includes(replacementText);
  },{editorSelector,viewSelector:width<500?'.cm-content':'.view-lines',query,replacementText},{timeout:4000});
  if(undoSaved)await undoSaved;
  if(role==='teacher'){
   const value=JSON.parse(await page.getByTestId('question-fixture').textContent());
   assert.match(value.starter_files[0].content,/class Main/);
   assert(!value.starter_files[0].content.includes('Mentor'));
   // Closing a teacher authoring editor must preserve its own file caret,
   // just as a student lab's navigation view does. No server write is used.
   const original=value.starter_files[0].content,marker=' // synthetic-caret-fixture';
   await input.focus();
   await page.keyboard.press('Control+End');
   await page.keyboard.insertText(marker);
   await page.waitForFunction(expected=>JSON.parse(document.querySelector('[data-testid="question-fixture"]').textContent).starter_files[0].content===expected,original+marker,{timeout:4000});
   await page.keyboard.press('Control+z');
   await page.waitForFunction(expected=>JSON.parse(document.querySelector('[data-testid="question-fixture"]').textContent).starter_files[0].content===expected,original,{timeout:4000});
   await page.keyboard.press('Control+End');
   const starter=page.locator('[data-source-kind="starter_files"]');
   await starter.getByRole('button',{name:'收起代码编辑器',exact:true}).click();
   await editor.waitFor({state:'detached'});
   await starter.getByRole('button',{name:'编辑源码（1 个文件）',exact:true}).click();
   await input.waitFor({timeout:16000});
   await input.focus();
   await page.keyboard.insertText(marker);
   await page.waitForFunction(expected=>JSON.parse(document.querySelector('[data-testid="question-fixture"]').textContent).starter_files[0].content===expected,original+marker,{timeout:4000});
   await page.keyboard.press('Control+z');
   await page.waitForFunction(expected=>JSON.parse(document.querySelector('[data-testid="question-fixture"]').textContent).starter_files[0].content===expected,original,{timeout:4000});
  }
  assert.deepEqual(errors,[]);assert.deepEqual(nonLocal,[]);
  assert.deepEqual(writes,role==='student'?
   [['PATCH','/api/v1/attempts/mock-attempt/answers'],['PATCH','/api/v1/attempts/mock-attempt/answers']]:[]);
  console.log(JSON.stringify({role,width,...check,escapeFocus:true,undo:true,autoSaveResponses:role==='student'?2:0}));
 }finally{await page.close();}
}
(async()=>{
 const cache=fs.mkdtempSync(path.join(os.tmpdir(),'sc-keyboard-native-search-'));
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const vite=await createServer({configFile:false,root,cacheDir:cache,plugins:[react()],optimizeDeps:{entries:['tests/code_editor_mock.html','tests/java_run_layout_mock.html']},
  server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[root,fs.realpathSync(path.join(root,'node_modules'))]}}});
 let browser;
 try{await vite.listen();const base='http://127.0.0.1:'+vite.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  for(const w of [320,390,1440])for(const role of ['teacher','student'])await one(browser,base,w,role);
 }finally{
  await browser?.close();await vite.close();
  if(path.dirname(path.resolve(cache))===path.resolve(os.tmpdir())&&path.basename(cache).startsWith('sc-keyboard-native-search-'))fs.rmSync(cache,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
