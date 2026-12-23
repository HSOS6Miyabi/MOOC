'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const long='预计报告-'+ 'Abcdefghij'.repeat(22)+'.txt',short='synthetic-unnamed-reply.txt';
const file=name=>({name,mimeType:'text/plain',buffer:Buffer.from('synthetic 5')});
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 assert(Buffer.byteLength(long)<=255&&long.length>220);
 const root=path.resolve(__dirname,'..'),cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-discussion-ready-attachment-'));
 const port=await new Promise((resolve,reject)=>{const reservation=net.createServer();reservation.on('error',reject);reservation.listen(0,'127.0.0.1',()=>{const port=reservation.address().port;reservation.close(error=>error?reject(error):resolve(port));});});
 const vite=await createServer({configFile:false,root,cacheDir,plugins:[react()],optimizeDeps:{entries:['tests/discussion_upload_picker_mock.html']},
  server:{host:'127.0.0.1',port,strictPort:true,hmr:false,fs:{allow:[root,fs.realpathSync(path.join(root,'node_modules'))]}}});
 let browser;
 try{
  await vite.listen();const origin='http://127.0.0.1:'+vite.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server']});
  const red=[];
  for(const width of [320,390,1440]){
   const mobile=width<500,ctx=await browser.newContext({viewport:{width,height:850},isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
   const page=await ctx.newPage(),unexpected=[],posts=[],initializations=[],errors=[];
   let allowReply;const settle=new Promise(resolve=>{allowReply=resolve;});
   page.setDefaultTimeout(8000);
   page.on('pageerror',e=>errors.push(e.message));
   try{
    await page.route('**/*',async route=>{
     const req=route.request(),u=new URL(req.url()),p=u.pathname,j=json=>route.fulfill({json});
     if(u.origin!==origin){unexpected.push(u.origin);return route.abort();}
     if(!p.startsWith('/api/'))return route.continue();
     if(p==='/api/v1/classes/fixture-class/comments'&&req.method()==='GET')return j({items:[],attachment_max_bytes:1024,more:false,next_before:null});
     if(p==='/api/v1/me'&&req.method()==='GET')return j({upload_max_mib:1});
     if(p==='/api/v1/storage/uploads'&&req.method()==='POST'){
      const body=req.postDataJSON();assert.equal(body.discussion_class_id,'fixture-class');initializations.push(body.name);return j({mode:'proxy'});
     }
     if(p==='/api/v1/assets'&&req.method()==='POST'){
      assert.equal(u.searchParams.get('discussion_class_id'),'fixture-class');
      const parts=req.postDataBuffer()?.toString('utf8')||'';
      const name=/filename="([^"]+)"/.exec(parts)?.[1];
      assert([long,short].includes(name));assert(parts.includes('synthetic 5'));
      posts.push(name);
      await settle;
      const id='00000000-0000-4000-8000-000000000'+(name===long?'901':'902');
      return j({id,url:'/api/v1/assets/'+id,name:name===short?'':name,media_type:'text/plain',state:'ready',size:11,metadata:{}});
     }
     unexpected.push([req.method(),p]);return route.abort();
    });
    await page.goto(origin+'/tests/discussion_upload_picker_mock.html');
    const compose=page.locator('.comment-compose'),picker=compose.getByRole('button',{name:'选择或拖入附件',exact:true}),input=compose.locator('input[type=file]');
    const draft=compose.getByRole('textbox',{name:'讨论内容'});
    await picker.focus(); await page.waitForFunction(el=>document.activeElement===el&&!el.disabled,await picker.elementHandle());
    async function choose(key){
     await page.bringToFront();
     const [native]=await Promise.all([page.waitForEvent('filechooser'),picker.press(key)]);
     assert(await native.element().evaluate((e,input)=>e===input,await input.elementHandle()));
     return native;
    }
    const empty=await choose('Enter');await empty.setFiles([]);
    assert.equal(posts.length,0);assert.equal(initializations.length,0);
    assert(await picker.evaluate(el=>document.activeElement===el),'native empty result keeps chooser focus');
    // Separate the ready-state geometry probe from headless native dialog timing.
    await input.setInputFiles([file(long),file(short)]);
    const pending=compose.locator('.pending-image').filter({hasText:long});await pending.waitFor();
    assert.equal(await pending.getByText(long,{exact:true}).textContent(),long);
    assert.equal(await pending.getByRole('button',{name:'移除'+long,exact:true}).count(),1);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'pending name and action remain horizontally contained');
    allowReply();
    const longLink=compose.getByRole('link',{name:long,exact:true}),shortLink=compose.getByRole('link',{name:short,exact:true});
    await longLink.waitFor();await shortLink.waitFor();
    assert.equal(await longLink.getAttribute('title'),long);assert.equal(await shortLink.getAttribute('title'),short);
    assert.deepEqual(posts.toSorted(),[long,short].toSorted());assert.deepEqual(initializations.toSorted(),[long,short].toSorted());
    const longRow=compose.locator('.discussion-file').filter({has:page.getByRole('link',{name:long,exact:true})}),shortRow=compose.locator('.discussion-file').filter({has:page.getByRole('link',{name:short,exact:true})});
    const one=longRow.locator('[data-discussion-remove-attached]'),two=shortRow.locator('[data-discussion-remove-attached]');
    const names=await Promise.all([one.getAttribute('aria-label'),two.getAttribute('aria-label')]);
    if(names[0]!=='移除附件：'+long||names[1]!=='移除附件：'+short)red.push({width,issue:'distinct ready removal names absent',same:names[0]===names[1]});
    const unread = link=>link.locator('span').evaluate(e=>({scrollHeight:e.scrollHeight,clientHeight:e.clientHeight,height:e.getBoundingClientRect().height,lineHeight:parseFloat(getComputedStyle(e).lineHeight),text:e.textContent,id:e.id}));
    const verifyPreview=async(row,link,expected)=>{
     const shape=await unread(link),toggle=row.locator('.discussion-draft-name-toggle');
     assert.equal(shape.text,expected,'complete original filename remains in the link');
     assert(shape.height<=shape.lineHeight*3+1,'default ready filename exceeds three lines');
     assert.equal(await toggle.count(),shape.scrollHeight>shape.clientHeight+1?1:0,'only genuinely truncated names offer expansion');
     return shape;
    };
    const longHref=await longLink.getAttribute('href'),shortHref=await shortLink.getAttribute('href');
    const shape=await verifyPreview(longRow,longLink,long);
    await verifyPreview(shortRow,shortLink,short);
    assert.equal(await shortRow.locator('.discussion-draft-name-toggle').count(),0,'short filename has no redundant expansion control');
    if(shape.scrollHeight>shape.clientHeight+1){
     const expand=longRow.getByRole('button',{name:'展开完整文件名',exact:true}),collapse=longRow.getByRole('button',{name:'收起完整文件名',exact:true});
     assert.equal(await expand.getAttribute('aria-expanded'),'false');
     assert.equal(await expand.getAttribute('aria-controls'),shape.id);
     const box=await expand.boundingBox();assert(box&&box.width>=44&&box.height>=44,'name disclosure target must be at least 44px');
     await longLink.focus();await page.keyboard.press('Tab');
     assert(await expand.evaluate(e=>document.activeElement===e),'filename disclosure is reachable from the link by keyboard');
     await page.keyboard.press('Enter');await collapse.waitFor();
     assert.equal(await collapse.getAttribute('aria-expanded'),'true');
     const full=await unread(longLink);
     if(full.scrollHeight>full.clientHeight+1)red.push({width,issue:'expanded ready filename visually clipped',...full});
     assert.equal(full.text,long);
     const selected=await longLink.locator('span').evaluate(e=>{const selection=getSelection(),range=document.createRange();range.selectNodeContents(e);selection.removeAllRanges();selection.addRange(range);const text=selection.toString();selection.removeAllRanges();return text;});
     assert.equal(selected,long,'expanded original filename is selectable without using clipboard');
     await page.keyboard.press('Escape');await expand.waitFor();
     assert(await expand.evaluate(e=>document.activeElement===e),'collapse returns focus to filename disclosure');
     await verifyPreview(longRow,longLink,long);
     if(mobile){
      await expand.tap();await collapse.waitFor();const expandedByTouch=await unread(longLink);
      assert(expandedByTouch.scrollHeight<=expandedByTouch.clientHeight+1,'touch expansion reveals the full name');
      await collapse.tap();await expand.waitFor();await verifyPreview(longRow,longLink,long);
     }
    }
    const syncPreview=()=>page.waitForFunction(names=>names.every(name=>{const link=[...document.querySelectorAll('.comment-compose .discussion-file a')].find(e=>e.title===name);const span=link?.querySelector('span');if(!span)return false;const row=link.closest('.discussion-file'),toggle=row?.querySelector('.discussion-draft-name-toggle');return (span.scrollHeight>span.clientHeight+1)===Boolean(toggle);}),[long,short]);
    await page.setViewportSize({width:mobile?1440:390,height:850});await syncPreview();
    await verifyPreview(longRow,longLink,long);await verifyPreview(shortRow,shortLink,short);
    await page.setViewportSize({width,height:850});await syncPreview();
    await verifyPreview(longRow,longLink,long);await verifyPreview(shortRow,shortLink,short);
    assert.equal(await shortRow.locator('.discussion-draft-name-toggle').count(),0);
    assert.equal(await longLink.getAttribute('href'),longHref);assert.equal(await shortLink.getAttribute('href'),shortHref);
    assert.equal(await longLink.getAttribute('title'),long);assert.equal(await shortLink.getAttribute('title'),short);
    if(mobile)for(const b of [one,two]){
     const box=await b.boundingBox();
     if(!box||box.width<44||box.height<44)red.push({width,issue:'ready remove target shorter than 44px',w:box?.width,h:box?.height});
    }
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'ready names remain horizontally contained');
    const first=compose.locator('.discussion-file').first().locator('[data-discussion-remove-attached]'),second=compose.locator('.discussion-file').last().locator('[data-discussion-remove-attached]');
    await draft.fill('听课讨论草稿（合成）');
    await first.focus();await page.keyboard.press('Space');
    await compose.locator('.discussion-file').nth(1).waitFor({state:'detached'});
    const nextFocused=await second.evaluate(e=>document.activeElement===e);
    if(!nextFocused)red.push({width,issue:'keyboard removal loses surviving attachment focus'});
    await second.focus();await page.keyboard.press('Enter');
    await compose.locator('.discussion-file').first().waitFor({state:'detached'});
    if(!await picker.evaluate(e=>document.activeElement===e))red.push({width,issue:'keyboard removal of last attachment loses chooser focus'});
    assert.equal(await draft.inputValue(),'听课讨论草稿（合成）');
    assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
    console.log('discussion '+width+' native Enter chooser; empty result made no POST; long and absent-name fallback rendered; two fixture uploads only, no publish or download');
   }finally{allowReply();await ctx.close();}
  }
  assert.deepEqual(red,[],'ready discussion attachment display, naming and keyboard removal');
 }finally{await browser?.close();await vite.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
