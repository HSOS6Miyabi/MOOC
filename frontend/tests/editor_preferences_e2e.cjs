'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {variants,fixturePlugin,actualAttempt,goToEntry,hasEditorText}=require('./code_editor_viewport_e2e.cjs');

const {immediateSelectedDetails}=require('./editor_immediate_docs_e2e.cjs');
const key='smartcourse.editor.display.v1';
const editorScript={
 name:'editor-preferences-fixture',enforce:'pre',
 transform(source,id){
  if(!id.replaceAll('\\','/').endsWith('/tests/code_editor_mock.tsx'))return;
  return source+`
import {setWorkspaceTheme,setWorkspaceThemeSurface} from '../src/lib/workspaceTheme';
setWorkspaceThemeSurface(true);
window.__prefsSiteTheme=setWorkspaceTheme;
window.__prefsEngine=async mobile=>{
 if(mobile){
  const {EditorView}=await import('@codemirror/view');
  const view=EditorView.findFromDOM(document.querySelector('.cm-editor'));
  return [view,view.state.selection.main.head,view.state.doc.toString()];
 }
 const {editor}=await import('monaco-editor/esm/vs/editor/editor.api'),view=editor.getEditors()[0],model=view.getModel();
 return [view,model.getOffsetAt(view.getPosition()),model.getValue()];
};
`;
 }
};

async function hintBehavior(browser,base,width,variant,auto){
 const mobile=width<768;
 const context=await browser.newContext({viewport:{width,height:mobile?844:900},isMobile:mobile,hasTouch:mobile,colorScheme:'light'});
 const page=await context.newPage(), hint='UniqueFixtureHint', doc='Fixture documentation for the selected symbol', sig='FixtureCall(value: number)';
 let current=variant.source,revision=0,reads=[];
 try{
  if(!auto)await page.addInitScript(name=>localStorage.setItem(name,JSON.stringify({autoCompletion:false,autoSignature:false,autoDocumentation:false})),key);
  await page.routeWebSocket(url=>url.pathname.startsWith('/editor-ws/'),route=>route.onMessage(payload=>{
   const m=JSON.parse(payload.toString()),send=value=>route.send(JSON.stringify(value));
   if(!m.op)send({type:'ready',role:'writer'});
   else if(m.op==='read')send({type:'state',name:m.name,rev:revision,text:current});
   else if(m.op==='update'){current=m.text;send({type:'ack',name:m.name,rev:++revision});}
   else if(m.id){
    reads.push(m.op);
    const data=m.op==='completion'?[{label:hint,token:'hint-token-'+String(m.offset),kind:2}]:
     m.op==='resolve'?{documentation:doc}:
     m.op==='signature'?{activeSignature:0,activeParameter:0,signatures:[{label:sig,parameters:[{label:'value: number'}]}]}:null;
    send({type:'result',id:m.id,rev:revision,data});
   }
  }));
  const {editor,input,errors}=await actualAttempt(page,base,variant,current,'light',0,mobile,true);
  const completion=page.locator(mobile?'.cm-tooltip-autocomplete':'.suggest-widget.visible').first();
  const hintOption=(mobile?completion.locator('li[role=option]'):completion).getByText(hint,{exact:true});
  const docs=page.getByText(doc,{exact:true}).first();
  const signature=page.locator(mobile?'.editor-signature-help':'.parameter-hints-widget.visible').filter({hasText:sig}).first();
  await goToEntry(page,input);
  if(auto){
   const started=performance.now();
   await page.keyboard.type('Unique');
   await hintOption.waitFor({timeout:10000});
   const completionMs=performance.now()-started;
   await docs.waitFor({timeout:10000});
   const docsMs=performance.now()-started;
   await page.keyboard.press('Escape');
   await completion.waitFor({state:'hidden'});
   await page.keyboard.type('FixtureCall(');
   await signature.waitFor({timeout:10000});
   await page.keyboard.press('Escape');
   // Native Chromium composition: a provisional IME fragment is not an auto-popup trigger.
   await goToEntry(page,input);
   await input.evaluate(node=>{
    window.__nativeImeEnds=0;
    node.addEventListener('compositionend',()=>{window.__nativeImeEnds++;});
   });
   const cdp=await context.newCDPSession(page);
   reads=[];
   await cdp.send('Input.imeSetComposition',{text:'zhong',selectionStart:5,selectionEnd:5});
   await page.waitForTimeout(250);
   assert(!reads.includes('completion')&&!reads.includes('signature'),'provisional IME text must not send hint requests');
   await cdp.send('Input.insertText',{text:'中'});
   await page.waitForFunction(()=>window.__nativeImeEnds>0);
   await page.waitForFunction(async m=>(await window.__prefsEngine(m))[2].includes('中'),mobile);
   await cdp.detach();
   await page.keyboard.press('Escape');
   // Exercise control-plane updates with an editor that has just finished real IME handling.
   const settingsButton=page.locator('.java-file-workspace').first().getByRole('button',{name:'编辑器设置',exact:true});
   await settingsButton.click();
   const dialog=page.getByRole('dialog',{name:'编辑器设置',exact:true});
   await dialog.getByRole('checkbox',{name:'键入时显示补全',exact:true}).uncheck();
   await dialog.getByRole('button',{name:'完成',exact:true}).click();
   await dialog.waitFor({state:'hidden'});
   await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='编辑器设置');
   // Close restores the real trigger focus asynchronously. Return to the visible
   // editor by pointer, then use real keys to enter a new blank line.
   await editor.locator(mobile?'.cm-line':'.view-line').nth(3).click({position:{x:10,y:7}});
   await page.keyboard.press('End');
   await page.keyboard.press('Enter');
   const model=await page.evaluate(async m=>{
    const [,pos,text]=await window.__prefsEngine(m);
    return text.slice(text.lastIndexOf('\n',pos-1)+1,text.indexOf('\n',pos));
   },mobile);
   assert.equal(model.trim(),'','post-IME manual probe starts on a blank line');
   reads=[];
   await page.keyboard.press('Control+Space');
   await hintOption.waitFor({timeout:10000});
   assert.deepEqual(errors,[]);
   console.log(JSON.stringify({width,language:variant.file,completionMs,docsMs,fixture:'native browser, isolated WS analyzer replies'}));
   return;
  }
  reads=[];
  await page.keyboard.type('Unique');
  await page.waitForTimeout(750);
  assert(!reads.includes('completion'),'completion does not fire on ordinary typing while disabled');
  assert(!await completion.isVisible());
  // Capture the actual key and source at the cursor, so failures distinguish
  // viewport focus, Monaco filtering, native command dispatch and the WS reply.
  await input.evaluate(node=>{window.__manualHintProbe=[];node.addEventListener('keydown',e=>
   window.__manualHintProbe.push({key:e.key,control:e.ctrlKey,code:e.code}),true);});
  await page.keyboard.press('Control+Space');
  try{await hintOption.waitFor({timeout:10000});}
  catch(e){
   const evidence=await page.evaluate(async m=>{
    const [,where,source]=await window.__prefsEngine(m);
    return {nearCursor:source.slice(Math.max(0,where-24),where+4),keys:window.__manualHintProbe,
     focus:document.activeElement?.className,windowFocus:document.hasFocus()};
   },mobile);
   throw new Error('manual completion '+JSON.stringify({width,language:variant.file,reads,evidence}),{cause:e});
  }
  assert(!await docs.isVisible(),'documentation does not expand automatically while disabled');
  if(mobile){
   await page.getByRole('button',{name:'显示文档',exact:true}).click();
  }else await page.keyboard.press('Control+Space');
  await docs.waitFor({timeout:10000});
  await page.keyboard.press('Escape');
  await completion.waitFor({state:'hidden'});
  reads=[];
  await page.keyboard.type('FixtureCall(');
  await page.waitForTimeout(750);
  assert(!reads.includes('signature'),'signature does not fire on trigger characters while disabled');
  await page.keyboard.press('Control+Shift+Space');
  await signature.waitFor({timeout:10000});
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({width,language:variant.file,manual:true,fixture:'native browser, isolated WS analyzer replies'}));
 }finally{await context.close();}
}

async function looks(page,mobile,scheme,size,font){
 const line=mobile?'.cm-scroller':'.desktop-code-editor .view-line';
 await page.waitForFunction(({line,scheme,size,font})=>{
  const element=document.querySelector(line),palette=document.querySelector('.sc-code-palette');
  if(!element||!palette)return false;
  const computed=getComputedStyle(element);
  return palette.dataset.codeScheme===scheme&&computed.fontSize===size+'px'&&computed.fontFamily.includes(font);
 },{line,scheme,size,font},{timeout:10000});
}

async function runCase(browser,base,width,artifacts){
 const mobile=width<768;
 const context=await browser.newContext({viewport:{width,height:mobile?690:800},isMobile:mobile,hasTouch:mobile,colorScheme:'light'});
 const page=await context.newPage();
 try{
  let opens=0,updates=0,revision=0,current=variants.java.source;
  const externalFonts=[],failedFonts=[];
  page.on('request',r=>{if(r.resourceType()==='font'&&new URL(r.url()).origin!==base)externalFonts.push(r.url());});
  page.on('response',r=>{if(r.request().resourceType()==='font'&&r.status()>=400)failedFonts.push(r.status());});
  await page.routeWebSocket(url=>url.pathname.startsWith('/editor-ws/'),route=>{
   opens++;
   route.onMessage(data=>{
    const m=JSON.parse(data.toString()),send=r=>route.send(JSON.stringify(r));
    if(!m.op)send({type:'ready',role:'writer'});
    else if(m.op==='read')send({type:'state',name:m.name,rev:revision,text:current});
    else if(m.op==='update'){current=m.text;updates++;send({type:'ack',name:m.name,rev:++revision});}
    else if(m.id)send({type:'unavailable',id:m.id});
   });
  });
  const {editor,input,errors}=await actualAttempt(page,base,variants.java,current,'light',0,mobile,true);
  await page.waitForFunction(()=>typeof window.__prefsEngine==='function');
  const workspace=page.locator('.java-file-workspace').first();
  const button=workspace.getByRole('button',{name:'编辑器设置',exact:true});
  const dialog=page.getByRole('dialog',{name:'编辑器设置',exact:true});
  const font=dialog.getByRole('combobox',{name:'字体',exact:true});
  const size=dialog.getByRole('spinbutton',{name:'字体大小（像素）',exact:true});
  const slider=dialog.getByRole('slider',{name:'字体大小滑块',exact:true});
  const shortcut=dialog.getByText('快捷键提示',{exact:true});
  const help=dialog.locator('.editor-shortcuts');
  async function openShortcuts(){
   if(!await help.evaluate(el=>el.open)){
    await shortcut.focus();
    await page.keyboard.press('Enter');
   }
   await help.getByText('查看参数与重载',{exact:true}).waitFor();
   assert.match(await help.innerText(),/macOS 也可用 ⌘ \+ P/);
   assert.match(await help.innerText(),/语言服务可用、光标位于函数调用内时显示/);
   assert.match(await help.innerText(),/macOS 的 Monaco/);
  }
  async function setSize(next){
   await size.fill(String(next));
   await size.press('Enter');
  }
  const autoFields=['键入时显示补全','键入时显示参数与重载','自动展开补全文档'].map(name=>dialog.getByRole('checkbox',{name,exact:true}));
  const theme=dialog.getByRole('combobox',{name:'编辑器配色',exact:true});
  const siteTheme=dialog.getByRole('combobox',{name:'全站主题',exact:true});
  async function checkThemeChoices(){
   assert.equal(await siteTheme.count(),0,'global theme no longer has a control inside editor settings');
   assert.deepEqual(await theme.locator('option').allTextContents(),['跟随全站','深色','浅色']);
  }
  assert.equal(await workspace.getByRole('combobox',{name:'编辑器主题',exact:true}).count(),0);

  await looks(page,mobile,'light',14,'ui-monospace');
  const target=await button.boundingBox();
  assert(target.width>=44&&target.height>=44,'touch/keyboard gear target width and height');
  await goToEntry(page,input);
  await page.keyboard.type('local_pref_probe');
  await hasEditorText(editor,mobile,'local_pref_probe');
  const edited=await page.evaluate(async m=>{
   window.__prefsOriginal=await window.__prefsEngine(m);
   return window.__prefsOriginal.slice(1);
  },mobile);
  assert(edited[1].includes('local_pref_probe')&&opens===1);

  await button.click();
  await dialog.waitFor();
  await checkThemeChoices();
  assert.equal(await theme.locator('option[value=kenvix-dark]').textContent(),'深色');
  const bounds=await dialog.boundingBox(),screen=page.viewportSize();
  assert(bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=screen.width&&bounds.y+bounds.height<=screen.height);
  assert.equal(await button.getAttribute('aria-expanded'),'true');
  await font.selectOption('jetbrains-mono');
  await openShortcuts();
  const helpBounds=await dialog.boundingBox();
  const body=dialog.locator('.editor-preferences-body');
  assert(helpBounds.width<screen.width&&helpBounds.height<screen.height);
  if(!mobile)assert(helpBounds.width>=550,'settings dialog uses comfortable desktop width');
  assert(await body.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'no sideways scrolling');
  const doneBounds=await dialog.getByRole('button',{name:'完成'}).boundingBox();
  assert(doneBounds.y+doneBounds.height<=screen.height,'footer stays in the viewport');
  await shortcut.press('Space');
  assert.equal(await help.evaluate(el=>el.open),false);
  await size.fill('');
  assert.equal(await size.inputValue(),'','number field can be cleared');
  await size.press('3');
  assert.equal(await size.inputValue(),'3','the first digit is not clamped while typing');
  await size.press('6');
  assert.equal(await size.inputValue(),'36');
  assert.equal(await slider.inputValue(),'14','draft does not resize before commit');
  await size.press('Enter');
  await looks(page,mobile,'light',36,'JetBrains Mono');
  assert.equal(await slider.inputValue(),'36');
  await size.fill('3');
  await font.focus();
  assert.equal(await size.inputValue(),'12','blur enforces the lower bound');
  await setSize(99);
  assert.equal(await size.inputValue(),'36','upper bound is enforced');
  await setSize(12.5);
  assert.equal(await size.inputValue(),'36','fractional value leaves last valid size');
  await setSize('');
  assert.equal(await size.inputValue(),'36','empty field leaves last valid size');
  await size.fill('3');
  const sliderBounds=await slider.boundingBox();
  await page.mouse.click(sliderBounds.x+sliderBounds.width*0.53,sliderBounds.y+sliderBounds.height/2);
  const clickedSize=Number(await slider.inputValue());
  assert(clickedSize>18&&clickedSize<31,'pending invalid input does not replace clicked slider size');
  assert.equal(await size.inputValue(),String(clickedSize));
  await slider.focus();
  await slider.press('End');
  assert.equal(await size.inputValue(),'36');
  await looks(page,mobile,'light',36,'JetBrains Mono');
  await theme.selectOption('kenvix-dark');
  await looks(page,mobile,'dark',36,'JetBrains Mono');
  assert.equal(await page.evaluate(()=>document.documentElement.getAttribute('data-theme')),'light');
  assert.deepEqual(await page.evaluate(name=>JSON.parse(localStorage.getItem(name)),key),
   {fontFamily:'jetbrains-mono',fontSize:36,theme:'kenvix-dark',autoCompletion:true,autoSignature:true,autoDocumentation:true});
  for(const field of autoFields)assert(await field.isChecked());
  await autoFields[0].uncheck();
  assert(await autoFields[1].isChecked());
  await autoFields[1].uncheck();
  assert(await autoFields[2].isChecked());
  await autoFields[2].uncheck();
  assert.deepEqual(await page.evaluate(name=>{const p=JSON.parse(localStorage.getItem(name));return [p.autoCompletion,p.autoSignature,p.autoDocumentation]},key),[false,false,false]);

  await dialog.getByRole('button',{name:'完成'}).click();
  await dialog.waitFor({state:'hidden'});
  assert(await button.evaluate(el=>el===document.activeElement));
  assert(await page.evaluate(async m=>{
   const actual=await window.__prefsEngine(m),old=window.__prefsOriginal;
   return actual[0]===old[0]&&actual[1]===old[1]&&actual[2]===old[2];
  },mobile),'same active editor, caret and edited text');
  assert.equal(opens,1,'preference update must not reopen editor WebSocket');

  // Restore text focus without moving its cursor; verify actual editor Undo/history.
  await input.focus();
  await page.keyboard.press('Control+z');
  if((await page.evaluate(async m=>(await window.__prefsEngine(m))[2],mobile)).includes('local_pref_probe')){
   await page.keyboard.press('Control+z');
  }
  await page.waitForFunction(async m=>!(await window.__prefsEngine(m))[2].includes('local_pref_probe'),mobile);
  assert(opens===1&&updates>0);

  // This component-only fixture has no site navigation. The workspace fixture tests
  // the real footer/topbar theme control; here establish a separate global state.
  await page.evaluate(()=>window.__prefsSiteTheme('dark'));
  await workspace.getByRole('button',{name:'全屏编辑'}).click();
  await button.click();
  await dialog.waitFor();
  assert(await dialog.evaluate(el=>el.matches(':modal')));
  await checkThemeChoices();
  await theme.selectOption('light');
  await openShortcuts();
  await looks(page,mobile,'light',36,'JetBrains Mono');
  assert.equal(await page.evaluate(()=>document.documentElement.getAttribute('data-theme')),'dark');
  if(artifacts)await page.screenshot({path:path.join(artifacts,`prefs-${width}-fullscreen.png`)});
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await workspace.getByRole('button',{name:'退出全屏'}).waitFor();
  await button.focus();
  await page.keyboard.press('Escape');
  await workspace.getByRole('button',{name:'全屏编辑'}).waitFor();

  await page.reload();
  await looks(page,mobile,'light',36,'JetBrains Mono');
  await button.click();
  assert.equal(await size.inputValue(),'36');
  assert.equal(await slider.inputValue(),'36');
  assert.equal(await font.inputValue(),'jetbrains-mono');
  assert.equal(await theme.inputValue(),'light');
  await checkThemeChoices();
  for(const field of autoFields)assert.equal(await field.isChecked(),false);
  assert.equal(await page.evaluate(()=>document.documentElement.getAttribute('data-theme')),'dark');
  await dialog.getByRole('button',{name:'恢复默认'}).click();
  await looks(page,mobile,'dark',14,'ui-monospace');
  assert.deepEqual(await page.evaluate(name=>JSON.parse(localStorage.getItem(name)),key),
   {fontFamily:'system',fontSize:14,theme:'site',autoCompletion:true,autoSignature:true,autoDocumentation:true});
  for(const field of autoFields)assert(await field.isChecked());
  await dialog.getByRole('button',{name:'完成'}).click();
  await page.evaluate(()=>window.__prefsSiteTheme('light'));
  await looks(page,mobile,'light',14,'ui-monospace');

  if(width===1440){
   const second=await context.newPage();
   await second.goto(base+'/tests/code_editor_mock.html?workspace=1');
   await looks(second,false,'light',14,'ui-monospace');
   await button.click();
   await setSize(18);
   await looks(second,false,'light',18,'ui-monospace');
   const otherOrigin=new URL(base);otherOrigin.hostname='localhost';
   const other=await context.newPage();
   await other.goto(otherOrigin.origin+'/tests/code_editor_mock.html?workspace=1');
   await looks(other,false,'light',14,'ui-monospace');
   assert.equal(await other.evaluate(name=>localStorage.getItem(name),key),null,'second origin cannot read the preference');
  }

  assert.deepEqual(errors,[]);
  assert.deepEqual(externalFonts,[]);
  assert.deepEqual(failedFonts,[]);
  console.log(`PASS width=${width} engine=${mobile?'CodeMirror':'Monaco'}: shortcut help, 12–36 px slider/typing, live typography/palette, modal full-screen Escape, text/caret/undo and WS preserved, storage reload/reset, no external fonts`);
 }finally{await context.close();}
}

(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-preferences-test-'));
 const artifacts=process.env.SMARTCOURSE_EDITOR_ARTIFACT_DIR;
 if(artifacts)fs.mkdirSync(artifacts,{recursive:true});
 const root=path.resolve(__dirname,'..');
 const dependencies=fs.realpathSync(path.join(root,'node_modules'));
 const vite=await createServer({configFile:false,root,cacheDir,plugins:[fixturePlugin,editorScript,react()],
  optimizeDeps:{entries:['tests/code_editor_mock.html']},server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[root,dependencies]}}});
 let browser;
 try{
  await vite.listen();
  const base='http://127.0.0.1:'+vite.httpServer.address().port;
  browser=await chromium.launch({headless:true,...(process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE?
   {executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE}:{})});
  await immediateSelectedDetails(browser,base,artifacts);
  for(const width of [1440,320,390])await runCase(browser,base,width,artifacts);
  for(const width of [1440,390])for(const variant of Object.values(variants))for(const auto of [true,false])await hintBehavior(browser,base,width,variant,auto);
 }finally{await browser?.close();await vite.close();fs.rmSync(cacheDir,{force:true,recursive:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
