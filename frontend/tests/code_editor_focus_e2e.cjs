'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {variants,tailCode,fixturePlugin,actualAttempt,goToEntry,popup,geometry,hasEditorText}=require('./code_editor_viewport_e2e.cjs');

async function keyFocusState(page,editor,input,workspace,height,where){
 const observed=await page.evaluate(height=>{
  const w=document.querySelector('.java-editor-focus-mode'),host=w.querySelector('.desktop-code-editor,.cm-editor');
  const r=w.getBoundingClientRect(),e=host.getBoundingClientRect(),hit=document.elementFromPoint(3,3);
  const visible=[...w.children].filter(n=>getComputedStyle(n).display!=='none').map(n=>n.className);
  const outside=w.parentElement;
  return {same:window.preFocusEditor===host,top:r.top,bottom:r.bottom,height,
   editorHeight:e.height,inside:w===hit||w.contains(hit),focused:host.contains(document.activeElement),
   visible,bodyLocked:document.body.style.overflow==='hidden'&&document.documentElement.style.overflow==='hidden',
   outsideInert:[...outside.children].filter(n=>n!==w).every(n=>n.inert)};
 },height);
 assert(observed.same&&observed.inside&&observed.focused&&observed.bodyLocked&&observed.outsideInert,where+JSON.stringify(observed));
 assert(observed.top>=-1&&observed.bottom<=height+1&&observed.editorHeight>=height-120,where+JSON.stringify(observed));
 assert.deepEqual(observed.visible,['java-files-toolbar','java-workspace-editor-stage'],where+JSON.stringify(observed));
 assert(await input.evaluate(el=>el===document.activeElement||el.contains(document.activeElement)));
 await workspace.getByRole('button',{name:'退出全屏'}).waitFor();
 console.log(where,JSON.stringify(observed));
}
async function requireFullPopup(page,mobile){
 const g=await geometry(page,mobile);
 assert(g.rows.length&&g.rows[0].top>=0&&g.rows[0].bottom<=page.viewportSize().height,JSON.stringify(g));
 for(const row of g.rows)assert.deepEqual(row.hit,[true,true],JSON.stringify(g));
 return g;
}
async function main(){
 const {createServer}=await import('vite');
 const {default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-editor-focus-test-'));
 const artifacts=path.resolve(process.env.SMARTCOURSE_EDITOR_ARTIFACT_DIR||cacheDir);
 fs.mkdirSync(artifacts,{recursive:true});
 const focusFixture={
  name:'editor-focus-signature-fixture',enforce:'pre',
  transform(source,id){
   if(id.replaceAll('\\','/').endsWith('/tests/code_editor_mock.tsx')){
    return source+"\nwindow.__installPopupSignatureFixture=async()=>{const m=await import('monaco-editor/esm/vs/editor/editor.api');m.languages.registerSignatureHelpProvider('java',{signatureHelpTriggerCharacters:['('],provideSignatureHelp(){return {value:{signatures:[{label:'fixture(int n)',parameters:[{label:'int n'}]}],activeSignature:0,activeParameter:0},dispose(){}}}});};\n";
   }
  }
 };
 const vite=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,plugins:[fixturePlugin,focusFixture,react()],
  optimizeDeps:{entries:['tests/code_editor_mock.html']},server:{host:'127.0.0.1',port:0,hmr:false}});
 let browser;
 try{
  await vite.listen();
  const base='http://127.0.0.1:'+vite.httpServer.address().port;
  browser=await chromium.launch({headless:true,...(process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE?
                                             {executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE}:{})});
  for(const s of [{lang:'java',width:1440,height:500,theme:'light',tail:true},
                  {lang:'java',width:390,height:760,mobile:true,theme:'light',tail:true},
                  {lang:'kotlin',width:1440,height:550,theme:'dark'},
                  {lang:'python',width:1440,height:550,theme:'dark'}]){
   const p=await browser.newPage({viewport:{width:s.width,height:s.height},colorScheme:s.theme,
      hasTouch:!!s.mobile,isMobile:!!s.mobile});
   const v=variants[s.lang],kind=s.lang+(s.mobile?'-mobile':'-desktop');
   try{
    const source=s.tail?tailCode:v.source;
    let opens=0,updates=0,revision=0,current=source;
    await p.routeWebSocket(url=>url.pathname.startsWith('/editor-ws/'),route=>{
     opens++;
     route.onMessage(data=>{
      const message=JSON.parse(data.toString()),send=reply=>route.send(JSON.stringify(reply));
      if(!message.op)send({type:'ready',role:'writer'});
      else if(message.op==='read')send({type:'state',name:message.name,rev:revision,text:current});
      else if(message.op==='update'){current=message.text;updates++;send({type:'ack',name:message.name,rev:++revision});}
      else if(message.id)send({type:'unavailable',id:message.id});
     });
    });
    const {editor,input,errors}=await actualAttempt(p,base,v,source,s.theme,0,s.mobile,true);
    for(let i=0;i<20&&opens===0;i++)await p.waitForTimeout(75);
    assert.equal(opens,1,'attempt opened its editor gateway exactly once');
    const workspace=p.locator('.java-file-workspace').first();
    const open=workspace.getByRole('button',{name:'全屏编辑'});
    await goToEntry(p,input);
    await p.keyboard.type('prefocus_probe');
    await hasEditorText(editor,s.mobile,'prefocus_probe');
    await p.evaluate(()=>window.scrollTo(0,90));
    await open.scrollIntoViewIfNeeded();
    const start=await p.evaluate(()=>{
      window.preFocusEditor=document.querySelector('.desktop-code-editor,.cm-editor');
      return {scroll:window.scrollY};
    });
    assert(start.scroll>0,'check restoration from a genuinely scrolled page');
    s.mobile?await open.tap():await open.click();
    await keyFocusState(p,editor,input,workspace,s.height,kind+' focus');
    await p.keyboard.type('_kept');
    await hasEditorText(editor,s.mobile,'prefocus_probe_kept');
    await p.keyboard.press('Control+z');
    if(await editor.locator(s.mobile?'.cm-line':'.view-line').filter({hasText:'prefocus_probe'}).count())await p.keyboard.press('Control+z');
    await p.waitForFunction(()=>!Array.from(document.querySelectorAll('.view-line,.cm-line')).some(x=>x.textContent.includes('prefocus_probe')));
    await workspace.getByRole('button',{name:'退出全屏'}).focus();
    for(let i=0;i<6;i++){
     await p.keyboard.press('Tab');
     assert(await p.evaluate(()=>document.activeElement===document.body||
       document.querySelector('.java-editor-focus-mode').contains(document.activeElement)),
       'Tab must never reach hidden background controls');
    }

    await goToEntry(p,input);
    const {list}=await popup(p,v.prefix,s.mobile);
    const top=await requireFullPopup(p,s.mobile);
    await p.screenshot({path:path.join(artifacts,kind+'-focus-top.png'),animations:'disabled'});
    await p.keyboard.press('Escape');
    await list.waitFor({state:'hidden'});
    assert(await workspace.getByRole('button',{name:'退出全屏'}).isVisible(),'First Escape dismisses completion only');
    assert(await input.evaluate(el=>el===document.activeElement||el.contains(document.activeElement)));

    if(s.tail){
     await goToEntry(p,input,true);
     const {list:tailList}=await popup(p,v.prefix,s.mobile);
     const tail=await requireFullPopup(p,s.mobile);
     assert(tail.widget.y>top.widget.y,'completion at the last editable area is below the initial location');
     await p.screenshot({path:path.join(artifacts,kind+'-focus-tail.png'),animations:'disabled'});
     await p.keyboard.press('Escape');
     await tailList.waitFor({state:'hidden'});
    }
    if(s.lang==='java'&&!s.mobile){
     // Only the widget lifecycle is tested here, not actual Java language-service semantics.
     await p.evaluate(()=>window.__installPopupSignatureFixture());
     await p.keyboard.press('End');
     await p.keyboard.type('fixture(');
     const sig=p.locator('.parameter-hints-widget.visible');
     await sig.waitFor({state:'visible'});
     assert((await sig.textContent()).includes('fixture(int n)'));
     await p.keyboard.press('Escape');
     await sig.waitFor({state:'hidden'});
     assert(await workspace.getByRole('button',{name:'退出全屏'}).isVisible(),'First Escape dismisses signature only');
    }
    await p.keyboard.type('focus_mark');
    await hasEditorText(editor,s.mobile,'focus_mark');
    await p.waitForTimeout(180); // existing draft protocol debounces updates by 120 ms
    assert.equal(opens,1,'focus did not open a replacement WebSocket');
    assert(updates>0&&current.includes('focus_mark'),'typed draft crossed the same editor socket');
    if(s.mobile)await workspace.getByRole('button',{name:'退出全屏'}).tap();else await p.keyboard.press('Escape');
    await open.waitFor({state:'visible'});
    await p.waitForFunction(old=>Math.abs(window.scrollY-old)<=2,start.scroll);
    assert.equal(opens,1,'no reconnect when exiting focus');
    console.log(kind,'Tab kept out of background; restored scrollY',start.scroll,'one editor socket',opens);
    await hasEditorText(editor,s.mobile,'focus_mark');
    assert(await editor.evaluate(el=>el===window.preFocusEditor),'Exit did not replace the editor DOM');
    assert(await p.evaluate(()=>!document.body.style.overflow&&!document.documentElement.style.overflow));
    await input.focus();
    await p.keyboard.press('Control+z');
    await p.waitForFunction(()=>!Array.from(document.querySelectorAll('.view-line,.cm-line')).some(x=>x.textContent.includes('focus_mark')));
    assert.deepEqual(errors,[]);
   }finally{await p.close();}
  }
  console.log('PASS 4 real-browser focus-mode scenarios; artifacts: '+artifacts);
 }finally{if(browser)await browser.close();await vite.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1});
