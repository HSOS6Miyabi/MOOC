'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const keyboardContextMenu=process.platform==='win32'?'ContextMenu':'Shift+F10';


async function checkJavaCompletion(browser,width,artifactDir){
 const touch=width<500;
 const page=await browser.newPage({viewport:{width,height:touch?800:900},hasTouch:touch,isMobile:touch});
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 const mode=touch?'mobile':'desktop';
 try{
  await page.goto('http://127.0.0.1:5202/tests/code_editor_mock.html');
  const host=page.locator('.shared-code-editor[data-code-editor-engine="'+(touch?'codemirror':'monaco')+'"]');
  const input=host.locator(touch?'.cm-content':'textarea.inputarea');
  const value=page.getByTestId('document-value');
  await input.waitFor({state:'attached'});
  const original=await value.textContent();
  const seed=original.replace('println(42);','');
  const typed=original.replace('println(42);','printl');
  const completed=original.replace('println(42);','println');
  await input.focus();
  await page.keyboard.press('Control+End');
  for(let i=0;i<3;i++)await page.keyboard.press('ArrowUp');
  await page.keyboard.press('End');
  for(let i=0;i<'println(42);'.length;i++)await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Backspace');
  assert.equal(await value.textContent(),seed,mode+' should start from the fixture method-call prefix');
  await page.keyboard.type('printl');
  const popup=host.locator(touch?'.cm-tooltip-autocomplete':'.suggest-widget.visible');
  const item=popup.locator(touch?'li[role="option"]':'.monaco-list-row').filter({hasText:/\bprintln\b/}).first();
  await item.waitFor({state:'visible',timeout:10000});
  assert.equal(await value.textContent(),typed,'Showing suggestions must not edit source');
  await page.keyboard.press('Escape');
  await popup.waitFor({state:'hidden'});
  assert.equal(await value.textContent(),typed,mode+' dismissal should preserve source');
  await page.keyboard.press('Control+Space');
  await item.waitFor({state:'visible',timeout:10000});
  const bounds=await popup.boundingBox();
  assert(bounds&&bounds.x>=-1&&bounds.y>=-1&&bounds.x+bounds.width<=width+1&&bounds.y+bounds.height<=page.viewportSize().height+1,mode+' suggestions should fit the viewport');
  await page.screenshot({path:path.join(artifactDir,'smartcourse-java-completion-'+mode+'.png'),animations:'disabled'});
  if(touch)await item.tap();
  else{
   const selected=popup.locator('.monaco-list-row.focused');
   assert.match(await selected.textContent(),/\bprintln\b/,'Keyboard selection should focus println for the unambiguous prefix');
   await page.keyboard.press('Enter');
  }
  await page.waitForFunction(expected=>{
   const actual=document.querySelector('[data-testid="document-value"]')?.textContent;
   return actual===expected;
  },completed,{timeout:10000});
  await popup.waitFor({state:'hidden'});
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
}

async function checkWorkspaceActions(browser,width,artifacts){
 const touch=width<500;
 const page=await browser.newPage({viewport:{width,height:touch?800:900},isMobile:touch,hasTouch:touch});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(()=>{window.testClipboard={text:'',writes:0,reads:0};Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
  writeText:async t=>{window.testClipboard.text=t;window.testClipboard.writes++;},readText:async()=>{window.testClipboard.reads++;return window.testClipboard.text;}
 }});});
 const base='http://127.0.0.1:5202/tests/code_editor_mock.html?workspace=1';
 const input=page.locator(touch?'.cm-content':'.monaco-editor textarea.inputarea'),menu=page.getByRole('group',{name:'编辑菜单'}),work=page.locator('.java-file-workspace');
 const named=(name)=>page.getByRole('button',{name,exact:true});
 const files=async()=>JSON.parse(await page.getByTestId('workspace-files').textContent());
 const showMenu=async(readonly=false)=>{
  if(touch)await named(readonly?'查看与复制':'编辑操作').tap();else{await input.focus();await page.keyboard.press(keyboardContextMenu);}
  await (readonly?page.getByRole('group',{name:'查看与复制菜单',exact:true}):menu).waitFor();
 };
 try{
  await page.goto(base);await input.waitFor({state:'attached'});
  // A search/auxiliary field inside the wrapper is not editor text. Its native
  // menu keys must not open the code-only actions (including on a touch viewport).
  await page.evaluate(()=>{
   const auxiliary=document.createElement('input');auxiliary.id='editor-auxiliary-test';
   document.querySelector('.code-command-surface').append(auxiliary);
   window.auxiliaryMenuKeys=[];
   window.addEventListener('keydown',e=>{if(e.target===auxiliary&&(e.key==='F10'||e.key==='ContextMenu'))setTimeout(()=>window.auxiliaryMenuKeys.push([e.isTrusted,e.defaultPrevented]),0);},true);
  });
  const auxiliary=page.locator('#editor-auxiliary-test');
  await auxiliary.focus();await page.keyboard.press(keyboardContextMenu);
  await page.waitForFunction(()=>window.auxiliaryMenuKeys.length===1);
  assert.deepEqual(await page.evaluate(()=>window.auxiliaryMenuKeys[0]),[true,false]);
  assert.equal(await menu.count(),0,'the non-code field must not show the editor action menu');
  await auxiliary.click({button:'right'});
  assert.equal(await menu.count(),0,'right click in a non-code field stays native');
  await auxiliary.evaluate(el=>el.remove());
  const before=await files(),doc=work.locator('.shared-code-editor'),key=await doc.getAttribute('data-code-document');
  assert.equal(await page.getByLabel('新文件名').count(),0);
  const active=named(before[0].name),newButton=named('新建');
  const workspaceTab=await active.boundingBox(),nb=await newButton.boundingBox();assert(Math.abs(workspaceTab.y-nb.y)<18);
  await newButton.click();const nameInput=page.getByLabel('新文件名');assert(await nameInput.evaluate(e=>e===document.activeElement));
  await nameInput.fill('../no.java');await nameInput.press('Enter');await page.getByRole('alert').filter({hasText:'请输入有效的 .java 文件路径。'}).waitFor();
  await nameInput.fill(before[1].name);await nameInput.press('Enter');await page.getByText('同名文件已存在，请换一个名称。').waitFor();
  await nameInput.press('Escape');assert.deepEqual(await files(),before);
  await input.focus();await page.keyboard.press('Control+Home');await page.keyboard.press('ArrowRight');
  if(touch)await named('重命名 '+before[0].name).tap();else await active.click({button:'right'});
  let rename=page.getByRole('dialog',{name:'重命名 Java 文件',exact:true}).getByLabel('文件名',{exact:true});await rename.fill('Renamed.java');await rename.press('Enter');
  assert.equal(await doc.getAttribute('data-code-document'),key);
  assert.equal((await files())[0].content,before[0].content);
  await input.focus();await page.keyboard.type('X');
  await page.waitForFunction(()=>JSON.parse(document.querySelector('[data-testid=workspace-files]').textContent)[0].content.includes('X'),null,{timeout:5000});
  assert.equal((await files())[0].content,before[0].content.slice(0,1)+'X'+before[0].content.slice(1),'Renaming keeps the '+(touch?'mobile':'desktop')+' editor cursor');
  await newButton.click();await nameInput.fill('Add.java');await nameInput.press('Enter');assert.equal((await files())[2].name,'Add.java');
  await input.focus();await page.keyboard.type('new text');
  if(!touch){await page.locator('.monaco-editor .view-lines').click({button:'right',position:{x:12,y:8}});await menu.waitFor();await menu.getByRole('button',{name:'全选'}).click();}
  else {await showMenu();await named('全选').click();}
  await showMenu();await named('复制').click();assert.equal(await page.evaluate(()=>window.testClipboard.text),'new text');
  await page.evaluate(()=>{window.testClipboard.text='changed';});await showMenu();await named('粘贴').click();
  await page.waitForFunction(()=>JSON.parse(document.querySelector('[data-testid=workspace-files]').textContent)[2].content==='changed');
  await named('Add.java').focus();await page.keyboard.press('F2');await rename.waitFor();await rename.press('Escape');
  await newButton.click();
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'Viewport should not overflow');
  await page.screenshot({path:path.join(artifacts,'smartcourse-file-toolbar-'+(touch?'mobile':'desktop')+'.png'),animations:'disabled'});
  for(const flag of ['restricted','readonly','browser']){
   await page.goto(base+'&'+flag+'=1');await input.waitFor({state:'attached'});
   if(flag==='browser'){await input.focus();await page.keyboard.press(keyboardContextMenu);assert.equal(await menu.count(),0);assert.equal(await named('编辑操作').count(),0);continue;}
   if(flag==='restricted'){
    await input.focus();await page.keyboard.press('Control+a');await page.keyboard.press('Control+c');await page.keyboard.press('Control+v');
    const blocked=await input.evaluate(el=>['copy','cut','paste'].every(type=>!el.dispatchEvent(new Event(type,{bubbles:true,cancelable:true}))));
    assert(blocked,'Clipboard events must be blocked by exam controls');
   }else assert.equal(await newButton.count(),0);
   await showMenu(flag==='readonly');assert(await named('粘贴').isDisabled());
   if(flag==='restricted')assert(await named('复制').isDisabled());
   assert.equal(await page.evaluate(()=>window.testClipboard.reads+window.testClipboard.writes),0);assert.deepEqual(await files(),before);
  }
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
}

async function checkActualAttempt(browser,width,artifacts){
 const touch=width<500,page=await browser.newPage({viewport:{width,height:touch?800:900},hasTouch:touch,isMobile:touch});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));let mode='permitted';const audit=[];
 await page.addInitScript(()=>{window.clipReads=0;Object.defineProperty(navigator,'clipboard',{configurable:true,value:{readText:async()=>{window.clipReads++;throw new DOMException('Denied','NotAllowedError');},writeText:async()=>{throw Error('unexpected write');}}});});
 await page.route('**/api/v1/**',route=>{
  const req=route.request(),p=new URL(req.url()).pathname;
  const data=p.endsWith('/events')?(audit.push(req.postDataJSON().kind),{}):{
   id:'mock-attempt',title:'Java 练习',mode:'exam',status:'working',can_manage:false,deadline:new Date(Date.now()+3600000).toISOString(),
   config:{single_session:false,require_fullscreen:false,restrict_browser:mode==='browser',disable_copy_paste:mode==='clipboard'},
   questions:[{id:'q1',type:'java',points:10,prompt:'补充下面的方法',entrypoint:'Main',starter_files:[{name:'Solution.java',content:'class Solution {}'}]}],answers:{}
  };
  return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
 });
 try{
  for(mode of ['permitted','clipboard','browser']){
   await page.goto('http://127.0.0.1:5202/tests/code_editor_mock.html?attempt=1&mode='+mode);
   const editor=page.locator(touch?'.cm-content':'.monaco-editor textarea.inputarea'),button=(name)=>page.getByRole('button',{name,exact:true}),menu=page.getByRole('group',{name:'编辑菜单'});
   await editor.waitFor({state:'attached'});await editor.focus();
   if(mode==='browser'){
    const canceled=await editor.evaluate(el=>!el.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true})));
    assert(canceled);assert.equal(await menu.count(),0);assert.equal(await button('编辑操作').count(),0);
    await page.waitForTimeout(100);assert(audit.includes('context_menu_blocked'));continue;
   }
   if(mode==='clipboard'){
    await page.keyboard.press('Control+a');await page.keyboard.press('Control+c');await page.keyboard.press('Control+v');
    const refused=await editor.evaluate(el=>['copy','paste','cut'].every(type=>!el.dispatchEvent(new Event(type,{bubbles:true,cancelable:true}))));
    assert(refused);
   }
   if(touch)await button('编辑操作').tap();else await page.keyboard.press(keyboardContextMenu);
   await menu.waitFor();
   if(mode==='clipboard'){
    assert(await button('复制').isDisabled());assert(await button('粘贴').isDisabled());
    assert.equal(await page.evaluate(()=>window.clipReads),0);assert(audit.includes('paste_blocked')&&audit.includes('copy_blocked'));
   }else{
    await button('粘贴').click();await page.getByText(/浏览器未允许访问剪贴板/).waitFor();assert.equal(await page.evaluate(()=>window.clipReads),1);
    const files=page.locator('.java-file-workspace');await files.getByRole('button',{name:'新建',exact:true}).click();await files.getByLabel('新文件名').waitFor();
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
    await page.screenshot({path:path.join(artifacts,'smartcourse-attempt-toolbar-'+(touch?'mobile':'desktop')+'.png'),animations:'disabled'});
   }
  }
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
}

async function main(){
 const {createServer}=await import('vite');
 const {default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-code-editor-'));
 const vite=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,
  plugins:[react()],optimizeDeps:{entries:['tests/code_editor_mock.html']},
  server:{host:'127.0.0.1',port:5202,strictPort:true,hmr:false}});
 let browser;
 try{
  await vite.listen();browser=await chromium.launch({headless:true,...(process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE?{executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE}:{})});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(30000);
  await page.goto('http://127.0.0.1:5202/tests/code_editor_mock.html');
  const host=page.locator('.shared-code-editor');
  const desktop=host.locator('.desktop-code-editor');
  await desktop.waitFor();
  const height=async locator=>(await locator.boundingBox()).height;
  assert((await height(desktop))>=480,'Desktop editor should be at least 480px high');
  const fold=desktop.locator('.codicon-folding-expanded').first();
  await fold.waitFor({state:'attached'});
  await fold.hover();
  const icon=await fold.evaluate(element=>{
   const style=getComputedStyle(element,'::before');
   return {content:style.content,border:style.borderRightWidth,transform:style.transform,text:element.textContent};
  });
  assert(!/[\uFFFD]/u.test(icon.content+icon.text),'Fold icon should not contain replacement characters');
  assert(parseFloat(icon.border)>0&&icon.transform!=='none','Fold icon should be drawn with CSS');
  await fold.click();
  await desktop.locator('.codicon-folding-collapsed,.codicon-folding-manual-collapsed').first().waitFor();
  assert(await desktop.locator('.inline-folded').count()>0,'Code should be folded');
  await desktop.locator('.codicon-folding-collapsed,.codicon-folding-manual-collapsed').first().click();
  const original=await page.getByTestId('document-value').textContent();
  await desktop.locator('textarea.inputarea').focus();
  await page.keyboard.press('Control+End');await page.keyboard.type('// desktop edit');
  await page.waitForFunction(()=>document.querySelector('[data-testid="document-value"]')?.textContent?.includes('// desktop edit'));
  const desktopValue=await page.getByTestId('document-value').textContent();
  assert(desktopValue.startsWith(original),'Desktop edit should preserve the original code');
  const resize=host.getByRole('separator');
  await resize.waitFor();
  const beforeDrag=await height(desktop),handle=await resize.boundingBox();
  await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);
  await page.mouse.down();await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2+80,{steps:8});await page.mouse.up();
  await page.waitForFunction(previous=>Number(document.querySelector('.code-resizer')?.getAttribute('aria-valuenow'))>previous,beforeDrag+30);
  const afterDrag=await height(desktop);
  assert(afterDrag>beforeDrag+30,'Dragging the separator should increase editor height');
  const draggedValue=Number(await resize.getAttribute('aria-valuenow'));
  await resize.focus();await page.keyboard.press('ArrowDown');
  await page.waitForFunction(previous=>Number(document.querySelector('.code-resizer')?.getAttribute('aria-valuenow'))>previous,draggedValue);
  const afterKey=await height(desktop);
  assert(afterKey>afterDrag,'ArrowDown should increase editor height');
  const increasedValue=Number(await resize.getAttribute('aria-valuenow'));
  await page.keyboard.press('ArrowUp');
  await page.waitForFunction(previous=>Number(document.querySelector('.code-resizer')?.getAttribute('aria-valuenow'))<previous,increasedValue);
  assert((await height(desktop))<afterKey,'ArrowUp should decrease editor height');
  assert.equal(await page.getByTestId('document-value').textContent(),desktopValue,'Resizing should preserve code');
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>document.querySelector('.code-resizer')?.getAttribute('aria-valuenow')==='560');
  await page.setViewportSize({width:390,height:800});
  const mobile=host.locator('.cm-editor');await mobile.waitFor();
  assert((await height(mobile))>=360,'Mobile editor should be at least 360px high');
  const content=mobile.locator('.cm-content');await content.click();
  await page.keyboard.press('Control+End');await page.keyboard.type('// mobile edit');
  await page.waitForFunction(()=>document.querySelector('[data-testid="document-value"]')?.textContent?.includes('// mobile edit'));
  const mobileValue=await page.getByTestId('document-value').textContent();
  assert(mobileValue.includes('// desktop edit'),'Switching to CodeMirror should preserve desktop edits');
  await page.setViewportSize({width:1440,height:900});await desktop.waitFor();
  assert.equal(await page.getByTestId('document-value').textContent(),mobileValue,'Switching back should preserve mobile edits');
  await page.goto('http://127.0.0.1:5202/tests/code_editor_mock.html?workspace=1');
  await page.getByText(/公开类型 Main 应保存在 src\/pkg\/Main.java 中/).waitFor();
  const files=page.getByTestId('workspace-files');
  const beforeFiles=JSON.parse(await files.textContent());
  await page.getByRole('button',{name:'修正文件名',exact:true}).click();
  const afterFiles=JSON.parse(await files.textContent());
  assert.equal(afterFiles[0].name,'src/pkg/Main.java','The corrected filename should preserve its directory');
  assert.equal(afterFiles[0].content,beforeFiles[0].content,'Renaming should preserve the source');
  await page.getByRole('button',{name:'src/pkg/Conflict.java',exact:true}).click();
  await page.getByText(/公开类型 Main 应保存在 src\/pkg\/Main.java 中/).waitFor();
  assert.equal(await page.getByRole('button',{name:'修正文件名',exact:true}).count(),0,'A conflicting filename must not be offered');
  assert.deepEqual(errors,[]);
  const artifactDir=path.resolve(process.env.SMARTCOURSE_EDITOR_ARTIFACT_DIR||cacheDir);
  fs.mkdirSync(artifactDir,{recursive:true});
  for(const w of [1440,390]){await checkWorkspaceActions(browser,w,artifactDir);await checkActualAttempt(browser,w,artifactDir); }
  console.log("PASS desktop/mobile files, focus, cursor, menu clipboard actions and exam/read-only policy");
  await checkJavaCompletion(browser,1440,artifactDir);
  await checkJavaCompletion(browser,390,artifactDir);
  console.log('PASS Java completion: desktop keyboard and mobile touch; screenshots: '+artifactDir);

  console.log('PASS editor folding, resizing, mobile editing, content preservation, and Java filename correction');
 }finally{if(browser)await browser.close();await vite.close();}
}
main().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
