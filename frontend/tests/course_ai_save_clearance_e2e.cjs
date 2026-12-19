'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const frontend=path.resolve(__dirname,'..');
const load=require('node:module').createRequire(path.join(frontend,'package.json'));
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE);
const htmlPath='/__sc_course_dock_probe.html';
const entryPath='/__sc_course_dock_probe.js';
const collection={id:'fixture-collection',name:'Synthetic course collection',description:'Synthetic fixture only',kind:'course',published:false,owner_id:'fixture-owner'};
const blocks=Array.from({length:12},(_,i)=>({id:'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'),kind:'markdown',title:'Synthetic lesson section '+(i+1),markdown:'Local authoring fixture only.'}));
const original={id:'fixture-item',title:'Synthetic course original',chapter:'Synthetic chapter',position:0,description:'',kind:'content',body_markdown:'Synthetic course text',body_html:'<p>Synthetic course text</p>',asset_id:null,subtitle_asset_id:null,revision:11,content_revision:9,reading_seconds:60,completion_ratio:0.9,blocks};
const markup=JSON.stringify(collection);
const longSaveError=('Synthetic save error: retain this draft and retry the local mock request. ').repeat(23).trim();
const source=[
"import React from 'react';",
"import {createRoot} from 'react-dom/client';",
"import {QueryClient,QueryClientProvider} from '@tanstack/react-query';",
"import Library from '/src/screens/Library.tsx';",
"import AskAI from '/src/components/AskAI.tsx';",
"import {CurrentAvatarContext} from '/src/components/UserAvatar.tsx';",
"import {ViewportErrors} from '/src/components/VisibleErrors.tsx';",
"import '/src/style.css';",
"import '/src/workspace-theme.css';",
"const h=React.createElement;const c=new QueryClient({defaultOptions:{queries:{retry:false}}});",
"const collections="+markup+";",
"createRoot(document.getElementById('root')).render(h(QueryClientProvider,{client:c},",
" h(CurrentAvatarContext.Provider,{value:{userId:'fixture-owner',name:'Synthetic teacher'}},",
"  h('div',{className:'shell'},h('div',{className:'mobile-topbar'},h('span',{id:'mobile-ai-entry',className:'mobile-ai-entry'})),h('aside',{id:'workspace-navigation','aria-label':'Synthetic navigation'},h('span',{className:'brand'},'Synthetic workspace')),",
"   h('main',{className:'workspace'},h('header',null,h('span',{className:'site-breadcrumb'},'Synthetic / Course author'),h('span',{id:'desktop-ai-entry',className:'desktop-ai-entry'})),",
"    h(Library,{initialCollection:collections}),h(AskAI,{userId:'fixture-owner',classOptions:[{id:'fixture-class',name:'Synthetic class'}]}),h(ViewportErrors,null))))));"
].join('\n');
const html='<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Synthetic course dock test</title></head><body><div id="root"></div><script type="module" src="'+entryPath+'"></script></body></html>';
const virtualFile=path.join(frontend,'__sc_course_dock_probe.js').replaceAll('\\','/');
const plugin={
 name:'course-dock-fixture',
 resolveId(id){if(id===entryPath||id===virtualFile)return virtualFile;},
 load(id){if(id===virtualFile)return source;},
 configureServer(server){
  server.middlewares.use((req,res,next)=>{
   if(req.url?.split('?',1)[0]!==htmlPath)return next();
   server.transformIndexHtml(htmlPath,html).then(content=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(content);},next);
  });
 }
};
function preventOutside(origin,addr){return new URL(addr).origin!==origin;}
function bodySize(page){return page.evaluate(()=>[document.documentElement.clientWidth,document.documentElement.scrollWidth]);}
async function hit(locator){
 return locator.evaluate(el=>{
  const b=el.getBoundingClientRect(),x=b.left+b.width/2,y=b.top+b.height/2;
  const inView=x>=0&&x<=innerWidth&&y>=0&&y<=innerHeight;
  const elAt=inView?document.elementFromPoint(x,y):null;
  return {visible:inView,clickable:!!elAt&&(el===elAt||el.contains(elAt)),at:elAt?.closest('.ai-window')?'ai-window':elAt?.tagName??null,box:{x:b.x,y:b.y,w:b.width,h:b.height}};
 });
}
function overlaps(a,b){return !!a&&!!b&&a.x<b.x+b.width&&a.x+a.width>b.x&&a.y<b.y+b.height&&a.y+a.height>b.y;}
async function flow(browser,origin,width){
 const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block',hasTouch:width<761,isMobile:width<761}),page=await context.newPage();
 const writes=[],foreign=[],unknown=[],panics=[];
 let item=structuredClone(original);
 page.setDefaultTimeout(18000);page.on('pageerror',error=>panics.push(error.message));
 try{
  await page.route('**/*',async route=>{
   const r=route.request(),url=new URL(r.url()),method=r.method();
   if(preventOutside(origin,r.url())){foreign.push(r.resourceType());return route.abort();}
   const p=url.pathname;
   if(!p.startsWith('/api/'))return route.continue();
   const js=value=>route.fulfill({json:value});
   if(method==='GET'&&p==='/api/v1/collections')return js({items:[]});
   if(method==='GET'&&p==='/api/v1/collections/fixture-collection/items')return js({items:[item]});
   if(method==='GET'&& (p==='/api/v1/assistant/options'||p==='/api/v1/classes/fixture-class/assistant'))return js({available:true,configured:true,enabled:true,history_available:false,name:'Synthetic assistant'});
   if(method==='PATCH'&&p==='/api/v1/collections/fixture-collection/items/fixture-item'){
    const body=r.postDataJSON();writes.push(body);
    if(writes.length===1)return route.fulfill({status:422,json:{error:longSaveError}});
    item={...item,...body,content_revision:10};return js({ok:true});
   }
   unknown.push(method+' '+p);return route.fulfill({status:404,json:{error:'unexpected synthetic test API'}});
  });
  await page.goto(origin+htmlPath);
  const dock=page.locator(width<761?'#mobile-ai-entry':'#desktop-ai-entry').getByRole('button',{name:'问 AI',exact:true});
  await dock.waitFor();
  await page.getByRole('button',{name:'编辑',exact:true}).click();
  await page.getByRole('heading',{name:'编辑课程',exact:true}).waitFor();
  await page.getByRole('textbox',{name:'标题',exact:true}).fill('Synthetic title '+width);
  const save=page.getByRole('button',{name:'保存内容',exact:true});
  const st=page.locator('.course-author-save');
  const modal=page.getByRole(width<761?'dialog':'region',{name:'问 AI',exact:true});
  const close=modal.getByRole('button',{name:'关闭 AI',exact:true});
  if(width<761){
   await dock.click();await modal.waitFor();
   const b=await modal.boundingBox();
   assert(b&&b.x===0&&b.y===0&&Math.abs(b.width-width)<1&&Math.abs(b.height-900)<1,'mobile panel stays full viewport');
   assert.equal(await modal.getAttribute('aria-modal'),'true');
   assert.equal(await page.locator('.workspace').evaluate(e=>e.style.getPropertyValue('--course-author-ai-bottom')),'','no desktop geometry on mobile');
   await close.click();await modal.waitFor({state:'hidden'});
   await page.waitForFunction(()=>document.activeElement?.closest('#mobile-ai-entry')!==null&&document.activeElement?.getAttribute('aria-label')==='问 AI');
   assert.deepEqual(unknown,[]);assert.deepEqual(foreign,[]);assert.deepEqual(panics,[]);
   console.log(JSON.stringify({width,mobileFullscreen:true,mobileFocusRestored:true}));return;
  }
  assert.equal(await page.locator('.ai-widget.ai-desktop-docked').count(),1);
  await page.evaluate(()=>scrollTo(0,Math.max(0,document.querySelector('.course-author-page').getBoundingClientRect().top+scrollY-20)));
  const closed=await hit(save);
  const closedBottom=await st.evaluate(el=>getComputedStyle(el).bottom);
  assert.equal(closedBottom,'8px','closed desktop dock does not reserve floating launcher space');
  assert(closed.clickable&&!overlaps(await dock.boundingBox(),await save.boundingBox()));
  await dock.focus();await page.keyboard.press('Enter');await modal.waitFor();
  await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='关闭 AI');
  assert(await close.evaluate(el=>document.activeElement===el),'opening focuses assistant close');
  const prompt=modal.getByRole('textbox',{name:'向 AI 提问',exact:true});
  await prompt.waitFor();
  async function geometry(label){
   await page.waitForFunction(()=>{
    const bar=document.querySelector('.course-author-save')?.getBoundingClientRect(),win=document.querySelector('.ai-window')?.getBoundingClientRect();
    return bar&&win&&bar.top-win.bottom>=11;
   });
   const data=await page.evaluate(()=>{
    const bar=document.querySelector('.course-author-save').getBoundingClientRect(),win=document.querySelector('.ai-window').getBoundingClientRect();
    return {saveTop:bar.top,saveHeight:bar.height,aiTop:win.top,aiHeight:win.height,gap:bar.top-win.bottom,
     noHorizontalOverflow:document.documentElement.scrollWidth===document.documentElement.clientWidth};
   });
   const [saveTarget,inputTarget]=await Promise.all([hit(save),hit(prompt)]);
   assert(data.gap>=11&&data.aiTop>=11&&data.noHorizontalOverflow,label+' geometry '+JSON.stringify(data));
   assert(saveTarget.clickable&&inputTarget.clickable,label+' actual hit targets '+JSON.stringify({saveTarget,inputTarget}));
   return data;
  }
  const opened=await geometry('when opened');
  await prompt.click();await prompt.fill('Writable private fixture prompt');
  assert.equal(await prompt.inputValue(),'Writable private fixture prompt');
  await save.click();
  await st.getByRole('alert').filter({hasText:'Synthetic save error:'}).waitFor();
  assert.equal(writes.length,1);
  const afterError=await geometry('after long failed save');
  assert(afterError.saveHeight>opened.saveHeight+20,'long error increases the real sticky bar size');
  assert(afterError.aiHeight<opened.aiHeight,'assistant height accounts for the larger save bar');
  await prompt.click();await prompt.fill('Still working after failed save');
  assert.equal(await prompt.inputValue(),'Still working after failed save');
  await save.click();
  await page.getByText('课程已保存。',{exact:true}).waitFor();
  assert.equal(writes.length,2,'one failed attempt and one successful mouse click with AskAI still open');
  assert.deepEqual(writes[0],writes[1]);
  assert.equal(writes[1].title,'Synthetic title '+width);
  assert.equal(writes[1].blocks.length,12);
  await st.waitFor({state:'detached'});assert(await modal.isVisible());
  assert.equal(await page.locator('.workspace').evaluate(e=>e.style.getPropertyValue('--course-author-ai-bottom')),'','desktop clearance is removed on leaving editing');
  await prompt.click();await prompt.fill('');
  await page.keyboard.press('Escape');await modal.waitFor({state:'hidden'});
  await page.waitForFunction(()=>document.activeElement?.closest('#desktop-ai-entry')!==null&&document.activeElement?.getAttribute('aria-label')==='问 AI');
  assert(await dock.evaluate(el=>document.activeElement===el),'Escape returns focus to same launcher');
  await page.keyboard.press('Enter');await modal.waitFor();await close.click();
  await modal.waitFor({state:'hidden'});
  await page.waitForFunction(()=>document.activeElement?.closest('#desktop-ai-entry')!==null&&document.activeElement?.getAttribute('aria-label')==='问 AI');
  assert(await dock.evaluate(el=>document.activeElement===el),'close returns focus to same launcher');
  assert.deepEqual(unknown,[]);assert.deepEqual(foreign,[]);assert.deepEqual(panics,[]);
  assert.deepEqual(await bodySize(page),[width,width]);
  console.log(JSON.stringify({width,closedBottom,opened,afterError,mouseSaveSuccess:true,aiInputUsable:true,escapeRestored:true,closeRestored:true,saveAttempts:writes.length}));
 }finally{await context.close();}
}
(async()=>{
 const viteFile=path.join(path.dirname(load.resolve('vite/package.json')),'dist','node','index.js');
 const {createServer}=await import(pathToFileURL(viteFile).href), react=load('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-course-dock-probe-'));
 const server=await createServer({configFile:false,root:frontend,cacheDir,plugins:[plugin,(react.default||react)()],
  optimizeDeps:{entries:['tests/course_blocks_mock.html','tests/ask_ai_mock.html']},server:{host:'127.0.0.1',port:0,strictPort:true,hmr:false}});
 let browser;
 try{
  await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  for(const w of [1024,1440,390]){
   try{await flow(browser,origin,w);}
   catch(e){console.error('FAILED viewport '+w+': '+(e.stack||e));process.exitCode=1;}
  }
 }finally{if(browser)await browser.close();await server.close();}
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
