'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {variants,actualAttempt,goToEntry,fixturePlugin}=require('./code_editor_viewport_e2e.cjs');

// The default deterministic transport fixture represents delayed provider
// replies. A local run may supply the same fields from an actual JDK helper
// result. Neither fixture executes student code or visits a live classroom.
const fixture=process.env.SMARTCOURSE_REAL_JAVA_DOCS_FIXTURE?JSON.parse(fs.readFileSync(process.env.SMARTCOURSE_REAL_JAVA_DOCS_FIXTURE,'utf8')):[
 {label:'arraycopy',kind:2,detail:'arraycopy (java.lang.Object,int,java.lang.Object,int,int)void',documentation:
  'Synthetic provider array documentation. '+Array.from({length:24},(_,i)=>'Synthetic arraycopy paragraph '+(i+1)+': independently check selected documentation text.').join('\n')},
 {label:'clearProperty',kind:2,detail:'clearProperty (java.lang.String)java.lang.String',documentation:'Synthetic provider property documentation.'},
 {label:'err',kind:5,detail:'err java.io.PrintStream',documentation:''},
];
const items=fixture.map((item,i)=>({...item,token:'selected-doc-'+i}));
const tidyText=value=>value.replace(/\s+/g,' ').trim();
// The actual provider fixture includes inline Javadoc code notation; the UI
// should show the text inside <code>, not raw {@code ...} markup.
const expectedDoc=item=>tidyText(item.documentation.replace(/\{@code\s+([^{}]+)\}/g,'$1'));
const details=(page)=>page.locator('.suggest-details-container .suggest-details').filter({visible:true});
const preference='smartcourse.editor.display.v1';

async function immediateSelectedDetails(browser,base,artifacts){
 await mobileSelectedDetails(browser,base,artifacts);
 for(const mode of ['auto','manual']){
  const context=await browser.newContext({viewport:{width:1440,height:900},colorScheme:'light'}),page=await context.newPage();
  let current=variants.java.source,revision=0;
  const pending=[],ready=[];
  try{
   if(mode==='manual')await page.addInitScript(key=>localStorage.setItem(key,JSON.stringify({autoDocumentation:false})),preference);
   await page.routeWebSocket(url=>url.pathname.startsWith('/editor-ws/'),route=>route.onMessage(payload=>{
    const m=JSON.parse(payload.toString()),send=value=>route.send(JSON.stringify(value));
    if(!m.op){send({type:'ready',role:'writer'});ready.push(true);}
    else if(m.op==='read')send({type:'state',name:m.name,rev:revision,text:current});
    else if(m.op==='update'){current=m.text;send({type:'ack',name:m.name,rev:++revision});}
    else if(m.op==='completion'&&m.id)send({type:'result',id:m.id,rev:revision,data:current.slice(0,m.offset).endsWith('System.')?items.map(({documentation,...row},index)=>index===0?{...row,documentation:' \n\t '}:row):[]});
    else if(m.op==='resolve'&&m.id){
     const found=items.find(i=>i.token===m.token);assert.ok(found,'only selected provider token can resolve');
     pending.push({token:m.token,reply:()=>send({type:'result',id:m.id,rev:revision,data:{detail:found.detail,documentation:found.documentation}})});
    }else if(m.id)send({type:'result',id:m.id,rev:revision,data:null});
   }));
   const {input,errors}=await actualAttempt(page,base,variants.java,current,'light',0,false,true);
   await goToEntry(page,input);
   await page.keyboard.type('System.');
   const list=page.locator('.suggest-widget.visible').first();
   await list.waitFor({timeout:10000});
   const active=list.locator('.monaco-list-row.focused');
   await active.filter({hasText:items[0].label}).waitFor();
   assert(ready.length>0);
   if(mode==='manual'){
    assert.equal(await details(page).count(),0,'manual preference must not expand documentation');
    await page.keyboard.press('Control+Space');
   }
   // Do not reply to resolve until the genuine initial selected signature is
   // visible. Baseline waits for resolve or renders only a loading placeholder.
   await details(page).filter({hasText:items[0].detail}).waitFor({timeout:3000});
   if(mode==='auto'){
    const listBox=await list.boundingBox(),detailBox=await details(page).boundingBox();
    assert(listBox&&detailBox&&detailBox.x>=listBox.x+listBox.width-3,'wide desktop details must be to the right when there is space');
   }
   const awaitPending=async token=>{
    for(let i=0;i<100&&!pending.some(p=>p.token===token);i++)await page.waitForTimeout(25);
    const p=pending.find(p=>p.token===token);assert(p,'expected genuine selected resolution request '+token);return p;
   };
   const first=await awaitPending(items[0].token);
   if(mode==='auto'){
    if(artifacts)await page.screenshot({path:path.join(artifacts,'immediate-initial-detail.png'),animations:'disabled'});
    await page.keyboard.press('ArrowDown');
    await active.filter({hasText:items[1].label}).waitFor();
    await details(page).filter({hasText:items[1].detail}).waitFor({timeout:3000});
    const second=await awaitPending(items[1].token);
    second.reply();
    await details(page).filter({hasText:expectedDoc(items[1])}).waitFor({timeout:5000});
    // The canceled first result deliberately arrives after the active one.
    first.reply();await page.waitForTimeout(150);
    assert(tidyText(await details(page).innerText()).includes(expectedDoc(items[1])));
    assert(!tidyText(await details(page).innerText()).includes(expectedDoc(items[0])));
    assert.equal(pending.filter(p=>p.token===items[1].token).length,1,'do not duplicate provider requests');
    if(artifacts)await page.screenshot({path:path.join(artifacts,'immediate-selected-document.png'),animations:'disabled'});
    if(items[2]&&!items[2].documentation){
     await page.keyboard.press('ArrowDown');await active.filter({hasText:items[2].label}).waitFor();
     await details(page).filter({hasText:items[2].detail}).waitFor({timeout:3000});
     const third=await awaitPending(items[2].token);third.reply();await page.waitForTimeout(150);
     assert(!tidyText(await details(page).innerText()).includes(expectedDoc(items[1])),'no previous or invented docs for a provider row without documentation');
    }
    // Preserve Monaco's ordinary pointer selection/acceptance, rather than
    // intercepting row clicks for the documentation panel.
    await list.locator('.monaco-list-row').filter({hasText:items[1].label}).click();
    await list.waitFor({state:'hidden'});await page.locator('.view-line').filter({hasText:'System.'+items[1].label}).first().waitFor();
   }else{
    first.reply();await details(page).filter({hasText:expectedDoc(items[0])}).waitFor({timeout:5000});
   }
   if(mode==='manual')await page.keyboard.press('Escape');await list.waitFor({state:'hidden'});
   assert.equal(await details(page).count(),0);
   assert.deepEqual(errors,[]);
   console.log('PASS selected completion details '+mode+': initial real provider signature before resolve, actual selected doc after reply, native dismissal');
  }finally{await context.close();}
 }
}
async function mobileSelectedDetails(browser,base,artifacts){
 for(const [mode,width] of [['auto',390],['manual',320]]){
  const context=await browser.newContext({viewport:{width,height:844},isMobile:true,hasTouch:true,colorScheme:'light'});
  const page=await context.newPage();
  let current=variants.java.source,revision=0;
  const pending=[];
  try{
   if(mode==='manual')await page.addInitScript(key=>localStorage.setItem(key,JSON.stringify({autoDocumentation:false})),preference);
   await page.routeWebSocket(url=>url.pathname.startsWith('/editor-ws/'),route=>route.onMessage(payload=>{
    const m=JSON.parse(payload.toString()),send=value=>route.send(JSON.stringify(value));
    if(!m.op)send({type:'ready',role:'writer'});
    else if(m.op==='read')send({type:'state',name:m.name,rev:revision,text:current});
    else if(m.op==='update'){current=m.text;send({type:'ack',name:m.name,rev:++revision});}
    else if(m.op==='completion'&&m.id)send({type:'result',id:m.id,rev:revision,data:current.slice(0,m.offset).endsWith('System.')?items.map(({documentation,...row},index)=>index===0?{...row,documentation:' \n\t '}:row):[]});
    else if(m.op==='resolve'&&m.id){
     const found=items.find(i=>i.token===m.token);assert.ok(found,'only selected provider token can resolve');
     pending.push({token:m.token,reply:()=>send({type:'result',id:m.id,rev:revision,data:{detail:found.detail,documentation:found.documentation}})});
    }else if(m.id)send({type:'result',id:m.id,rev:revision,data:null});
   }));
   const {input,errors}=await actualAttempt(page,base,variants.java,current,'light',0,true,true);
   await goToEntry(page,input);await page.keyboard.type('System.');
   const list=page.locator('.cm-tooltip-autocomplete').first();
   const row=list.locator('li[aria-selected="true"]');
   const info=page.locator('.cm-completionInfo').first();
   const initialRow=row.filter({hasText:items[0].label});
   await initialRow.waitFor({timeout:10000});
   // CodeMirror 6.20.4 intentionally suppresses native selection keys for
   // the first 75 ms of an open list (interactionDelay). The selected
   // documentation request can arrive earlier; it is not a keyboard-ready
   // signal. Wait from the visible popup, independently of provider progress.
   const keyboardReady=mode==='auto'?initialRow.evaluate(element=>{
    const readyAt=performance.now()+75;
    return new Promise(resolve=>{
     const frame=now=>{
      if(!element.isConnected||now>=readyAt)resolve(element.isConnected);
      else requestAnimationFrame(frame);
     };
     requestAnimationFrame(frame);
    });
   }):null;
   if(mode==='manual'){
    assert.equal(pending.length,0);
    await info.getByRole('button',{name:'显示文档',exact:true}).click();
   }
   const awaitPending=async token=>{
    for(let i=0;i<100&&!pending.some(p=>p.token===token);i++)await page.waitForTimeout(25);
    const request=pending.find(p=>p.token===token);
    assert(request,'mobile selected blank documentation must still resolve '+token);
    return request;
   };
   const first=await awaitPending(items[0].token);
   await info.filter({hasText:items[0].detail}).waitFor({timeout:3000});
   if(mode==='auto'){
    assert(await keyboardReady,'initial completion list must remain open until native keyboard navigation is ready');
    await page.keyboard.press('ArrowDown');
    await row.filter({hasText:items[1].label}).waitFor();
    await info.filter({hasText:items[1].detail}).waitFor({timeout:3000});
    const second=await awaitPending(items[1].token);
    second.reply();await info.filter({hasText:expectedDoc(items[1])}).waitFor({timeout:5000});
    first.reply();await page.waitForTimeout(150);
    assert(tidyText(await info.innerText()).includes(expectedDoc(items[1])));
    assert(!tidyText(await info.innerText()).includes(expectedDoc(items[0])));
    assert.equal(pending.filter(p=>p.token===items[1].token).length,1);
   }else{
    first.reply();await info.filter({hasText:expectedDoc(items[0])}).waitFor({timeout:5000});
   }
   if(mode==='manual'){
    // Capture anonymous node identities and geometry, without recording documentation text.
    // Reuse the original reads around PageDown and PageUp; log only on failure.
    const scrollSample=()=>info.evaluate(el=>{
     const doc=el.ownerDocument,w=doc.defaultView;
     const ids=w.__scDocScrollFixtureIds??=(new WeakMap());
     const getId=node=>{
      if(!node)return null;
      if(!ids.has(node))ids.set(node,(w.__scDocScrollFixtureSeq=(w.__scDocScrollFixtureSeq??0)+1));
      return ids.get(node);
     };
     const active=doc.activeElement,selected=active?.getAttribute('aria-activedescendant');
     return {scroll:el.scrollTop,client:el.clientHeight,max:el.scrollHeight,
      pane:getId(el),body:getId(el.querySelector('[data-completion-documentation]')),
      row:getId(selected?doc.getElementById(selected):null),
      focused:active?.classList.contains('cm-content')??false};
    });
    const starting=await scrollSample();
    assert(starting.max>starting.client,'long documentation fixture must be actually scrollable');
    const count=pending.length;
    assert(await input.evaluate(e=>document.activeElement===e),'manual reveal must keep editor focus');
    await page.keyboard.press('Alt+PageDown');
    const down=await scrollSample();
    assert(down.scroll>starting.scroll,'keyboard must scroll only the current documentation');
    assert(await input.evaluate(e=>document.activeElement===e));
    assert(await row.filter({hasText:items[0].label}).isVisible(),'scrolling documentation must not change selected completion');
    const beforeUp=await scrollSample();
    await page.keyboard.press('Alt+PageUp');
    const returnedInitial=await scrollSample();
    if(returnedInitial.scroll!==starting.scroll)
     console.log('documentation initial page return '+JSON.stringify({starting,down,beforeUp,returned:returnedInitial}));
    assert.equal(returnedInitial.scroll,starting.scroll,'keyboard must be able to return through the document');
    // Reproduce a real Chromium scroll-anchor shift: while the selected documentation
    // is paged down, an asynchronously sized element above it becomes 22px taller.
    // Never write scrollTop to manufacture the offset; the browser owns anchoring.
    const anchorStart=await scrollSample();
    await page.keyboard.press('Alt+PageDown');
    const anchorDown=await scrollSample();
    assert(anchorDown.scroll>anchorStart.scroll);
    const anchorGrowth=await info.evaluate(async el=>{
     const body=el.querySelector('[data-completion-documentation]');
     const marker=document.createElement('div');
     marker.dataset.syntheticDocGrowth='';
     Object.assign(marker.style,{display:'block',height:'22px',padding:'0',margin:'0',border:'0',flex:'none'});
     // Give Chromium a settled frame at the paged offset before changing layout.
     await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
     const before={scroll:el.scrollTop,max:el.scrollHeight,client:el.clientHeight};
     body.before(marker);
     await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
     return {before,after:{scroll:el.scrollTop,max:el.scrollHeight,client:el.clientHeight}};
    });
    assert.equal(anchorGrowth.after.max-anchorGrowth.before.max,22,'synthetic content genuinely grew by 22 pixels');
    assert.equal(anchorGrowth.after.client,anchorGrowth.before.client,'the content grew, not the viewport');
    await page.keyboard.press('Alt+PageUp');
    const anchorReturned=await scrollSample();
    console.log('documentation content growth '+JSON.stringify({anchorStart,anchorDown,anchorGrowth,anchorReturned}));
    assert.equal(anchorReturned.scroll,anchorStart.scroll,'asynchronous documentation growth must not displace the keyboard page marker');
    await info.evaluate(el=>el.querySelector('[data-synthetic-doc-growth]').remove());

    // CodeMirror can remeasure the available popup height after a keypress (font or parent layout).
    // Stabilize the two sizes in a synthetic browser so the return target remains deterministic.
    const pane=await info.evaluate(el=>{
     const initial={top:el.scrollTop,height:el.clientHeight,original:el.getAttribute('style')};
     return initial;
    });
    assert(pane.height>72);
    await page.keyboard.press('Alt+PageDown');
    const lower=await info.evaluate(el=>el.scrollTop);
    assert(lower>pane.top,'page-down moves to a lower document position before the resize');
    await info.evaluate((el,height)=>el.style.setProperty('max-height',height+'px','important'),pane.height-22);
    const resized=await info.evaluate(el=>el.clientHeight);
    assert(resized<pane.height,'the available documentation height actually decreased');
    await page.keyboard.press('Alt+PageUp');
    const returned=await info.evaluate(el=>el.scrollTop);
    console.log('documentation remeasure '+JSON.stringify({initial:pane.top,client:pane.height,lower,resized,returned}));
    assert.equal(returned,pane.top,'a remeasured document must return to the original page marker');
    await info.evaluate((el,style)=>style===null?el.removeAttribute('style'):el.setAttribute('style',style),pane.original);
    await page.keyboard.press('Alt+PageDown');
    const shifted=await info.evaluate(el=>{el.scrollTop+=17;return {before:el.scrollTop,step:Math.max(24,el.clientHeight-24)};});
    await page.keyboard.press('Alt+PageUp');
    assert.equal(await info.evaluate(el=>el.scrollTop),Math.max(0,shifted.before-shifted.step),'after independent scrolling the key must not jump to the old marker');
    // Growing a viewport at its last page legitimately clamps the current scroll
    // offset. It is not independent scrolling, so the earlier page marker survives.
    const bottomStart=await info.evaluate(el=>{
     const max=el.scrollHeight-el.clientHeight;
     el.scrollTop=max-80;
     return {top:el.scrollTop,max,height:el.clientHeight,original:el.getAttribute('style')};
    });
    assert(bottomStart.top>0&&bottomStart.max-bottomStart.top===80,'fixture has a final partial page');
    await page.keyboard.press('Alt+PageDown');
    assert.equal(await info.evaluate(el=>el.scrollTop),bottomStart.max,'page-down reaches the final page');
    const grown=await info.evaluate((el,height)=>{
     el.style.setProperty('max-height',height+'px','important');
     return {top:el.scrollTop,max:el.scrollHeight-el.clientHeight,height:el.clientHeight};
    },bottomStart.height+32);
    assert(grown.height>bottomStart.height&&grown.max<bottomStart.max&&grown.max>bottomStart.top,
     'fixture must actually grow and clamp while the previous marker remains reachable');
    assert.equal(grown.top,grown.max,'viewport growth legitimately clamps the final-page offset');
    await page.keyboard.press('Alt+PageUp');
    const bottomReturned=await info.evaluate(el=>el.scrollTop);
    console.log('documentation final-page clamp '+JSON.stringify({starting:bottomStart.top,oldMax:bottomStart.max,newMax:grown.max,returned:bottomReturned}));
    assert.equal(bottomReturned,bottomStart.top,'a clamped final page must return to the earlier page marker');
    await info.evaluate((el,style)=>style===null?el.removeAttribute('style'):el.setAttribute('style',style),bottomStart.original);
    assert(await input.evaluate(e=>document.activeElement===e));
    assert(await row.filter({hasText:items[0].label}).isVisible());
    assert.equal(pending.length,count,'scrolling must not re-resolve or request documentation');
    await info.getByText('Alt + PageUp / PageDown 滚动文档',{exact:true}).waitFor({timeout:3000});
   }
   const bounds=await info.boundingBox();
   assert(bounds&&bounds.x>=0&&bounds.x+bounds.width<=width+1);
   if(artifacts)await page.screenshot({path:path.join(artifacts,'mobile-selected-document-'+width+'.png'),animations:'disabled'});
   await page.keyboard.press('Escape');await list.waitFor({state:'hidden'});
   assert.deepEqual(errors,[]);
   console.log('PASS mobile selected blank documentation '+mode+' '+width+': resolve and provider text, no stale details or overflow');
  }finally{await context.close();}
 }
}
module.exports={immediateSelectedDetails};
if(require.main===module)(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const root=path.resolve(__dirname,'..'),dependencies=fs.realpathSync(path.join(root,'node_modules'));
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-immediate-docs-'));
 const artifacts=process.env.SMARTCOURSE_EDITOR_ARTIFACT_DIR;if(artifacts)fs.mkdirSync(artifacts,{recursive:true});
 const vite=await createServer({configFile:false,root,cacheDir,plugins:[fixturePlugin,react()],optimizeDeps:{entries:['tests/code_editor_mock.html']},server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[root,dependencies]}}});
 let browser;
 try{await vite.listen();browser=await chromium.launch({headless:true,...(process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE?{executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE}:{})});
  await immediateSelectedDetails(browser,'http://127.0.0.1:'+vite.httpServer.address().port,artifacts);
 }finally{await browser?.close();await vite.close();fs.rmSync(cacheDir,{force:true,recursive:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
