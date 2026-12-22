'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const http=require('node:http');
const path=require('node:path');
const {fixtureHttpOrigin}=require('./fixture-loopback.cjs');
const origin=fixtureHttpOrigin(process.env.SMARTCOURSE_UI_ORIGIN||'http://127.0.0.1:5193','SMARTCOURSE_UI_ORIGIN');
const fixtureUrl=new URL(origin);
const bindHost=fixtureUrl.hostname==='[::1]'?'::1':fixtureUrl.hostname;
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const executablePath=process.env.SMARTCOURSE_CHROMIUM;
const output=process.env.SMARTCOURSE_VISUAL_DIR||'.local/markdown-images';
const fixtures=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-md-image-'));
const asset=(n)=>'/api/v1/assets/aaaaaaaa-aaaa-4aaa-8aaa-'+String(n).padStart(12,'0');
const tiny=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHUlEQVR4nGO0iar4z0ABYKJE86gBowaMGjCYDAAAlAQCLVC9ZQcAAAAASUVORK5CYII=','base64');
async function checkMarkdownHeightGrip(browser){
 for(const {width,touch,min} of [{width:320,touch:true,min:44},{width:390,touch:true,min:44},{width:390,touch:false,min:44},{width:1024,touch:true,min:44},{width:1440,touch:false,min:24}]){
  const context=await browser.newContext({viewport:{width,height:760},hasTouch:touch,isMobile:touch,deviceScaleFactor:1,serviceWorkers:'block'});
  const page=await context.newPage();
  try{
   await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
   await page.goto(origin+'/tests/markdown_images_mock.html');
   const grip=page.getByRole('button',{name:'调整 Markdown 编辑器高度',exact:true});
   const viewport=page.locator('.markdown-edit-viewport');
   await grip.scrollIntoViewIfNeeded();
   const target=await grip.boundingBox();
   assert(target);
   if(min===44)assert(target.height>=44&&target.width>=44,'Markdown resize target at '+width+'/'+touch+' is '+target.height+'px (need 44px)');
   else assert.equal(target.height,min,'desktop fine-pointer grip height unchanged');
   assert.equal(await page.evaluate(()=>matchMedia('(any-pointer: coarse)').matches),touch);
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Markdown sizing leaves no page overflow');
   const initial=await viewport.evaluate(el=>el.getBoundingClientRect().height);
   const x=Math.round(target.x+target.width/2),y=Math.round(target.y+target.height-6);
   assert(await grip.evaluate((el,{x,y})=>document.elementFromPoint(x,y)===el,{x,y}),'visible handle edge is part of the target');
   if(touch){
    const cdp=await context.newCDPSession(page);
    try{
     await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
     await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y+34}]});
     await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    }finally{await cdp.detach();}
   }else{
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x,y+34,{steps:3});await page.mouse.up();
   }
   assert.equal(await viewport.evaluate(el=>parseFloat(el.style.height)),Math.round(initial+34),'genuine pointer drag changes the viewport by its full delta');
   await page.getByLabel('独立附件',{exact:true}).focus();
   await page.keyboard.press('Shift+Tab');
   assert(await grip.evaluate(el=>document.activeElement===el),'grip stays reachable in normal keyboard order');
   await page.keyboard.press('ArrowDown');
   assert.equal(await viewport.evaluate(el=>parseFloat(el.style.height)),Math.round(initial+66));
   await page.keyboard.press('ArrowUp');
   assert.equal(await viewport.evaluate(el=>parseFloat(el.style.height)),Math.round(initial+34));
   await page.keyboard.press('Home');
   assert.equal(await viewport.evaluate(el=>el.style.height),'192px');
   await page.keyboard.press('End');
   assert.equal(await viewport.evaluate(el=>parseFloat(el.style.height)),await page.evaluate(()=>innerHeight-72));
   await page.keyboard.press('Enter');
   assert.deepEqual(await viewport.evaluate(el=>[el.style.height,el.getBoundingClientRect().height]),['',initial]);
   await page.keyboard.press('ArrowDown');await page.keyboard.press('Space');
   assert.deepEqual(await viewport.evaluate(el=>[el.style.height,el.getBoundingClientRect().height]),['',initial]);
   assert.equal(await page.locator('#saved').textContent(),'前文\n\n后文','resizing does not change Markdown');
   console.log('PASS Markdown author height grip '+width+'px '+(touch?'touch':'fine')+': '+target.height+'px; pointer, Tab, bounds and reset');
  }finally{await context.close();}
 }
}
async function main(){
 fs.mkdirSync(output,{recursive:true});
 const disk=path.join(fixtures,'dragged.png');fs.writeFileSync(disk,tiny);
 let storage;
 const api=http.createServer(async(req,res)=>{
  const reply=(status,json)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(json));};
  if(req.url==='/api/v1/me')return reply(200,{upload_max_mib:20});
  if(req.url==='/api/v1/storage/uploads')return reply(200,{mode:'proxy'});
  if(req.url.startsWith('/api/v1/assets/')&&req.method==='GET'){res.writeHead(200,{'Content-Type':'image/png'});res.end(tiny);return;}
  if(req.url!=='/api/v1/assets'||req.method!=='POST'||!storage)return reply(404,{error:'fixture route not found'});
  const current=storage;
  const id=++current.count;
  try{
   const bytes=[];for await(const chunk of req)bytes.push(chunk);
   assert.ok(Buffer.concat(bytes).includes('ftypavif'),'The existing uploader must transmit encoded AVIF, not raw PNG.');
   if(current.gate)await current.gate;
   if(current.fail)reply(422,{error:'测试：存储不可用'});
   else reply(200,{id:path.basename(asset(id)),url:asset(id),media_type:'image/avif'});
  }catch(error){if(!req.destroyed){console.error(error);reply(500,{error:'编码字节不符'});}}
 });
 await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve));
 // Run the real Vite proxy → disposable HTTP receiver, not route.fulfill for XHR.
 // This is needed for genuine XMLHttpRequestUpload progress events before response.
 const previousApiTarget=process.env.SMARTCOURSE_API_TARGET;
 process.env.SMARTCOURSE_API_TARGET='http://127.0.0.1:'+api.address().port;
 let vite,browser;
 try {
  const {createServer}=await import('vite');
  vite=await createServer({root:path.join(__dirname,'..'),cacheDir:path.join(fixtures,'vite'),server:{host:bindHost,port:Number(fixtureUrl.port||'80'),strictPort:true}});
  await vite.listen();
  assert.equal(vite.httpServer.address().port,Number(fixtureUrl.port||'80'),'Vite bound the exact fixture port');
  browser=await chromium.launch({headless:true,executablePath,args:['--no-sandbox']});
  await checkMarkdownHeightGrip(browser);
  for(const width of [320,390,1440]){
   const context=await browser.newContext({viewport:{width,height:width===320?600:850},serviceWorkers:'block'});
   await context.grantPermissions(['clipboard-read','clipboard-write'],{origin});
   const page=await context.newPage();
   page.setDefaultTimeout(12000);
   const errors=[];page.on('pageerror',e=>errors.push(String(e)));page.on('console',msg=>{if(msg.type()==='error')console.log('browser:',msg.text());});
   storage={count:0,fail:false,gate:null};
   let release;
   const observed=[];
   let releaseWasm;
   const wasmGate=new Promise(done=>{releaseWasm=done;});
   // Playwright visits most recently registered page routes first. The
   // named image fixture is fulfilled in memory; all other HTTP requests
   // must reach this strictly same-origin guard before reaching the network.
   await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
   await page.route(url=>url.origin===origin&&/avif_enc[^/]*\.wasm$/.test(url.pathname),async route=>{
    await wasmGate;await route.fallback();
   });
   await page.route('https://images.example.com/**',route=>{
    observed.push({url:route.request().url(),headers:route.request().headers()});
    return route.fulfill({contentType:'image/png',headers:{'Cross-Origin-Resource-Policy':'cross-origin'},body:tiny});
   });
   await page.goto(origin+'/tests/markdown_images_mock.html?external');
   if(width===390)await page.evaluate(()=>{document.documentElement.dataset.theme='dark';document.documentElement.dataset.themeSurface='workspace';});
   const editable=page.locator('.mdxeditor-rich-text-editor [contenteditable="true"]');
   const dialog=page.getByRole('dialog',{name:'插入图片'});
   const opener=page.locator('.markdown-insert-image');
   const clipboardKey=process.platform==='darwin'?'Meta+v':'Control+v';
   await editable.locator('p').first().click();
   await page.keyboard.press('Home');
   await opener.click();
   await dialog.waitFor();
   assert.equal(await page.locator(':focus').textContent(),'选择图片文件');
   await page.keyboard.press('Escape');
   await dialog.waitFor({state:'hidden'});
   await page.waitForFunction(()=>document.activeElement?.classList.contains('markdown-insert-image'));
   await opener.focus();
   await page.keyboard.press('Enter');
   await dialog.waitFor();
   const bounds=await dialog.evaluate(el=>{
    const b=el.getBoundingClientRect(),h=el.querySelector('header p').getBoundingClientRect(),f=el.querySelector('fieldset').getBoundingClientRect();
    return [b.left,b.right,b.top,b.bottom,h.bottom,f.top,el.scrollWidth,el.clientWidth];
   });
   assert.ok(bounds[0]>=0&&bounds[1]<=width&&bounds[2]>=0&&bounds[3]<=(width===320?600:850));
   assert.ok(bounds[4]+10<=bounds[5]&&bounds[6]<=bounds[7]+1,'title and full description fit above fields; no horizontal overflow: '+bounds);
   for(let i=0;i<12;i++){
    await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(()=>document.activeElement===document.body||!!document.activeElement.closest('dialog[open]')),'tab cannot access background');
   }
   await page.screenshot({path:path.join(output,'dialog-'+width+'.png')});
   await dialog.getByRole('button',{name:'图片链接'}).click();
   await dialog.getByRole('textbox',{name:'图片地址'}).fill('https://images.example.com/probe.svg');
   await dialog.getByRole('button',{name:'插入图片',exact:true}).click();
   await dialog.getByRole('alert').waitFor();
   await dialog.getByRole('textbox',{name:'图片地址'}).fill('https://images.example.com/safe.png');
   await dialog.getByRole('textbox',{name:/替代文字/}).fill('远程示例');
   await dialog.getByRole('textbox',{name:/图片标题/}).fill('有效标题');
   await dialog.getByRole('button',{name:'插入图片',exact:true}).click();
   await dialog.waitFor({state:'hidden'});
   await editable.getByRole('img',{name:'远程示例'}).waitFor();
   assert.equal(await editable.getByRole('img',{name:'远程示例'}).getAttribute('title'),'有效标题');
   assert.equal(await editable.getByRole('img',{name:'远程示例'}).evaluate(el=>el.naturalWidth),16);
   const md=await page.locator('#saved').textContent();
   assert.ok(md.indexOf('https://images.example.com/safe.png')<md.indexOf('前文'),md);
   assert.ok(observed.some(x=>x.url.endsWith('/safe.png')&&!x.headers.referer),JSON.stringify(observed));
   assert.ok(observed.every(x=>!x.url.endsWith('.svg')));
   await editable.locator('p').last().click();
   await page.keyboard.press('End');
   await opener.click();
   await dialog.waitFor();
   const chosen=page.waitForEvent('filechooser');
   await dialog.getByRole('button',{name:'选择图片文件'}).click();
   await (await chosen).setFiles(disk);
   storage.gate=new Promise(done=>{release=done;});
   await dialog.getByRole('button',{name:'插入图片',exact:true}).click();
   if(storage.count===0){
    await dialog.getByText('正在编码图片 · AVIF',{exact:true}).waitFor();
    assert.equal(await dialog.locator('progress').getAttribute('value'),null,'encoding ratio must remain indeterminate');
    await page.screenshot({path:path.join(output,'encoding-'+width+'.png')});releaseWasm();
   }
   await dialog.getByText('正在上传',{exact:false}).waitFor().catch(async e=>{console.log('upload attempts=',storage.count,'dialog=',await dialog.textContent().catch(()=>''));throw e;});
   await dialog.locator('progress[value]').waitFor();
   await page.waitForFunction(()=>document.querySelector('dialog progress')?.value>0);
   const cancelling=dialog.getByRole('button',{name:'取消上传',exact:true});
   assert(await cancelling.evaluate(button=>{const b=button.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2;return b.height>=44&&b.top>=0&&b.bottom<=innerHeight&&b.left>=0&&b.right<=innerWidth&&button.contains(document.elementFromPoint(x,y));}),'cancel remains visible and reachable during upload');
   for(const element of [dialog.locator('.markdown-image-progress [role=status]'),dialog.locator('progress')]){
    assert(await element.evaluate(el=>{const b=el.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2;return b.height>0&&b.top>=0&&b.bottom<=innerHeight&&el.contains(document.elementFromPoint(x,y));}),'upload status and progress remain visible with cancel');
   }
   await page.screenshot({path:path.join(output,'upload-'+width+'.png')});
   release();storage.gate=null;
   await dialog.waitFor({state:'hidden'});
   assert.equal(storage.count,1);
   let text=await page.locator('#saved').textContent();
   assert.ok(text.indexOf('后文')<text.indexOf(asset(1)),text);
   await page.evaluate(async()=>{
    const surface=document.createElement('canvas');surface.width=16;surface.height=16;
    const ctx=surface.getContext('2d');ctx.fillStyle='#ca2';ctx.fillRect(0,0,16,16);
    const blob=await new Promise(done=>surface.toBlob(done,'image/png'));
    await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);
   });
   await editable.locator('p').first().click();
   await page.keyboard.press('End');
   await page.keyboard.press(clipboardKey);
   await page.waitForFunction(a=>document.querySelector('#saved').textContent.includes(a),asset(2));
   assert.equal(storage.count,2,'browser clipboard image uploads exactly once');
   // Use Chromium's native drag-file protocol, not a DOM-only drop handler invocation.
   const cdp=await context.newCDPSession(page),target=editable.locator('p').last();
   await target.scrollIntoViewIfNeeded();
   const p=await target.boundingBox();
   const position={x:p.x+Math.min(13,p.width/2),y:p.y+p.height/2};
   assert.ok(await page.evaluate(({x,y})=>!!document.elementFromPoint(x,y)?.closest('.mdxeditor-rich-text-editor [contenteditable]'),position));
   await page.evaluate(()=>{
    window.__transferEvents=[];
    for(const type of ['dragenter','dragover','drop'])document.addEventListener(type,e=>{
     window.__transferEvents.push({type:e.type,trusted:e.isTrusted,fileCount:e.dataTransfer.files.length,items:[...e.dataTransfer.items].map(({kind,type})=>[kind,type]),types:[...e.dataTransfer.types]});
    },true);
   });
   const data={items:[],files:[disk],dragOperationsMask:1};
   for(const type of ['dragEnter','dragOver','drop'])await cdp.send('Input.dispatchDragEvent',{type,...position,data});
   await page.waitForFunction(a=>document.querySelector('#saved').textContent.includes(a),asset(3)).catch(async e=>{
    console.log('drag:',JSON.stringify(await page.evaluate(()=>window.__transferEvents)), 'page errors:',errors,'uploads:',storage.count,'alert:',await dialog.getByRole('alert').textContent({timeout:1000}).catch(()=>null));throw e;
   });
   assert.equal(storage.count,3,'browser dropped image uploads exactly once');
   assert.ok((await page.evaluate(()=>window.__transferEvents)).some(event=>event.type==='drop'&&event.trusted&&event.fileCount===1));
   const textDrag={items:[{mimeType:'text/plain',data:'纯文本拖放'}],dragOperationsMask:1};
   for(const type of ['dragEnter','dragOver','drop'])await cdp.send('Input.dispatchDragEvent',{type,...position,data:textDrag});
   assert.ok((await page.evaluate(()=>window.__transferEvents)).some(event=>event.type==='drop'&&event.trusted&&event.types.includes('text/plain')));
   assert.equal(await dialog.count(),0,'text drop must not start an image upload or dialog');
   await page.evaluate(()=>navigator.clipboard.writeText(' 原生文字粘贴'));
   await editable.locator('p').last().click();
   await page.keyboard.press('End');await page.keyboard.press(clipboardKey);
   await page.waitForFunction(()=>document.querySelector('#saved').textContent.includes('原生文字粘贴'));
   assert.equal(storage.count,3);
   await page.getByLabel('独立附件').setInputFiles(disk);
   assert.equal(await page.getByLabel('独立附件').evaluate(el=>el.files[0].name),'dragged.png');
   assert.equal(storage.count,3,'non-editor attachment stays independent');
   storage.fail=true;
   await opener.click();await dialog.locator('input[type=file]').setInputFiles(disk);
   await dialog.getByRole('button',{name:'插入图片',exact:true}).click();
   await dialog.getByRole('alert').filter({hasText:'存储不可用'}).waitFor();
   assert.equal(storage.count,4);
   assert.ok(!(await page.locator('#saved').textContent()).includes(asset(4)));
   storage.fail=false;
   await dialog.getByRole('button',{name:'重试上传'}).click();
   await dialog.waitFor({state:'hidden'});
   assert.equal(storage.count,5);
   assert.ok((await page.locator('#saved').textContent()).includes(asset(5)));
   storage.gate=new Promise(done=>{release=done;});
   await opener.click();await dialog.locator('input[type=file]').setInputFiles(disk);
   await dialog.getByRole('button',{name:'插入图片',exact:true}).click();
   await dialog.getByText('正在上传',{exact:false}).waitFor().catch(async e=>{console.log('upload attempts=',storage.count,'dialog=',await dialog.textContent().catch(()=>''));throw e;});
   await dialog.getByRole('button',{name:'取消上传'}).click();
   await dialog.getByText('已取消上传，正文未添加图片。').waitFor();
   release();storage.gate=null;await page.keyboard.press('Escape');
   assert.ok(!(await page.locator('#saved').textContent()).includes(asset(6)));
   await page.goto(origin+'/tests/markdown_images_mock.html?unsafe&external');
   await editable.waitFor();
   await page.locator('#html-preview img').nth(2).waitFor();
   assert.equal(await page.locator('#html-preview img').first().getAttribute('src'),null);
   assert.equal(await page.locator('#html-preview img').nth(2).getAttribute('referrerpolicy'),'no-referrer');
   await page.getByRole('button',{name:'预览',exact:true}).click();
   await page.getByLabel('Markdown 预览').waitFor();
   assert.ok(observed.every(x=>!x.url.endsWith('.svg')&&!x.headers.referer),JSON.stringify(observed));
   assert.deepEqual(errors,[]);
   await context.close();
   console.log(width+': dialog, keyboard, upload/AVIF, real clipboard, browser file drag, text/attachment, cancel/retry, URL/preview');
  }
 }finally{await browser?.close();await vite?.close();if(previousApiTarget===undefined)delete process.env.SMARTCOURSE_API_TARGET;else process.env.SMARTCOURSE_API_TARGET=previousApiTarget;api.closeAllConnections();await new Promise(done=>api.close(done));fs.rmSync(fixtures,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
