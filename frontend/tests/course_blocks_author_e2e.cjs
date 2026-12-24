'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const draftKey='smartcourse-course-draft:fixture-owner:fixture-collection:fixture-item';
const baseApi='/api/v1/collections/fixture-collection/items';
const assetId=id(101);
const label=(item,kind)=>item.locator('[data-block-kind="'+kind+'"]');
const legacyItem={id:'fixture-item',title:'旧版内容',chapter:'第一章',position:0,description:'',kind:'content',
 body_markdown:'原有正文',body_html:'<p>原有正文</p>',asset_id:null,subtitle_asset_id:null,revision:11,content_revision:9,
 reading_seconds:60,completion_ratio:0.9};
const ids=page=>page.locator('.course-block-card').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-block-id')));

async function checkAuthorExternalImages(browser,origin){
 const existing='https://static.example.org/author-existing.png';
 const inserted='https://static.example.org/author-inserted.png';
 const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lNo0AAAAASUVORK5CYII=','base64');
 for(const resource of [true,false]){
  const context=await browser.newContext({serviceWorkers:'block'});
  const page=await context.newPage(),remote=[];
  try{
   await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin){
     remote.push(req.url());
     if(req.url()===existing||req.url()===inserted)
      return route.fulfill({contentType:'image/png',headers:{'cross-origin-resource-policy':'cross-origin'},body:pixel});
     return route.abort();
    }
    if(url.pathname==='/api/v1/collections')return route.fulfill({json:{items:[]}});
    if(url.pathname===baseApi)return route.fulfill({json:{items:[{...legacyItem,body_markdown:'原有正文\n\n![合成既有外图]('+existing+')'}]}});
    return url.pathname.startsWith('/api/')?route.abort():route.continue();
   });
   await page.goto(origin+'/tests/course_blocks_mock.html'+(resource?'?shared':''));
   await page.getByRole('button',{name:'编辑',exact:true}).click();
   await page.getByRole('heading',{name:resource?'编辑资料':'编辑课程'}).waitFor();
   const editor=page.locator('.markdown-editor');
   await editor.getByRole('button',{name:'预览',exact:true}).click();
   const preview=editor.getByLabel('Markdown 预览');
   const previewParagraph=preview.locator('.mdxeditor-root-contenteditable p').filter({hasText:/^原有正文$/});
   await previewParagraph.waitFor({state:'visible'});
   assert.equal(await previewParagraph.count(),1,'the active Markdown preview renders exactly one original paragraph');
   if(resource){
    await preview.locator('img[alt="合成既有外图"][src^="data:"]').waitFor();
    assert.deepEqual(remote,[]);
   }else{
    await preview.locator('img[alt="合成既有外图"][src="'+existing+'"]').waitFor();
    await page.waitForFunction(url=>[...document.images].some(i=>i.src===url&&i.complete&&i.naturalWidth>0),existing);
    assert.ok(remote.includes(existing));
   }
   await editor.getByRole('button',{name:'编辑',exact:true}).click();
   await editor.locator('.mdxeditor-rich-text-editor [contenteditable="true"] p').first().click();
   await editor.locator('.markdown-insert-image').click();
   const dialog=page.getByRole('dialog',{name:'插入图片'});
   await dialog.getByRole('button',{name:'图片链接'}).click();
   await dialog.getByRole('textbox',{name:'图片地址'}).fill(inserted);
   await dialog.getByRole('textbox',{name:/替代文字/}).fill('合成新外图');
   await dialog.getByRole('button',{name:'插入图片',exact:true}).click();
   if(resource){
    await dialog.getByRole('alert').filter({hasText:'请输入本站已上传图片的地址。'}).waitFor();
    assert.deepEqual(remote,[]);
   }else{
    await dialog.waitFor({state:'hidden'});
    await editor.locator('img[alt="合成新外图"][src="'+inserted+'"]').waitFor();
    await page.waitForFunction(url=>[...document.images].some(i=>i.src===url&&i.complete&&i.naturalWidth>0),inserted);
    assert.ok(remote.includes(inserted));
    assert.ok(remote.every(url=>url===existing||url===inserted));
   }
  }finally{await context.close();}
 }
 console.log('PASS resource author preview and insertion refuse external URLs; explicitly authorized course author preview and insertion pass with mock-only image bytes.');
}

async function main(){
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-author-browser-'));
 const server=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,
  plugins:[react()],optimizeDeps:{noDiscovery:false,entries:['tests/course_blocks_mock.html']},
  server:{host:'127.0.0.1',port:0,strictPort:true}});
 let browser;
 try{
  await server.listen();const port=server.httpServer.address().port;
  browser=await chromium.launch({headless:true,...(process.env.SMARTCOURSE_CHROMIUM?{executablePath:process.env.SMARTCOURSE_CHROMIUM}:{})});
  for(const [width,shared] of [[1440,false],[390,true],[320,false]]){
   const ctx=await browser.newContext({viewport:{width,height:900},hasTouch:width<600,isMobile:width<600,deviceScaleFactor:1});
   const page=await ctx.newPage(),panics=[],writes=[],uploads=[],unexpected=[];
   page.setDefaultTimeout(30000);page.on('pageerror',e=>panics.push(e.message));
   let listing=[{...legacyItem}],allowSave=false,uploadMode='hold',releaseUpload;
   let uploadGate=new Promise(resolve=>releaseUpload=resolve);
   const file={id:assetId,name:'附件说明.txt',url:'/api/v1/assets/'+assetId,media_type:'text/plain',state:'ready',size:5,metadata:{}};
   await page.route('**/api/v1/**',async route=>{
    const req=route.request(),method=req.method(),pathname=new URL(req.url()).pathname;
    if(method==='GET'&&pathname==='/api/v1/collections')return route.fulfill({json:{items:[]}});
    if(method==='GET'&&pathname===baseApi)return route.fulfill({json:{items:listing}});
    if(method==='POST'&&pathname==='/api/v1/storage/uploads')return route.fulfill({json:{mode:'proxy'}});
    if(method==='POST'&&pathname==='/api/v1/assets'){
     uploads.push(req.postDataBuffer().toString());
     if(uploadMode==='hold'){await uploadGate;return route.fulfill({json:file}).catch(()=>{});}
     if(uploadMode==='fail')return route.fulfill({status:500,json:{error:'fixture doc failure'}});
     return route.fulfill({json:file});
    }
    if(method==='GET'&&pathname==='/api/v1/assets/'+assetId+'/metadata')return route.fulfill({json:file});
    if(method==='PATCH'&&pathname===baseApi+'/fixture-item'){
     const payload=req.postDataJSON();writes.push(payload);
     if(!allowSave)return route.fulfill({status:409,json:{error:'revision conflict'}});
     listing=[{...legacyItem,...payload,content_revision:10}];return route.fulfill({json:{ok:true}});
    }
    unexpected.push(method+' '+pathname);return route.fulfill({status:404,json:{error:'unexpected test request'}});
   });
   await page.goto('http://127.0.0.1:'+port+'/tests/course_blocks_mock.html'+(shared?'?shared':''));
   await page.getByRole('button',{name:'编辑',exact:true}).click();
   await page.getByRole('heading',{name:shared?'编辑资料':'编辑课程'}).waitFor();
   await page.getByRole('textbox',{name:'标题',exact:true}).fill('四类资料组合');
   assert.equal(await page.getByText('主要内容类型',{exact:true}).count(),0);
   assert.equal(await page.getByLabel(shared?'目录路径':'章节').inputValue(),'第一章');
   await page.getByText('简介与完成条件',{exact:true}).click();
   await page.getByLabel('简介（可选）').fill('合成编辑说明');
   const cards=page.locator('.course-blocks-list');
   const body=label(cards,'markdown');
   const bodyId=await body.getAttribute('data-block-id');
   await body.locator('.markdown-editor').waitFor();
   const textBlock=body.locator('.course-block-body');
   const toggleBody=body.getByRole('button',{name:/1\. 正文/});
   // An inline Lexical span can have a zero-height typographic box for CJK
   // glyphs even when Chromium paints them. Assert the active editor paragraph.
   const originalParagraph=textBlock.locator('.mdxeditor-rich-text-editor [contenteditable="true"] p').filter({hasText:/^原有正文$/});
   await originalParagraph.waitFor({state:'visible'});
   assert.equal(await originalParagraph.count(),1);
   assert.equal(await toggleBody.getAttribute('aria-expanded'),'true');
   await toggleBody.click();
   assert.equal(await toggleBody.getAttribute('aria-expanded'),'false');
   assert.equal(await textBlock.isVisible(),false);
   assert.equal(await originalParagraph.isVisible(),false);
   await toggleBody.click();
   assert.equal(await toggleBody.getAttribute('aria-expanded'),'true');
   await originalParagraph.waitFor({state:'visible'});
   assert.equal(await originalParagraph.count(),1);
   await page.getByRole('button',{name:'添加视频',exact:true}).click();
   const video=label(cards,'video');
   await video.getByLabel('视频来源').selectOption('link');
   await video.getByLabel('视频播放链接').fill('https://example.invalid/fixture.mp4');
   await page.getByRole('button',{name:'添加文档',exact:true}).click();
   const doc=label(cards,'document');
   const picker=doc.getByRole('button',{name:'选择文档文件',exact:true});
   await picker.focus();await page.waitForFunction(el=>document.activeElement===el&&!el.disabled,await picker.elementHandle());
   const chooser=page.waitForEvent('filechooser'),pendingUpload=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname==='/api/v1/assets');
   await picker.press('Enter');
   const native=await chooser,input=doc.locator('input[type=file]');
   assert(await native.element().evaluate((el,expected)=>el===expected,await input.elementHandle()),'native chooser must belong to this document block');
   await native.setFiles({name:'notes.txt',mimeType:'text/plain',buffer:Buffer.from('hello fixture')});
   await page.waitForFunction(el=>el.value==='',await input.elementHandle());
   await pendingUpload;
   const cancelDoc=doc.getByRole('button',{name:'取消上传',exact:true});await cancelDoc.waitFor();await cancelDoc.focus();
   // Native focus, then wait for the application’s own layout adjustment; do not
   // artificially scroll the target in the test.
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   const focusHit=await cancelDoc.evaluate(el=>{const r=el.getBoundingClientRect();return {hit:el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)),x:r.x,y:r.y,width:r.width,height:r.height};});
   assert(focusHit.hit&&focusHit.width>=44&&focusHit.height>=44,'focused document cancellation must not be obscured: '+width+' '+JSON.stringify(focusHit));
   assert(await page.getByRole('button',{name:'保存内容',exact:true}).isDisabled());
   if(process.env.SMARTCOURSE_AUTHOR_SCREENSHOTS){
    fs.mkdirSync(process.env.SMARTCOURSE_AUTHOR_SCREENSHOTS,{recursive:true});
    await page.screenshot({path:path.join(process.env.SMARTCOURSE_AUTHOR_SCREENSHOTS,'course-document-cancel-'+width+'.png')});
   }
   await page.keyboard.press('Space');
   await doc.getByText('已取消上传，原文件未改变。',{exact:true}).waitFor();
   const retryDoc=doc.getByRole('button',{name:'重试',exact:true});
   const ownsFocus=el=>document.activeElement===el;
   assert(await retryDoc.evaluate(ownsFocus),'cancelled document upload returns keyboard focus to retry, width='+width);
   uploadMode='fail';releaseUpload();
   await page.keyboard.press('Enter');
   await doc.getByText('fixture doc failure',{exact:true}).waitFor();
   assert(await retryDoc.evaluate(ownsFocus),'failed retry preserves the keyboard continuation, width='+width);
   uploadMode='ok';await page.keyboard.press('Space');
   await doc.getByText('附件说明.txt',{exact:true}).waitFor();
   assert(await picker.evaluate(ownsFocus),'completed retry returns focus to its enabled document picker, width='+width);
   assert.equal(uploads.length,3);for(const bytes of uploads)assert.match(bytes,/hello fixture/);
   async function selectAgain(text){
    const nativePromise=page.waitForEvent('filechooser');
    const posting=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname==='/api/v1/assets');
    await picker.press('Enter');
    const choice=await nativePromise;
    assert(await choice.element().evaluate((el,expected)=>el===expected,await input.elementHandle()));
    await choice.setFiles({name:'notes-again.txt',mimeType:'text/plain',buffer:Buffer.from(text)});
    await posting;
   }
   uploadMode='fail';await selectAgain('dismiss fixture');
   await doc.getByText('fixture doc failure',{exact:true}).waitFor();
   const dismiss=doc.getByRole('button',{name:'关闭提示',exact:true});
   await dismiss.focus();await page.keyboard.press('Enter');
   await dismiss.waitFor({state:'hidden'});
   assert(await picker.evaluate(ownsFocus),'closing the transfer notice returns focus to its source picker, width='+width);
   const restoredHit=await picker.evaluate(el=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
    const r=el.getBoundingClientRect();
    resolve(el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)));
   }))));
   assert(restoredHit,'restored picker must not be obscured by the sticky save bar, width='+width);
   uploadMode='hold';uploadGate=new Promise(resolve=>releaseUpload=resolve);
   await selectAgain('background fixture');
   await cancelDoc.waitFor();
   const independent=page.getByRole('button',{name:'问 AI',exact:true});
   assert(await independent.isEnabled());await independent.focus();assert(await independent.evaluate(ownsFocus));
   releaseUpload();await cancelDoc.waitFor({state:'hidden'});
   assert(await independent.evaluate(ownsFocus),'background upload completion never steals moved focus, width='+width);
   assert.equal(uploads.length,5);assert.match(uploads[3],/dismiss fixture/);assert.match(uploads[4],/background fixture/);
   console.log('PASS course document cancel focused-hit, keyboard retry/completion/dismissal, background focus and same bytes',width,focusHit);
   await page.getByRole('button',{name:'添加代码',exact:true}).click();
   const code=label(cards,'code');
   await code.getByRole('button',{name:'新建文件',exact:true}).click();
   await code.getByLabel('文件名',{exact:true}).fill('helper/Example.py');
   await code.getByRole('button',{name:'创建',exact:true}).click();
   const helperTab=code.getByRole('button',{name:'helper/Example.py',exact:true});
   const moreCode=code.getByRole('button',{name:'更多代码工具',exact:true});
   const settings=code.getByRole('button',{name:'编辑器设置',exact:true});
   assert.equal(await moreCode.isVisible(),width<600,'compact toolbar uses the explicit more button');
   if(width<600){
    assert.equal(await moreCode.getAttribute('aria-expanded'),'false');
    await moreCode.press('Enter');
    assert.equal(await moreCode.getAttribute('aria-expanded'),'true');
   }
   await settings.waitFor({state:'visible'});
   if(width<600){
    await moreCode.press('Escape');
    await settings.waitFor({state:'hidden'});
    assert.equal(await moreCode.getAttribute('aria-expanded'),'false');
    assert(await moreCode.evaluate(el=>document.activeElement===el),'closing more tools restores keyboard focus');
   }
   await helperTab.press('F2');
   await code.getByLabel('文件名',{exact:true}).press('Escape');
   await page.waitForFunction(()=>document.activeElement?.textContent?.trim()==='helper/Example.py');
   const entrypoint=code.getByLabel('入口文件（可选）');
   const codeTitle=code.getByRole('textbox',{name:'块标题（可选）'});
   const metaGeometry=await code.evaluate(node=>{
    const meta=node.querySelector('.course-code-meta'),title=meta?.querySelector('.course-block-title'),entry=[...(meta?.querySelectorAll('label')??[])].find(label=>label.textContent.includes('入口文件（可选）')),
     editor=node.querySelector('.course-block-code');
    if(!meta||!title||!entry||!editor)return null;
    const titleBox=title.getBoundingClientRect(),entryBox=entry.getBoundingClientRect(),metaBox=meta.getBoundingClientRect(),editorBox=editor.getBoundingClientRect();
    return {sameGroup:title.parentElement===meta&&entry.parentElement===meta,metaBeforeEditor:!!(meta.compareDocumentPosition(editor)&Node.DOCUMENT_POSITION_FOLLOWING),
     metadataBottom:metaBox.bottom,editorTop:editorBox.top,titleTop:titleBox.top,entryTop:entryBox.top,titleRight:titleBox.right,entryLeft:entryBox.left};
   });
   assert.equal(await code.locator('.course-code-meta').count(),1,'code title and entrypoint share one metadata group');
   assert.equal(await codeTitle.count(),1,'code title remains editable in the metadata group');
   assert.equal(await entrypoint.count(),1,'entrypoint selector remains available');
   assert(metaGeometry?.sameGroup&&metaGeometry.metaBeforeEditor,'title and entrypoint are grouped before the code editor: '+JSON.stringify(metaGeometry));
   assert(metaGeometry.metadataBottom<=metaGeometry.editorTop+1,'title and entrypoint appear above the code editor: '+JSON.stringify(metaGeometry));
   if(width===1440){
    assert(Math.abs(metaGeometry.titleTop-metaGeometry.entryTop)<=1,'desktop title and entrypoint share a row: '+JSON.stringify(metaGeometry));
    assert(metaGeometry.titleRight<=metaGeometry.entryLeft,'desktop entrypoint sits beside the block title: '+JSON.stringify(metaGeometry));
   }
   await entrypoint.selectOption('helper/Example.py');
   const editor=code.locator('.cm-content, .monaco-editor textarea.inputarea, .monaco-editor .native-edit-context').first();
   await editor.waitFor({state:'visible'});
   await editor.focus();await page.keyboard.insertText('print(42)');
   const codeId=await code.getAttribute('data-block-id'),videoId=await video.getAttribute('data-block-id'),docId=await doc.getAttribute('data-block-id');
   const up=code.getByRole('button',{name:'上移第 4 个代码块'});await up.focus();await page.keyboard.press('Enter');
   await page.waitForFunction(id=>document.querySelector('.course-block-card:nth-child(3)')?.getAttribute('data-block-id')===id,codeId);
   if(width===1440){
    for(const kind of ['markdown','video','code','document'])await label(cards,kind).locator('.course-block-toggle').click();
    await code.locator('.course-block-handle').dragTo(body.locator('.course-block-header'),{sourcePosition:{x:3,y:12},targetPosition:{x:8,y:12}});
    await page.waitForFunction(id=>document.querySelector('.course-block-card')?.getAttribute('data-block-id')===id,codeId);
   }
   let expectedOrder=width===1440?[codeId,bodyId,videoId,docId]:[bodyId,videoId,codeId,docId];
   assert.deepEqual(await ids(page),expectedOrder);
   if(width===1440){await code.locator('.course-block-toggle').click();await body.locator('.course-block-toggle').click();}
   const save=page.getByRole('button',{name:'保存内容',exact:true});
   const layout=await page.locator('.course-author-page').evaluate(node=>{
    const fields=[...node.querySelectorAll('.course-author-meta-fields label')].map(el=>el.getBoundingClientRect());
    const buttons=[...node.querySelectorAll('.course-block-order button')].map(el=>el.getBoundingClientRect());
    return {tops:fields.map(r=>r.top),minTarget:Math.min(...buttons.map(r=>Math.min(r.width,r.height))),scroll:document.documentElement.scrollWidth};
   });
   assert.equal(new Set(layout.tops).size,width===1440?1:3,'desktop columns/mobile stack');
   assert(layout.scroll<=width+1,'no phone horizontal overflow: '+JSON.stringify(layout));assert(layout.minTarget>=44);
   await page.evaluate(()=>scrollTo(0,Math.max(0,document.querySelector('.course-author-page').getBoundingClientRect().top+scrollY-25)));
   const sb=await save.boundingBox(),ab=await page.getByRole('button',{name:'问 AI'}).boundingBox();
   assert(sb&&ab&&sb.y<900,'sticky save stays visible while form scrolls');
   assert(sb.x+sb.width<=ab.x||ab.x+ab.width<=sb.x||sb.y+sb.height<=ab.y||ab.y+ab.height<=sb.y,'save never covered by Ask AI');
   if(process.env.SMARTCOURSE_AUTHOR_SCREENSHOTS){
    fs.mkdirSync(process.env.SMARTCOURSE_AUTHOR_SCREENSHOTS,{recursive:true});
    await page.screenshot({path:path.join(process.env.SMARTCOURSE_AUTHOR_SCREENSHOTS,'course-author-'+width+'.png')});
   }
   await save.click();await page.getByRole('alert').filter({hasText:'有较新的版本'}).waitFor();
   assert.deepEqual(await ids(page),expectedOrder);
   const local=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)),draftKey);
   assert(local,'the current draft is retained immediately after a conflict');
   assert.deepEqual(local.value.blocks.map(b=>b.id),expectedOrder);
   allowSave=true;await save.click();
   await page.getByText(shared?'资料已保存。':'课程已保存。',{exact:true}).waitFor();
   assert.equal(writes.length,2);const payload=writes[1];
   assert.equal(payload.title,'四类资料组合');assert.equal(payload.description,'合成编辑说明');
   assert.equal(payload.expected_content_revision,9);assert.deepEqual(payload.blocks.map(b=>b.id),expectedOrder);
   for(const obsolete of ['kind','body_markdown','asset_id','subtitle_asset_id'])assert.equal(Reflect.has(payload,obsolete),false);
   assert.equal(payload.blocks.find(b=>b.kind==='markdown').markdown,'原有正文');
   assert.equal(payload.blocks.find(b=>b.kind==='video').url,'https://example.invalid/fixture.mp4');
   assert.equal(payload.blocks.find(b=>b.kind==='document').asset_id,assetId);
   const sources=payload.blocks.find(b=>b.kind==='code');
   assert.equal(sources.entrypoint,'helper/Example.py');assert.deepEqual(sources.files.map(f=>f.name),['Main.java','helper/Example.py']);
   assert.equal(sources.files[1].content,'print(42)');assert.equal(await page.evaluate(key=>localStorage.getItem(key),draftKey),null);
   if(width===390){
    await page.getByRole('button',{name:'编辑',exact:true}).click();
    await page.evaluate(key=>{const original=Storage.prototype.setItem;window.__restoreDraftStorage=()=>{Storage.prototype.setItem=original;};Storage.prototype.setItem=function(k,v){if(k===key)throw new DOMException('fixture storage quota','QuotaExceededError');return original.call(this,k,v);};},draftKey);
    const title=page.getByRole('textbox',{name:'标题',exact:true});await title.fill('本地写入失败仍在线保存');
    allowSave=false;await page.getByRole('button',{name:'保存内容',exact:true}).click();
    await page.getByRole('alert').filter({hasText:'有较新的版本'}).waitFor();
    await page.getByText(/浏览器无法保存本地草稿/).waitFor();assert.equal(await title.inputValue(),'本地写入失败仍在线保存');
    assert.equal(writes.length,3);assert.equal(writes[2].expected_content_revision,10);
    allowSave=true;await page.getByRole('button',{name:'保存内容',exact:true}).click();
    await page.getByText(shared?'资料已保存。':'课程已保存。',{exact:true}).waitFor();
    assert.equal(writes.length,4);assert.equal(writes[3].title,'本地写入失败仍在线保存');
    await page.evaluate(()=>window.__restoreDraftStorage());
   }
   await page.getByRole('button',{name:'添加内容',exact:true}).click();
   assert.equal(await page.locator('.course-block-card').count(),0,'new content does not force a Markdown block');
   await page.getByRole('button',{name:'添加视频',exact:true}).click();
   assert.equal(await page.locator('.course-block-card').count(),1,'video can be the only initial block');
   assert.deepEqual(unexpected,[]);assert.deepEqual(panics,[]);
   await ctx.close();console.log('PASS course author '+width+': mixed content, actual file upload flow, keyboard/drag when enabled, geometry, optimistic save and retained draft');
  }
  await checkAuthorExternalImages(browser,'http://127.0.0.1:'+port);
 }finally{if(browser)await browser.close();await server.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
}
main().catch(err=>{console.error(err.stack||err);process.exitCode=1;});
