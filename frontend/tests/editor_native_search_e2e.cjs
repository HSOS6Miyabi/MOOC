'use strict';
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const root=path.resolve(__dirname,'..');
async function one(browser,base,width,role){
 const page=await browser.newPage({viewport:{width,height:810},isMobile:width<500,hasTouch:width<500,serviceWorkers:'block'});
 page.setDefaultTimeout(9000);
 const writes=[],errors=[],nonLocal=[];
 page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.route('**/*',route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.origin!==base){nonLocal.push(url.origin);return route.abort();}
   if(url.pathname.startsWith('/api/v1/')){
    if(req.method()!=='GET') {writes.push([req.method(),url.pathname]); return route.fulfill({json:{}});}
    if(url.pathname.endsWith('/events'))return route.fulfill({json:{}});
    if(role==='student')return route.fulfill({json:{id:'mock-attempt',title:'合成代码编辑',mode:'lab',status:'working',deadline:new Date(Date.now()+1e6).toISOString(),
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
  const resultHandle=await page.waitForFunction(({editorSelector,panelSelector})=>{
   const panel=document.querySelector(editorSelector)?.querySelector(panelSelector);
   if(!panel?.isConnected||!panel.getBoundingClientRect().width)return;
   const r=panel.getBoundingClientRect(), enclosing=panel.closest('.shared-code-editor').getBoundingClientRect();
   const selectors='input,button,label';
   const controls=[...panel.querySelectorAll(selectors)].filter(elem=>elem.getBoundingClientRect().width&&getComputedStyle(elem).visibility!=='hidden').map(elem=>{
    const a=elem.getBoundingClientRect();
    const y=(elem.closest('.cm-panel')||elem.closest('.find-widget')).getBoundingClientRect();
    return {type:elem.tagName,name:elem.getAttribute('aria-label')||elem.getAttribute('name')||elem.getAttribute('title')||elem.textContent,
     x:Math.round(a.x),r:Math.round(a.right),top:Math.round(a.top-y.top),bottom:Math.round(a.bottom-y.top),h:Math.round(a.height),
     clipped:a.left<Math.max(enclosing.left,0)-1||a.right>Math.min(enclosing.right,innerWidth)+1};
   });
   return {width:r.width,height:r.height,hostWidth:enclosing.width,outerWidth:document.documentElement.scrollWidth,
    active:document.activeElement.getAttribute('name')||document.activeElement.getAttribute('aria-label'),controls};
  },{editorSelector,panelSelector},{timeout:5000});
  const result=await resultHandle.jsonValue();await resultHandle.dispose();
  if(width<500){
   const n=result.controls.find(control=>control.name==='next'),close=result.controls.find(control=>control.name==='close'),find=result.controls.find(control=>control.name==='Find');
   assert(result.height<=204&&n.h>=44&&close.h>=44&&find.r<close.x&&result.controls.every(control=>!control.clipped)&&result.outerWidth<=width+1,
    'mobile native Find exceeds the touch/layout bounds: '+JSON.stringify({role,width,...result}));
   const search=panel.getByRole('textbox',{name:'Find',exact:true});
   assert(await search.evaluate(element=>document.activeElement===element));
   await search.fill('');
   await search.pressSequentially(role==='student'?'needle':'Main');
   // Actuate the original native CodeMirror commands, rather than moving DOM selections ourselves.
   await search.press('Enter');
   const found=editor.locator('.cm-searchMatch-selected').first();
   await found.waitFor();
   const initial=await found.evaluate(e=>[...e.closest('.cm-content').children].indexOf(e.closest('.cm-line')));
   await panel.locator('button[name="next"]').tap();
   if(role==='student'){
    const next=await found.evaluate(e=>[...e.closest('.cm-content').children].indexOf(e.closest('.cm-line')));
    assert.notEqual(next,initial,'Find next advances to the second actual source match');
    await panel.locator('button[name="prev"]').tap();
    assert.equal(await found.evaluate(e=>[...e.closest('.cm-content').children].indexOf(e.closest('.cm-line'))),initial);
   }
   await search.press('Escape');
   await panel.waitFor({state:'hidden'});
   assert(await input.evaluate(e=>document.activeElement===e),'Escape returns focus to the actual code editor');
   if(role==='teacher'){
    // Reopen and exercise the original replacement command separately from
    // Escape: the authored file's outer draft can re-mount its current editor.
    const authored=()=>page.getByTestId('question-fixture').textContent().then(JSON.parse).then(q=>q.starter_files[0].content);
    const original=await authored();
    await page.keyboard.press('Control+f');
    const replacement=panel.getByRole('textbox',{name:'Replace',exact:true});
    await replacement.waitFor();
    await replacement.pressSequentially('Mentor');
    await panel.locator('button[name="replace"]').tap();
    await editor.locator('.cm-content').getByText(/Mentor/).waitFor();
    const changed=await authored();
    assert([original.replace('Main','Mentor'),original.replace('main','Mentor')].includes(changed),'replace changes exactly one case-insensitive native match in the authored draft');
   }
   console.log('PASS CodeMirror '+role+' '+width+' panel '+Math.round(result.height)+'px, native find '+(role==='teacher'?'replace':'next/previous')+', Escape focus');
  }else{
   const search=panel.locator('.find-part').getByRole('textbox').first();
   await search.waitFor();
   assert(await search.evaluate(e=>document.activeElement===e),'Monaco native Ctrl+F focus');
   await search.fill('');
   await search.pressSequentially(role==='student'?'needle':'Main');
   await search.press('Enter');
   await editor.locator('.currentFindMatch').first().waitFor();
   await search.press('Escape');
   await panel.waitFor({state:'hidden'});
   assert(await input.evaluate(e=>document.activeElement===e),'Monaco Escape returns native input focus');
   console.log('PASS Monaco '+role+' '+width+' native find and Escape focus; no mobile layout applied');
  }
  assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);assert.deepEqual(nonLocal,[]);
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
