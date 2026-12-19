'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const net=require('node:net');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const draftKey='smartcourse-course-draft:fixture-owner:fixture-collection:fixture-item';
const baseApi='/api/v1/collections/fixture-collection/items';
const doc=id(701),movie=id(702),sub=id(703);
const blocks=[
 {id:id(711),kind:'markdown',markdown:'未丢失的恢复草稿'},
 {id:id(712),kind:'document',asset_id:doc},
 {id:id(713),kind:'video',asset_id:movie,subtitle_asset_id:sub},
 {id:id(714),kind:'document',asset_id:doc}
];
const legacy={id:'fixture-item',title:'上次已保存的标题',kind:'content',body_markdown:'线上原有正文',body_html:'<p>线上原有正文</p>',
 description:'',chapter:'第一章',position:0,asset_id:null,subtitle_asset_id:null,revision:11,content_revision:9,reading_seconds:60,completion_ratio:0.9};

async function run(browser,origin,width){
 const ctx=await browser.newContext({viewport:{width,height:900},isMobile:width<600,hasTouch:width<600,serviceWorkers:'block'});
 const page=await ctx.newPage(),reads=new Map(),writes=[],unexpected=[],panics=[],dialogs=[];
 let listing=[legacy],documentReady=false,failSubtitle=width===1440,documentStreams=0;
 let sendTerminal,observeDocumentStream;
 const terminal=new Promise(resolve=>{sendTerminal=resolve;});
 const subscribed=new Promise(resolve=>{observeDocumentStream=resolve;});
 try{
  page.on('pageerror',e=>panics.push(e.message));
  page.on('dialog',async d=>{dialogs.push(d.message());await d.accept();});
  await page.addInitScript(({origin,key,blocks})=>{
   if(location.origin!==origin)return;
   localStorage.setItem(key,JSON.stringify({updated_at:new Date().toISOString(),base_revision:8,
    value:{id:'fixture-item',title:'已恢复的旧版草稿',position:0,blocks}}));
  },{origin,key:draftKey,blocks});
  await page.route('**/*',async route=>{
   const req=route.request(),m=req.method(),url=new URL(req.url());
   if(url.origin!==origin){unexpected.push('off-origin request');return route.abort();}
   const p=url.pathname;
   if(m==='GET'&&p==='/api/v1/collections')return route.fulfill({json:{items:[]}});
   if(m==='GET'&&p===baseApi)return route.fulfill({json:{items:listing}});
   if(m==='GET'&&p===`/api/v1/assets/${doc}/metadata/events`){
    documentStreams++;observeDocumentStream();
    await terminal;
    return route.fulfill({status:200,contentType:'text/event-stream',headers:{'cache-control':'no-store, no-transform'},
     body:[{id:doc,status:'running'},{id:doc,status:'completed'}].map(x=>'event: job\ndata: '+JSON.stringify(x)+'\n\n').join('')});
   }
   if(m==='GET'&&p.startsWith('/api/v1/assets/')&&p.endsWith('/metadata')){
    const k=p.split('/')[4];
    reads.set(k,(reads.get(k)||0)+1);
    if(k===sub&&failSubtitle){failSubtitle=false;return route.fulfill({status:503,json:{error:'合成元数据暂不可用'}});}
    const f={[doc]:['恢复资料.pdf','application/pdf'],[movie]:['恢复视频.mp4','video/mp4'],[sub]:['恢复字幕.vtt','text/vtt']}[k];
    assert.ok(f,'unexpected attachment');
    return route.fulfill({json:{id:k,name:f[0],media_type:f[1],state:k===doc&&!documentReady?'processing':'ready',size:3,metadata:{}}});
   }
   if(m==='PATCH'&&p===baseApi+'/fixture-item'){
    const payload=req.postDataJSON();writes.push(payload);
    listing=[{...legacy,...payload,content_revision:10}];return route.fulfill({json:{ok:true}});
   }
   if(p.startsWith('/api/')){
    unexpected.push(m+' '+p);
    return route.fulfill({status:404,json:{error:'unexpected fixture request'}});
   }
   return route.continue();
  });
  await page.goto(origin+'/tests/course_blocks_mock.html');
  await page.getByRole('button',{name:'编辑',exact:true}).click();
  await page.getByRole('heading',{name:'编辑课程'}).waitFor();
  assert.ok(dialogs.some(s=>s.includes('旧版本草稿')));
  const title=page.getByRole('textbox',{name:'标题',exact:true});
  assert.equal(await title.inputValue(),'已恢复的旧版草稿');
  const save=page.getByRole('button',{name:'保存内容',exact:true});
  const video=page.locator('[data-block-kind=video]');
  assert.equal(await video.locator('.course-block-toggle').getAttribute('aria-expanded'),'false','start with a collapsed asset block');
  if(width===1440){
   await page.waitForFunction(()=>document.querySelector('.course-author-draft-status')?.textContent.includes('暂无法确认附件状态'));
   assert.ok(await save.isDisabled());
   await video.locator('.course-block-toggle').click();
   await video.getByRole('button',{name:'重新检查',exact:true}).click();
  }
  await page.waitForFunction(()=>document.querySelector('.course-author-draft-status')?.textContent.includes('关联附件正在处理或检查'));
  assert.ok(await save.isDisabled());
  assert.equal(writes.length,0);
  await title.fill('等待处理期间编辑标题');
  await page.waitForFunction(k=>JSON.parse(localStorage.getItem(k)||'{}').value?.title==='等待处理期间编辑标题',draftKey);
  assert.ok(await save.isDisabled());
  assert.equal(writes.length,0);
  await Promise.race([subscribed,page.waitForTimeout(5000).then(()=>{throw new Error('missing document event stream');})]);
  await page.waitForTimeout(2300);
  assert.equal(reads.get(doc),1,'no metadata polling while processing');
  assert.equal(documentStreams,1,'duplicate blocks share one subscription');
  documentReady=true;sendTerminal();
  await page.waitForFunction(()=>document.querySelector('.course-author-save-actions > button:last-child')?.disabled===false);
  assert.ok(await save.isEnabled());
  assert.equal(writes.length,0,'ready must not silently submit');
  assert.equal(reads.get(movie),1,'expanding an already-watched video must not repeat metadata');
  assert.equal(reads.get(sub),width===1440?2:1,'only an explicit retry adds a subtitle request');
  assert.equal(reads.get(doc),2,'read final metadata exactly once after terminal push');
  await save.click();
  await page.getByText('课程已保存。',{exact:true}).waitFor();
  assert.equal(writes.length,1);
  assert.equal(writes[0].title,'等待处理期间编辑标题');
  assert.equal(writes[0].expected_content_revision,9);
  assert.deepEqual(writes[0].blocks,blocks);
  assert.equal(await page.evaluate(key=>localStorage.getItem(key),draftKey),null);
  assert.deepEqual(unexpected,[]);
  assert.deepEqual(panics,[]);
  console.log(JSON.stringify({width,restored_old_draft:true,save_disabled_while_unready:true,kept_draft:true,
    success_only_after_user_submission:true,document_metadata_reads:reads.get(doc),video_metadata_reads:reads.get(movie),
    subtitle_metadata_reads:reads.get(sub),explicit_error_retry:width===1440,writes:writes.length,external_network:0}));
 }finally{sendTerminal();await ctx.close();}
}
async function main(){
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-draft-attachment-e2e-'));
 const reserved=net.createServer();
 await new Promise((resolve,reject)=>{reserved.once('error',reject);reserved.listen(0,'127.0.0.1',resolve);});
 const port=reserved.address().port;
 await new Promise(resolve=>reserved.close(resolve));
 const server=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,
  plugins:[react()],optimizeDeps:{noDiscovery:false,entries:['tests/course_blocks_mock.html']},
  server:{host:'127.0.0.1',port,strictPort:true,hmr:false}});
 let browser;
 try{
  await server.listen();
  const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,...(process.env.SMARTCOURSE_CHROMIUM?{executablePath:process.env.SMARTCOURSE_CHROMIUM}:{})});
  console.log('Chromium '+browser.version());
  for(const width of [390,1440])await run(browser,origin,width);
 }finally{if(browser)await browser.close();await server.close();}
}
main().catch(err=>{console.error(err.stack||err);process.exitCode=1;});
