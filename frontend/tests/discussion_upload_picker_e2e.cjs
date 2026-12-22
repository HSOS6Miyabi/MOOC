'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5173';
const mock=origin+'/tests/discussion_upload_picker_mock.html';
const output=path.join(process.env.SMARTCOURSE_VISUAL_DIR||'.local/ui-visual','discussion-upload');
function json(route,status,value){return route.fulfill({status,contentType:'application/json',body:JSON.stringify(value)});}
const fixture=(name,size=5)=>({name,mimeType:'text/plain',buffer:Buffer.alloc(size,65)});
async function main(){
 fs.mkdirSync(output,{recursive:true});
 const browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
 try{
  for(const width of [320,390,1440]){
   const context=await browser.newContext({viewport:{width,height:850}}),page=await context.newPage();
   page.setDefaultTimeout(15000);
   let posts=0,direct=0,mutations=0,mode='ok',releaseHold=null;
   const scopes=[],qualityDirect=[],qualityMultipart=[],imageAssets=new Map();
   await page.route('**/api/v1/**',async route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname;
    if(p==='/api/v1/classes/fixture-class/comments'){if(req.method()!=='GET')mutations++;return json(route,200,{items:[],attachment_max_bytes:1024,more:false,next_before:null});}
    if(p==='/api/v1/me')return json(route,200,{upload_max_mib:1});
    if(p==='/api/v1/storage/uploads'&&req.method()==='POST'){
     direct++;
     const data=req.postDataJSON();
     assert.equal(data.discussion_class_id,'fixture-class');
     if(data.name.endsWith('.avif'))qualityDirect.push({name:data.name,lossless:data.lossless,size:data.size});
     return json(route,200,{mode:'proxy'});
    }
    if(p==='/api/v1/assets'&&req.method()==='POST'){
     posts++;scopes.push(url.searchParams.get('discussion_class_id'));
     const name=/filename="([^"]+)"/.exec(req.postDataBuffer()?.toString('utf8')||'')?.[1]||'fixture.txt';
     if(mode==='hold'){await new Promise(done=>{releaseHold=done});try{await route.abort();}catch{}return;}
     const failAfterHold=mode==='hold-fail';
     if(mode==='hold-ok'||failAfterHold)await new Promise(done=>{releaseHold=done});
     if(failAfterHold){mode='ok';return json(route,503,{error:{message:'合成上传失败'}});}
     if(mode==='fail'){mode='ok';return json(route,503,{error:{message:'合成上传失败'}});}
     const id='00000000-0000-4000-8000-'+String(posts).padStart(12,'0');
     if(name.endsWith('.avif')){
      const body=req.postDataBuffer(),boundary=/boundary=([^;]+)/.exec(req.headers()['content-type'])?.[1]?.replace(/^"|"$/g,'');
      assert.ok(body&&boundary);
      const fileStart=body.indexOf(Buffer.from(`filename="${name}"`));
      const payloadStart=body.indexOf(Buffer.from('\r\n\r\n'),fileStart)+4;
      const payloadEnd=body.indexOf(Buffer.from('\r\n--'+boundary),payloadStart);
      assert.ok(fileStart>=0&&payloadStart>fileStart&&payloadEnd>payloadStart);
      const bytes=body.subarray(payloadStart,payloadEnd),lossless=/name="lossless"\r\n\r\n(true|false)\r\n/.exec(body.toString('latin1'))?.[1];
      assert.equal(bytes.subarray(4,12).toString('ascii'),'ftypavif');
      assert.ok(bytes.length>0&&bytes.length<=1024);assert.ok(['true','false'].includes(lossless));
      qualityMultipart.push({name,lossless:lossless==='true',size:bytes.length,id});imageAssets.set(id,bytes);
      return json(route,200,{id,url:'/api/v1/assets/'+id,name,media_type:'image/avif',state:'ready',size:bytes.length,metadata:{width:8,height:8}});
     }
     return json(route,200,{id,url:'/api/v1/assets/'+id,name,media_type:'text/plain',state:'ready',size:5,metadata:{}});
    }
    const image=imageAssets.get(p.split('/').at(-1));
    if(req.method()==='GET'&&image)return route.fulfill({status:200,contentType:'image/avif',body:image});
    return json(route,200,{});
   });
   await page.goto(mock,{waitUntil:'domcontentloaded'});
   const input=page.getByLabel('选择或拖入附件'), picker=page.locator('.comment-compose .upload-picker');
   await page.waitForFunction(()=>!document.querySelector('.comment-compose input[type=file]')?.disabled);
   await picker.scrollIntoViewIfNeeded();
   const pickButton=picker.locator('.upload-picker-button'),pickBounds=await pickButton.boundingBox();assert.ok(pickBounds&&pickBounds.height>=44);
   const quality=page.getByRole('checkbox',{name:'优先保留画质',exact:true});
   assert.equal(await quality.count(),1);assert.equal(await quality.isChecked(),false);
   assert.equal(await quality.isEnabled(),true);
   assert.doesNotMatch(await page.locator('.comment-compose').innerText(),/AVIF/);
   assert.equal(await page.locator('.discussion-quality-option small').innerText(),'仅图片');
   const qualityBounds=await page.locator('.discussion-quality-option').boundingBox();assert.ok(qualityBounds&&qualityBounds.height>=44);
   const qualityLayout=await page.evaluate(()=>{const q=document.querySelector('.discussion-quality-option').getBoundingClientRect(),p=document.querySelector('.comment-compose .upload-picker-button').getBoundingClientRect();return {q:{left:q.left,right:q.right,top:q.top,bottom:q.bottom},p:{left:p.left,right:p.right,top:p.top,bottom:p.bottom},width:innerWidth};});
   assert.ok(qualityLayout.q.left>=0&&qualityLayout.q.right<=width+1,JSON.stringify(qualityLayout));
   assert.equal(qualityLayout.q.left<qualityLayout.p.right&&qualityLayout.q.right>qualityLayout.p.left&&qualityLayout.q.top<qualityLayout.p.bottom&&qualityLayout.q.bottom>qualityLayout.p.top,false,'preference must not cover the native picker');
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
   for(const theme of ['light','dark']){
    await page.evaluate(theme=>{document.documentElement.dataset.themeSurface='workspace';document.documentElement.dataset.theme=theme;},theme);
    const contrast=await page.evaluate(()=>{
     const rgba=value=>{const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.fillStyle=value;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].map((n,i)=>i===3?n/255:n);};
     const blend=(top,bottom)=>top.slice(0,3).map((n,i)=>n*top[3]+bottom[i]*(1-top[3])).concat(1);
     const luminance=rgb=>rgb.slice(0,3).map(n=>{const v=n/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((sum,n,i)=>sum+n*[.2126,.7152,.0722][i],0);
     return [...document.querySelectorAll('.discussion-quality-option span,.discussion-quality-option small')].map(el=>{
      const ancestors=[];for(let a=el;a;a=a.parentElement)ancestors.unshift(a);
      const background=ancestors.reduce((acc,a)=>blend(rgba(getComputedStyle(a).backgroundColor),acc),[255,255,255,1]);
      const foreground=blend(rgba(getComputedStyle(el).color),background),a=luminance(foreground),b=luminance(background);
      return {text:el.textContent,foreground:foreground.slice(0,3),background:background.slice(0,3),ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
     });
    });
    assert.equal(contrast.length,2);for(const result of contrast)assert.ok(result.ratio>=4.5,`image quality contrast ${width}/${theme}: ${JSON.stringify(result)}`);
    console.log(`DISCUSSION_QUALITY_CONTRAST ${width}/${theme} ${JSON.stringify(contrast)}`);
    await page.screenshot({path:path.join(output,'discussion-picker-'+theme+'-'+width+'.png'),fullPage:true,animations:'disabled'});
   }
   await page.evaluate(()=>{document.documentElement.dataset.theme='light';});
   assert.equal(await input.getAttribute('accept'),'image/*,video/*,.pdf,.docx,.pptx,.xlsx,.txt,.java,.zip,.vtt');
   assert.equal(await input.getAttribute('multiple'),'');
   await input.setInputFiles([]);
   assert.equal(posts,0);
   await input.setInputFiles(Array.from({length:9},(_,i)=>fixture('limit-'+i+'.txt')));
   await page.getByText('每条评论最多 8 个附件。',{exact:true}).waitFor();
   assert.equal(posts,0);assert.equal(direct,0);
   await input.setInputFiles(fixture('too-big.txt',2048));
   await page.getByText(/附件不能超过/).waitFor();
   assert.equal(posts,0);assert.equal(direct,0);
   await page.getByRole('button',{name:'移除too-big.txt'}).click();
   // Drop on the nested shared picker: only the surrounding composer accepts it.
   await picker.evaluate(el=>{
    const data=new DataTransfer();data.items.add(new File(['hello'],'drop.txt',{type:'text/plain'}));
    el.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));
   });
   await page.getByRole('link',{name:'drop.txt'}).waitFor();
   assert.equal(posts,1);assert.equal(direct,1);
   await page.getByRole('button',{name:'移除附件：drop.txt',exact:true}).click();
   mode='fail';
   await input.setInputFiles(fixture('retry.txt'));
   await page.getByRole('button',{name:'重试',exact:true}).waitFor();
   await page.getByRole('button',{name:'重试',exact:true}).click();
   await page.getByRole('link',{name:'retry.txt'}).waitFor();
   assert.equal(posts,3);assert.equal(direct,3);
   await page.getByRole('button',{name:'移除附件：retry.txt',exact:true}).click();
   mode='hold';
   await input.setInputFiles(fixture('cancel.txt'));
   await page.waitForFunction(()=>document.querySelector('.comment-compose input[type=file]')?.disabled);
   await page.waitForFunction(()=>!!document.querySelector('.pending-image progress[aria-label="附件上传"]'));
   assert.equal(await quality.isDisabled(),true);
   for(let i=0;i<100&&!releaseHold;i++)await new Promise(done=>setTimeout(done,50));
   assert.equal(typeof releaseHold,'function');
   await page.locator('.pending-image').scrollIntoViewIfNeeded();
   await page.screenshot({path:path.join(output,'discussion-pending-'+width+'.png'),fullPage:true,animations:'disabled'});
   await page.getByRole('button',{name:'移除cancel.txt'}).click();
   releaseHold();
   await page.waitForFunction(()=>!document.querySelector('.pending-image'));
   assert.equal(await page.getByRole('link',{name:'cancel.txt'}).count(),0);
   assert.equal(await quality.isEnabled(),true);
   assert.equal(posts,4);assert(scopes.every(scope=>scope==='fixture-class'));
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
   // A keyboard-focused transient control must hand focus to a useful surviving target.
   const draft=page.getByRole('textbox',{name:'讨论内容'});
   await draft.fill('保留未发布的合成讨论草稿');
   async function choose(name){
    await page.bringToFront();await pickButton.waitFor({state:'visible'});await pickButton.focus();
    await page.waitForFunction(el=>document.hasFocus()&&document.activeElement===el&&!el.disabled,await pickButton.elementHandle());
    const [native]=await Promise.all([page.waitForEvent('filechooser'),pickButton.press('Enter')]);
    assert.equal(await native.element().evaluate((el,expected)=>el===expected,await input.elementHandle()),true,'native chooser belongs to discussion attachment input');
    await native.setFiles(fixture(name));
   }
   async function focused(target){await page.waitForFunction(el=>document.activeElement===el,await target.elementHandle());}
   async function touch(target){const box=await target.boundingBox();assert.ok(box&&box.width>=44&&box.height>=44,JSON.stringify(box));assert.equal(await target.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}),true);}
   mode='hold';releaseHold=null;
   await choose('cancel-keyboard.txt');
   const remove=page.getByRole('button',{name:'移除cancel-keyboard.txt',exact:true});
   await remove.waitFor();for(let i=0;i<100&&!releaseHold;i++)await new Promise(done=>setTimeout(done,50));assert.equal(typeof releaseHold,'function');
   await remove.focus();await touch(remove);await page.keyboard.press('Space');releaseHold();
   await focused(pickButton);
   await page.screenshot({path:path.join(output,'discussion-cancel-focus-'+width+'.png'),animations:'disabled'});
   mode='hold-fail';releaseHold=null;await choose('retry-keyboard.txt');
   const firstPending=page.locator('.pending-image').filter({hasText:'retry-keyboard.txt'});
   await firstPending.waitFor();
   for(let i=0;i<100&&!releaseHold;i++)await new Promise(done=>setTimeout(done,50));assert.equal(typeof releaseHold,'function');
   const initialFocus=await firstPending.evaluate(row=>({rowFocused:document.activeElement===row,active:document.activeElement?.tagName}));
   assert.equal(initialFocus.rowFocused,true,'initial file selection must retain keyboard focus in its pending row: '+JSON.stringify(initialFocus));
   releaseHold();
   const retry=page.getByRole('button',{name:'重试',exact:true});await retry.waitFor();await focused(retry);await touch(retry);
   // A second failed retry restores its own retry control rather than losing focus.
   mode='fail';await page.keyboard.press('Enter');await retry.waitFor();await focused(retry);
   mode='ok';await page.keyboard.press('Enter');
   const attached=page.getByRole('link',{name:'retry-keyboard.txt',exact:true});await attached.waitFor();await focused(attached);
   await page.screenshot({path:path.join(output,'discussion-retry-focus-'+width+'.png'),animations:'disabled'});
   assert.equal(await draft.inputValue(),'保留未发布的合成讨论草稿');
   assert.equal(posts,8);assert.equal(direct,8);assert(scopes.every(scope=>scope==='fixture-class'));
   // Moving focus during a retry is intentional; completion must not steal it.
   mode='hold-fail';releaseHold=null;await choose('keep-focus.txt');
   for(let i=0;i<100&&!releaseHold;i++)await new Promise(done=>setTimeout(done,50));assert.equal(typeof releaseHold,'function');
   await draft.focus();releaseHold();await retry.waitFor();await focused(draft);await retry.focus();
   mode='hold-ok';releaseHold=null;await page.keyboard.press('Enter');
   for(let i=0;i<100&&!releaseHold;i++)await new Promise(done=>setTimeout(done,50));assert.equal(typeof releaseHold,'function');
   await draft.focus();releaseHold();await page.getByRole('link',{name:'keep-focus.txt',exact:true}).waitFor();await focused(draft);
   assert.equal(await draft.inputValue(),'保留未发布的合成讨论草稿');assert.equal(posts,10);assert.equal(direct,10);assert.equal(mutations,0);assert(scopes.every(scope=>scope==='fixture-class'));
   // The existing automatic and optional image paths both actually encode
   // an inert synthetic image before transport. Match the current boolean in
   // the direct initialization and multipart body; never send a real upload.
   const pixels=await page.evaluate(async()=>{
    const canvas=document.createElement('canvas');canvas.width=8;canvas.height=8;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#244d83';ctx.fillRect(0,0,8,8);ctx.fillStyle='#e98052';ctx.fillRect(2,2,4,4);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
   });
   assert.equal(await quality.isChecked(),false);
   for(const preserve of [false,true]){
    if(preserve){await quality.focus();await page.keyboard.press('Space');assert.equal(await quality.isChecked(),true);}
    const label=preserve?'quality-preserved':'quality-default',name=label+'.avif';
    mode='hold-ok';releaseHold=null;
    await input.setInputFiles({name:label+'.png',mimeType:'image/png',buffer:Buffer.from(pixels)});
    for(let i=0;i<100&&!releaseHold;i++)await new Promise(done=>setTimeout(done,50));
    assert.equal(typeof releaseHold,'function');assert.equal(await quality.isDisabled(),true);assert.equal(await input.isDisabled(),true);
    const initialization=qualityDirect.at(-1);assert.equal(initialization.name,name);assert.equal(initialization.lossless,preserve);assert.ok(initialization.size<=1024);
    releaseHold();
    await page.locator('.discussion-image img[alt="待发布图片"]').waitFor();
    await page.locator('.discussion-image img[alt="待发布图片"]').evaluate(img=>img.decode());
    const dimensions=await page.locator('.discussion-image img[alt="待发布图片"]').evaluate(img=>[img.naturalWidth,img.naturalHeight]);assert.deepEqual(dimensions,[8,8]);
    const posted=qualityMultipart.at(-1);assert.equal(posted.name,name);assert.equal(posted.lossless,preserve);assert.equal(posted.size,initialization.size);
    await page.locator('.discussion-image').getByRole('button',{name:'移除附件：'+name,exact:true}).click();
    assert.equal(await quality.isEnabled(),true);assert.equal(await quality.isChecked(),preserve);
   }
   assert.equal(posts,12);assert.equal(direct,12);assert.equal(mutations,0);assert(scopes.every(scope=>scope==='fixture-class'));
   assert.deepEqual(qualityDirect.map(x=>x.lossless),[false,true]);assert.deepEqual(qualityMultipart.map(x=>x.lossless),[false,true]);
   assert.equal(await draft.inputValue(),'保留未发布的合成讨论草稿');
   await quality.uncheck();assert.equal(await quality.isChecked(),false);
   await page.goto(mock+'?readonly=1');
   await page.getByRole('heading',{name:/自由讨论/}).waitFor();
   assert.equal(await page.locator('.comment-compose').count(),0);
   assert.equal(await page.locator('input[type=file]').count(),0);
   assert.equal(await page.getByRole('checkbox',{name:'优先保留画质',exact:true}).count(),0);
   await context.close();
  }
  console.log('Discussion picker: count, size, native cancel, single drop, retry, abort, scoped transport, optional quality, actual image encoding and readonly composition passed.');
 }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
