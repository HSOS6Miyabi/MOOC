'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const testHTML='/__document-toolbar-fixture',script='/__document-toolbar-entry.jsx';
const authorized='/api/v1/assets/synthetic-document-original';
const testPDF='/tests/fixtures/pdfjs-preview-sample.pdf';
const testPPT='/api/v1/assets/synthetic-ppt-preview/preview';
const searchPhrase='SmartCourse PDF.js Second Page Check';
const js=`
import React from 'react';
import {createRoot} from 'react-dom/client';
import PdfViewer from '/src/components/PdfViewer.tsx';
import '/src/style.css';
import '/src/workspace-theme.css';
const opts=new URLSearchParams(location.search), presentation=opts.has('ppt');
document.documentElement.dataset.themeSurface='workspace';
document.documentElement.dataset.theme=opts.has('dark')?'dark':'light';
createRoot(document.getElementById('root')).render(<main className="workspace" style={{boxSizing:'border-box',width:'min(100%,1200px)',padding:'0 12px',margin:'0 auto'}}>
 <PdfViewer url={presentation?'${testPPT}':'${testPDF}'} title="合成文档"
  downloadUrl={opts.has('authorized')?'${authorized}':null}
  presentationAction={presentation?({pdf,getPage})=><button type="button" className="document-tool-button" aria-label="放映"
    onClick={()=>{document.body.dataset.presentationPage=String(getPage());}} disabled={!pdf}>▶</button>:undefined}/>
</main>);
`;
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const repo=path.resolve(__dirname,'..'),cache=fs.mkdtempSync(path.join(os.tmpdir(),'sc-doc-toolbar-'));
 const realSlides=process.env.SMARTCOURSE_PPT_PREVIEW_PDF;
 const slides=fs.readFileSync(realSlides||path.join(repo,testPDF));
 let originalReads=0;
 const syntheticEntry=(repo+script).split(path.sep).join('/');
 const authored={name:'document-toolbar-synthetic-fixture',resolveId(id){if(id===script)return syntheticEntry;},
  load(id){if(id===syntheticEntry)return js;},
  configureServer(vite){vite.middlewares.use((req,res,next)=>{
   const p=new URL(req.url,'http://127.0.0.1').pathname;
   if(p===authorized){originalReads++;res.writeHead(200,{'content-type':'text/plain'});return res.end('only synthetic original');}
   if(p===testPPT){res.writeHead(200,{'content-type':'application/pdf'});return res.end(slides);}
   if(p!==testHTML)return next();
   vite.transformIndexHtml(testHTML,'<!doctype html><html lang="zh"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Synthetic document</title></head><body><div id="root"></div><script type="module" src="'+script+'"></script></body></html>').then(html=>{res.setHeader('content-type','text/html');res.end(html);},next);
  });}};
 const listener=require('node:net').createServer();
 await new Promise((resolve,reject)=>listener.once('error',reject).listen(0,'127.0.0.1',resolve));
 const port=listener.address().port;
 await new Promise((resolve,reject)=>listener.close(error=>error?reject(error):resolve()));
 const deps=fs.realpathSync(path.join(repo,'node_modules'));
 const vite=await createServer({root:repo,configFile:false,cacheDir:cache,plugins:[authored,react()],optimizeDeps:{entries:[],include:['react','react-dom/client','react/jsx-runtime','lucide-react','pdfjs-dist','clsx','tailwind-merge']},server:{host:'127.0.0.1',port,strictPort:true,hmr:false,fs:{allow:[repo,deps]}}});
 let browser;
 try{
  await vite.listen();
  const origin='http://127.0.0.1:'+vite.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  for(const [width,ppt,allowed] of [[320,true,false],[390,false,false],[1440,false,true],[1440,true,true]]){
   const page=await browser.newPage({viewport:{width,height:800},hasTouch:width<500,isMobile:width<500,serviceWorkers:'block'});
   page.setDefaultTimeout(10000);
   await page.context().route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
   const errors=[];page.on('pageerror',e=>errors.push(e.message));
   try{
    await page.goto(origin+testHTML+(ppt?'?ppt&':'?')+(allowed?'authorized&':'')+(width===320?'dark&':''));
    const toolbar=page.getByRole('group',{name:'文档阅读工具',exact:true});
    const reader=page.getByRole('region',{name:'文档阅读区',exact:true});
    const pageNo=page.getByRole('spinbutton',{name:'文档页码',exact:true});
    try{await page.waitForFunction(x=>document.querySelector('[data-pdf-page-count]')?.textContent===String(x),ppt&&realSlides?3:2,{timeout:22000});}catch(e){throw new Error('Document fixture did not load: '+(await page.locator('body').innerText())+' | '+errors.join(';'),{cause:e});}
    await reader.locator('canvas').first().waitFor();
    const geom=()=>reader.evaluate(e=>{const b=e.getBoundingClientRect();return {y:b.y+scrollY,height:b.height};});
    const source=page.getByRole('link',{name:'打开原文件',exact:true});
    const prev=page.getByRole('button',{name:'上一页',exact:true});
    const next=page.getByRole('button',{name:'下一页',exact:true});
    let waitingPopup;
    const before=await geom();
    assert.equal(await pageNo.inputValue(),'1');
    assert(await prev.isDisabled());
    await next.click();assert.equal(await pageNo.inputValue(),'2');
    await prev.click();assert.equal(await pageNo.inputValue(),'1');
    await pageNo.fill('2');await pageNo.press('Enter');assert.equal(await pageNo.inputValue(),'2');
    if(ppt){
     const show=toolbar.getByRole('button',{name:'放映',exact:true});
     await show.click();
     assert.equal(await page.locator('body').getAttribute('data-presentation-page'),'2');
    }
    assert(await toolbar.evaluate(el=>{
     const box=el.getBoundingClientRect(), child=[...el.querySelectorAll('button,input,select,a')].map(a=>a.getBoundingClientRect());
     return el.scrollWidth<=el.clientWidth+1&&child.length>=4&&child.every(a=>a.left>=box.left-1&&a.right<=box.right+1)
       &&child.every(a=>Math.abs((a.top+a.bottom)/2-(box.top+box.bottom)/2)<3)
       &&document.documentElement.scrollWidth<=innerWidth+1;
    }),String(width)+': toolbar must be one contained row');
    const more=toolbar.getByRole('button',{name:'更多文档工具'});
    if(width<500){
     assert.equal(await toolbar.getByRole('button',{name:'全文搜索'}).count(),0);
     const target=await more.boundingBox();assert(target.width>=44&&target.height>=44);
     await more.click();
     await page.getByRole('dialog',{name:'更多文档工具',exact:true}).waitFor();
    }else assert.equal(await more.count(),0);
    assert.equal(await source.count(),allowed?1:0);
    if(allowed){
     assert.equal(await source.getAttribute('href'),authorized);
     assert.equal(await source.getAttribute('rel'),'noopener noreferrer');
     if(!ppt){
      assert.equal(originalReads,0);
      // noopener means not every Chromium version exposes it as a page popup.
      waitingPopup=page.context().waitForEvent('page');
      await source.click();
      const newTab=await waitingPopup;await newTab.waitForLoadState('domcontentloaded');await newTab.close();
      assert.equal(originalReads,1);
     }
    }
    const zoom=page.getByRole('combobox',{name:'文档缩放',exact:true});
    await zoom.selectOption('1.25');assert.equal(await zoom.inputValue(),'1.25');
    await page.getByRole('button',{name:'适应宽度',exact:true}).click();assert.equal(await zoom.inputValue(),'fit');
    const searchAction=page.getByRole('button',{name:'全文搜索',exact:true});
    await searchAction.click();
    const search=page.getByRole('searchbox',{name:'全文搜索',exact:true});
    assert(await search.evaluate(e=>document.activeElement===e));
    if(width===390&&!ppt){
     await search.fill('用于关闭前的查询');
     const acceptedDuringComposition=await search.evaluate(el=>{
      el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:'中'}));
      const accepted=el.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true,isComposing:true}));
      el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'中'}));
      return accepted;
     });
     assert(acceptedDuringComposition,'search toolbar must not consume Escape during IME composition');
     assert(await search.evaluate(el=>el===document.activeElement));
     assert.equal(await search.inputValue(),'用于关闭前的查询');
     await search.press('Escape');
     await page.getByRole('dialog').waitFor({state:'hidden'});
     assert(await more.evaluate(el=>el===document.activeElement),'non-empty search closes once and restores the compact toolbar opener');
     await more.press('Enter');
     await searchAction.press('Enter');
     assert(await search.evaluate(el=>el===document.activeElement));
    }
    await search.fill(ppt&&realSlides?'Second slide':searchPhrase);
    await search.press('Enter');
    const hit=page.locator('.pdf-search-results').getByRole('button',{name:/第 2 页/});
    await hit.waitFor();
    assert.deepEqual(await geom(),before,'modal search must not push the original canvas');
    await hit.click();
    await page.getByRole('dialog').waitFor({state:'hidden'});
    assert.equal(await pageNo.inputValue(),'2');
    assert(await reader.evaluate(el=>el===document.activeElement));
    if(width<500)await more.click();
    await page.getByRole('button',{name:'查看本页文本',exact:true}).click();
    const pageText=page.getByRole('dialog',{name:'查看本页文本',exact:true});
    await pageText.locator('.pdf-text p').filter({hasText:ppt&&realSlides?'Second slide':searchPhrase}).waitFor();
    await page.keyboard.press('Escape');
    await pageText.waitFor({state:'hidden'});
    const returnFocus=width<500?more:toolbar.getByRole('button',{name:'查看本页文本',exact:true});
    assert(await returnFocus.evaluate(e=>document.activeElement===e),'escape returns to the initial toolbar opener');
    if(width===1440&&!ppt){
     await toolbar.getByRole('button',{name:'全屏阅读',exact:true}).click();
     await page.waitForFunction(()=>document.fullscreenElement?.classList.contains('pdf-viewer'));
     await toolbar.getByRole('button',{name:'退出全屏',exact:true}).click();
     await page.waitForFunction(()=>!document.fullscreenElement);
     assert.equal(await pageNo.inputValue(),'2');
    }
    if(width===1440&&!ppt){
     const pageTextAction=toolbar.getByRole('button',{name:'查看本页文本',exact:true});
     await pageTextAction.focus();
     await page.setViewportSize({width:390,height:800});
     await more.waitFor();
     assert(await more.evaluate(el=>el===document.activeElement),
      'a focused desktop action that collapses returns to the compact tools button');
     await page.setViewportSize({width:1440,height:800});
     const wideSearch=toolbar.getByRole('button',{name:'全文搜索',exact:true});
     await wideSearch.waitFor();
     assert(await wideSearch.evaluate(el=>el===document.activeElement),
      'a focused compact tools button that expands returns to the desktop search action');

     await wideSearch.press('Enter');
     await search.fill('保留正在输入的查询');
     await page.setViewportSize({width:390,height:800});
     await more.waitFor();
     assert(await search.evaluate(el=>el===document.activeElement),'resizing does not steal modal input focus');
     assert.equal(await search.inputValue(),'保留正在输入的查询');
     const capture=async name=>{
      const output=process.env.SMARTCOURSE_DOC_READER_SCREENSHOT_DIR;
      if(output)await page.screenshot({path:path.join(output,name+'.png')});
     };
     await capture('toolbar-390-resized-search');
     await search.press('Escape');
     assert(await more.evaluate(el=>el===document.activeElement),'closing after collapse returns to the visible trigger');
     await capture('toolbar-390-returned-focus');

     await pageNo.focus();
     await page.setViewportSize({width:1440,height:800});
     await wideSearch.waitFor();
     assert(await pageNo.evaluate(el=>el===document.activeElement),'resizing does not steal focus from persistent pagination');
     // The original wide text action is unmounted and recreated during responsive layout.
     // Closing its still-open dialog should restore that logical action, not the search action.
     await pageTextAction.click();
     const reopenedText=page.getByRole('dialog',{name:'查看本页文本',exact:true});
     await reopenedText.waitFor();
     await page.setViewportSize({width:390,height:800});
     await more.waitFor();
     await page.setViewportSize({width:1440,height:800});
     await wideSearch.waitFor();
     await reopenedText.waitFor();
     await page.keyboard.press('Escape');
     await reopenedText.waitFor({state:'hidden'});
     assert(await pageTextAction.evaluate(el=>el===document.activeElement),
      'text dialog closed after compact/wide transition returns to recreated text action');
    }
    if(process.env.SMARTCOURSE_DOC_READER_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.SMARTCOURSE_DOC_READER_SCREENSHOT_DIR,`toolbar-${width}-${ppt?'ppt':'pdf'}.png`) });
    assert.deepEqual(errors,[]);
    console.log('PASS document toolbar',width,ppt?'PPT preview':'PDF',allowed?'authorized original':'no original action');
   }finally{await page.close();}
  }
  assert.equal(originalReads,1,'original bytes only read after the one permitted click');
 }finally{
  await browser?.close();await vite.close();
  if(path.dirname(cache)===os.tmpdir()&&path.basename(cache).startsWith('sc-doc-toolbar-'))fs.rmSync(cache,{recursive:true,force:true});
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
