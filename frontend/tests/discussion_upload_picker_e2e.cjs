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
   const scopes=[];
   await page.route('**/api/v1/**',async route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname;
    if(p==='/api/v1/classes/fixture-class/comments'){if(req.method()!=='GET')mutations++;return json(route,200,{items:[],attachment_max_bytes:1024,more:false,next_before:null});}
    if(p==='/api/v1/me')return json(route,200,{upload_max_mib:1});
    if(p==='/api/v1/storage/uploads'&&req.method()==='POST'){
     direct++;
     assert.equal(req.postDataJSON().discussion_class_id,'fixture-class');
     return json(route,200,{mode:'proxy'});
    }
    if(p==='/api/v1/assets'&&req.method()==='POST'){
     posts++;scopes.push(url.searchParams.get('discussion_class_id'));
     const name=/filename="([^"]+)"/.exec(req.postDataBuffer()?.toString('utf8')||'')?.[1]||'fixture.txt';
     if(mode==='hold'){await new Promise(done=>{releaseHold=done});try{await route.abort();}catch{}return;}
     if(mode==='hold-ok')await new Promise(done=>{releaseHold=done});
     if(mode==='fail'){mode='ok';return json(route,503,{error:{message:'合成上传失败'}});}
     const id='00000000-0000-4000-8000-'+String(posts).padStart(12,'0');
     return json(route,200,{id,url:'/api/v1/assets/'+id,name,media_type:'text/plain',state:'ready',size:5,metadata:{}});
    }
    return json(route,200,{});
   });
   await page.goto(mock,{waitUntil:'domcontentloaded'});
   const input=page.getByLabel('选择或拖入附件'), picker=page.locator('.comment-compose .upload-picker');
   await page.waitForFunction(()=>!document.querySelector('.comment-compose input[type=file]')?.disabled);
   await picker.scrollIntoViewIfNeeded();
   const pickButton=picker.locator('.upload-picker-button'),pickBounds=await pickButton.boundingBox();assert.ok(pickBounds&&pickBounds.height>=44);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
   for(const theme of ['light','dark']){
    await page.evaluate(theme=>{document.documentElement.dataset.themeSurface='workspace';document.documentElement.dataset.theme=theme;},theme);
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
   await page.getByRole('button',{name:'移除附件'}).click();
   mode='fail';
   await input.setInputFiles(fixture('retry.txt'));
   await page.getByRole('button',{name:'重试',exact:true}).waitFor();
   await page.getByRole('button',{name:'重试',exact:true}).click();
   await page.getByRole('link',{name:'retry.txt'}).waitFor();
   assert.equal(posts,3);assert.equal(direct,3);
   await page.getByRole('button',{name:'移除附件'}).click();
   mode='hold';
   await input.setInputFiles(fixture('cancel.txt'));
   await page.waitForFunction(()=>document.querySelector('.comment-compose input[type=file]')?.disabled);
   await page.waitForFunction(()=>!!document.querySelector('.pending-image progress[aria-label="附件上传"]'));
   for(let i=0;i<100&&!releaseHold;i++)await new Promise(done=>setTimeout(done,50));
   assert.equal(typeof releaseHold,'function');
   await page.locator('.pending-image').scrollIntoViewIfNeeded();
   await page.screenshot({path:path.join(output,'discussion-pending-'+width+'.png'),fullPage:true,animations:'disabled'});
   await page.getByRole('button',{name:'移除cancel.txt'}).click();
   releaseHold();
   await page.waitForFunction(()=>!document.querySelector('.pending-image'));
   assert.equal(await page.getByRole('link',{name:'cancel.txt'}).count(),0);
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
   mode='fail';await choose('retry-keyboard.txt');
   const retry=page.getByRole('button',{name:'重试',exact:true});await retry.waitFor();await retry.focus();await touch(retry);
   // A second failed retry restores its own retry control rather than losing focus.
   mode='fail';await page.keyboard.press('Enter');await retry.waitFor();await focused(retry);
   mode='ok';await page.keyboard.press('Enter');
   const attached=page.getByRole('link',{name:'retry-keyboard.txt',exact:true});await attached.waitFor();await focused(attached);
   await page.screenshot({path:path.join(output,'discussion-retry-focus-'+width+'.png'),animations:'disabled'});
   assert.equal(await draft.inputValue(),'保留未发布的合成讨论草稿');
   assert.equal(posts,8);assert.equal(direct,8);assert(scopes.every(scope=>scope==='fixture-class'));
   // Moving focus during a retry is intentional; completion must not steal it.
   mode='fail';await choose('keep-focus.txt');await retry.waitFor();await retry.focus();
   mode='hold-ok';releaseHold=null;await page.keyboard.press('Enter');
   for(let i=0;i<100&&!releaseHold;i++)await new Promise(done=>setTimeout(done,50));assert.equal(typeof releaseHold,'function');
   await draft.focus();releaseHold();await page.getByRole('link',{name:'keep-focus.txt',exact:true}).waitFor();await focused(draft);
   assert.equal(await draft.inputValue(),'保留未发布的合成讨论草稿');assert.equal(posts,10);assert.equal(direct,10);assert.equal(mutations,0);assert(scopes.every(scope=>scope==='fixture-class'));
   await page.goto(mock+'?readonly=1');
   await page.getByRole('heading',{name:/自由讨论/}).waitFor();
   assert.equal(await page.locator('.comment-compose').count(),0);
   assert.equal(await page.locator('input[type=file]').count(),0);
   await context.close();
  }
  console.log('Discussion picker: count, size, native cancel, single drop, retry, abort, scoped transport and readonly composition passed.');
 }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
