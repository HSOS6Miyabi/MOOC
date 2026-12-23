'use strict';
const assert=require('node:assert/strict');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');

const id='00000000-0000-4000-8000-000000000101';
const anonymousId='00000000-0000-4000-8000-000000000102';
const unsafeId='00000000-0000-4000-8000-000000000103';
const asset={id,name:'课程合成附件.txt',url:'https://invalid.example.test/not-used',state:'ready',media_type:'text/plain',size:23,metadata:{}};
const itemsPath='/api/v1/collections/fixture-collection/items';
const bytes='synthetic attachment only';
const fixtureItem={id:'fixture-item',title:'旧版内容',chapter:'第一章',position:0,description:'',kind:'content',
 body_markdown:'原有正文',body_html:'<p>原有正文</p>',asset_id:null,subtitle_asset_id:null,revision:11,content_revision:9,reading_seconds:60,completion_ratio:0.9};
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-course-attachment-'));
 const networkDownloads=[]; const port=await new Promise((resolve,reject)=>{const probe=require('node:net').createServer();probe.on('error',reject);probe.listen(0,'127.0.0.1',()=>{const p=probe.address().port;probe.close(()=>resolve(p));});});
 const server=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,plugins:[react(),{name:'fixture-attachment-bytes',configureServer(vite){
  vite.middlewares.use((req,res,next)=>{
   if(![id,anonymousId,unsafeId].some(value=>req.url==='/api/v1/assets/'+value+'?proxy=1'))return next();
   networkDownloads.push(req.url);
   res.writeHead(200,{'Content-Type':'text/plain','Content-Length':Buffer.byteLength(bytes),'Accept-Ranges':'bytes',
    'X-Content-Type-Options':'nosniff','Content-Disposition':'inline'});
   res.end(bytes);
  });
 }}],
  optimizeDeps:{noDiscovery:false,entries:['tests/course_blocks_mock.html','tests/course_ordinary_attachment_mock.html']},
  server:{host:'127.0.0.1',port,strictPort:true}});
 let b;
 try{
  await server.listen();
  const origin='http://127.0.0.1:'+server.httpServer.address().port;
  b=await chromium.launch({headless:true,...(process.env.SMARTCOURSE_CHROMIUM?{executablePath:process.env.SMARTCOURSE_CHROMIUM}:{}),
   args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server']});
  for(const width of [1440,390,320]){
   const ctx=await b.newContext({serviceWorkers:'block',viewport:{width,height:850},hasTouch:width<500,acceptDownloads:true});
   const p=await ctx.newPage(),seen=[],attempted=[],writes=[];
   let errorAsset=false,current=fixtureItem,downloadName=asset.name;
   try{
    p.on('dialog',dialog=>dialog.accept());
    await p.route('**/*',route=>{
     const req=route.request(),url=new URL(req.url()),path=url.pathname,method=req.method();
     if(url.origin!==origin){attempted.push(req.url());return route.abort();}
     if(!path.startsWith('/api/'))return route.continue();
     seen.push({path,query:url.search,method});
     if(path==='/api/v1/collections')return route.fulfill({json:{items:[]}});
     if(path===itemsPath&&method==='GET')return route.fulfill({json:{items:[current]}});
     if(path===itemsPath+'/fixture-item'&&['PUT','PATCH'].includes(method)){writes.push(req.postDataJSON());current={...current,...writes.at(-1),revision:current.revision+1,content_revision:current.content_revision+1};return route.fulfill({json:current});}
     if(path==='/api/v1/storage/uploads'&&method==='POST')return route.fulfill({json:{mode:'proxy'}});
     if(path==='/api/v1/assets'&&method==='POST'){assert.match(req.postData(),/synthetic attachment only/);return route.fulfill({json:asset});}
     if(path==='/api/v1/assets/'+id+'/metadata')return errorAsset?route.fulfill({status:403,json:{error:'fixture denied'}}):route.fulfill({json:{...asset,name:downloadName}});
     if(path==='/api/v1/assets/'+anonymousId+'/metadata')return route.fulfill({json:{...asset,id:anonymousId,name:undefined}});
     if(path==='/api/v1/assets/'+unsafeId+'/metadata')return route.fulfill({json:{...asset,id:unsafeId,name:'../not-a-filename.txt'}});
     if([id,anonymousId,unsafeId].some(value=>path==='/api/v1/assets/'+value)&&url.searchParams.get('proxy')==='1')return route.continue();
     return route.abort();
    });
    await p.goto(origin+'/tests/course_blocks_mock.html');
    await p.getByRole('button',{name:'编辑',exact:true}).click();
    await p.getByRole('heading',{name:'编辑课程'}).waitFor();
    await p.getByRole('button',{name:'添加附件',exact:true}).click();
    const block=p.locator('[data-block-kind="attachment"]');
    await block.getByRole('button',{name:'选择附件文件',exact:true}).waitFor();
    await block.locator('input[type="file"]').setInputFiles({name:'fixture.pdf',mimeType:'application/pdf',buffer:Buffer.from('not uploaded')});
    await block.getByText('普通附件支持 TXT、Java 源文件或 ZIP。').waitFor();
    assert.equal(seen.filter(x=>x.path==='/api/v1/assets'&&x.method==='POST').length,0);
    await block.locator('input[type="file"]').setInputFiles({name:'fixture.txt',mimeType:'text/plain',buffer:Buffer.from(bytes)});
    await block.getByText(asset.name,{exact:true}).waitFor();
    await p.getByRole('button',{name:'保存内容',exact:true}).click();
    await p.getByText('课程已保存。',{exact:true}).waitFor();
    const saved=writes.at(-1);
    assert.ok(saved,'ordinary author write received');
    assert.deepEqual(saved.blocks.map(x=>x.kind),['markdown','attachment']);
    const savedBlock=saved.blocks[1];assert.equal(savedBlock.asset_id,id);assert.deepEqual(Object.keys(savedBlock).sort(),['asset_id','id','kind']);
    assert.equal(seen.filter(x=>x.path==='/api/v1/assets'&&x.method==='POST').length,1);
    await p.getByRole('button',{name:'编辑',exact:true}).click();
    await p.getByRole('heading',{name:'编辑课程'}).waitFor();
    await block.getByRole('button',{name:/移除第 .*附件块/}).click();
    assert.equal(await block.count(),0);
    await p.getByRole('button',{name:'保存内容',exact:true}).click();
    await p.getByText('课程已保存。',{exact:true}).waitFor();
    assert.deepEqual(writes.at(-1).blocks.map(x=>x.kind),['markdown']);
    assert.equal(seen.some(x=>x.method==='DELETE'&&x.path.startsWith('/api/v1/assets/')),false);
    const page='/tests/course_ordinary_attachment_mock.html';
    const attachment=p.locator('[data-course-block="attachment"]');
    const beforeDownload=networkDownloads.length;
    const scenarios=['notes.txt','第二讲 课堂资料.txt',undefined,'../not-a-filename.txt'];
    for(const name of scenarios){
     downloadName=name;
     await p.goto(origin+page);
     const link=attachment.getByRole('link',{name:'下载附件'});
     await link.waitFor();
     await attachment.getByText(name||'普通附件',{exact:true}).waitFor();
     if(!name||name.startsWith('../'))assert.equal(await link.getAttribute('download'),'');
     else assert.equal(await link.getAttribute('download'),name);
     assert.equal(await attachment.locator('iframe, video, audio, embed, img').count(),0);
     const pending=p.waitForEvent('download');
     await link.click();
     const downloaded=await pending;
     if(!name||name.startsWith('../'))assert.match(downloaded.suggestedFilename(),new RegExp('^'+id+'(?:\\.txt)?$'));
     else assert.equal(downloaded.suggestedFilename(),name);
     assert.equal(fs.readFileSync(await downloaded.path(),'utf8'),bytes);
    }
    // The Chrome accessibility tree must expose distinguishable download actions,
    // even when a missing or unsafe filename must not become a suggested name.
    const beforeMultiple=networkDownloads.length;
    downloadName='第二讲 课堂资料.txt';
    await p.goto(origin+page+'?multiple');
    await attachment.nth(2).getByText('../not-a-filename.txt',{exact:true}).waitFor();
    const expected=[
     ['下载附件：第二讲 课堂资料.txt（第 2 个内容块）',id,downloadName],
     ['下载附件：未命名文件（第 3 个内容块）',anonymousId,''],
     ['下载附件：未命名文件（第 4 个内容块）',unsafeId,''],
    ];
    const actual=(await p.locator('main').ariaSnapshot()).split(String.fromCharCode(10))
     .map(line=>line.match(/link "(下载附件[^"]*)"/)?.[1]).filter(Boolean);
    assert.deepEqual(actual,expected.map(([label])=>label));
    for(const [label,assetId,safeName] of expected){
     const link=p.getByRole('link',{name:label,exact:true});
     assert.equal(await link.getAttribute('download'),safeName);
     await link.focus();assert.equal(await link.evaluate(el=>el===document.activeElement),true);
     const pending=p.waitForEvent('download');await p.keyboard.press('Enter');
     const downloaded=await pending;
     if(safeName)assert.equal(downloaded.suggestedFilename(),safeName);
     else assert.match(downloaded.suggestedFilename(),new RegExp('^'+assetId+'(?:\\.txt)?$'));
     assert.equal(fs.readFileSync(await downloaded.path(),'utf8'),bytes);
    }
    assert.deepEqual(networkDownloads.slice(beforeMultiple),expected.map(([,assetId])=>'/api/v1/assets/'+assetId+'?proxy=1'));
    const beforeRestricted=seen.filter(x=>x.path.startsWith('/api/v1/assets/')).length;
    await p.goto(origin+page+'?multiple&blocked');
    await attachment.nth(2).getByRole('status').waitFor();
    assert.equal(await attachment.getByRole('link').count(),0);
    assert.equal(seen.filter(x=>x.path.startsWith('/api/v1/assets/')).length,beforeRestricted);
    const accesses=()=>seen.filter(x=>x.path.startsWith('/api/v1/assets/'+id));
    assert.equal(networkDownloads.length,beforeDownload+scenarios.length+3);
    for(const variant of ['?blocked','?invalid']){
     const before=accesses().length;
     await p.goto(origin+page+variant);
     await attachment.getByRole('status').waitFor();
     assert.equal(await attachment.getByRole('link').count(),0);
     assert.equal(accesses().length,before);
    }
    errorAsset=true;
    await p.goto(origin+page);
    await attachment.getByText('暂时无法读取附件状态。',{exact:true}).waitFor();
    assert.equal(await attachment.getByRole('link').count(),0);
    assert.equal(networkDownloads.length,beforeDownload+scenarios.length+3);
    assert.equal(seen.some(x=>x.path.endsWith('/preview')),false);
    assert.deepEqual(attempted,[]);
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    console.log('PASS ordinary attachment author and download-only reader at '+width);
   }finally{await ctx.close();}
  }
 }finally{await b?.close();await server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
