'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5174';
const out=process.env.SMARTCOURSE_VISUAL_DIR||path.resolve(__dirname,'../../.local/avatar-policy');
const asset='aabbccdd-1111-4222-8333-0123456789ab';
const uid='aabbccdd-1111-4222-8333-0123456789ac';
const json=(route,status,value)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(value)});
async function scenario(browser,width,theme,policy,existing,ssocallback=false){
 const context=await browser.newContext({viewport:{width,height:width===320?740:900},colorScheme:theme});
 await context.addInitScript(mode=>localStorage.setItem('smartcourse.theme.mode',mode),theme);
 const page=await context.newPage();page.setDefaultTimeout(20000);
 let signed=false,saved=existing?asset:null,posts=0,reads=0,localLogins=0,ssoReturns=0,uploadStatus='error';
 const profile=()=>({id:uid,username:'synthetic-user',display_name:'合成头像验收',avatar_asset_id:saved,email:'',student_no:'',department:'',phone:'',bio:'',platform_role:'student',identity_source:ssocallback?'cas':'local'});
 try{
 await context.route('**/*',async route=>{
  const u=new URL(route.request().url()),p=u.pathname,method=route.request().method();
  if(u.origin!==new URL(origin).origin)return route.abort();
  if(!p.startsWith('/api/v1/'))return route.continue();
  if(p==='/api/v1/auth/branding')return json(route,200,{avatar_policy:policy});
  if(p==='/api/v1/auth/options')return json(route,200,{cas:ssocallback,ldap:false,local:true,providers:[]});
  if(p==='/api/v1/auth/local'&&method==='POST'){localLogins++;signed=true;return json(route,200,{})}
  if(p==='/api/v1/auth/cas'){ssoReturns++;signed=true;return route.fulfill({status:302,headers:{location:'/'}});}
  if(p==='/api/v1/me')return signed?json(route,200,{user:profile(),maintenance_mode:'off'}):json(route,401,{message:'not logged in'});
  if(p==='/api/v1/classes')return json(route,200,{items:[]});
  if(p==='/api/v1/features')return json(route,200,{modules:[]});
  if(p==='/api/v1/me/profile'){reads++;return json(route,200,profile());}
  if(p==='/api/v1/me/profile/avatar'&&method==='POST'){
   posts++;if(uploadStatus==='error')return json(route,503,{error:'合成上传失败'});
   if(uploadStatus==='saved')saved=asset;
   return json(route,200,profile());
  }
  if(method!=='GET')throw Error('unexpected synthetic mutation');
  return json(route,200,{});
 });
 await page.goto(origin+'/login',{waitUntil:'domcontentloaded'});
 if(ssocallback){
  await page.getByRole('link',{name:'统一身份认证登录'}).click();
 }else{
  await page.locator('input[name=username]').fill('synthetic-user');
  await page.locator('input[type=password]').fill('synthetic-fixture-password');
  await page.locator('form button[type=submit]').click();
 }
 await page.locator('.shell').waitFor();
 assert.equal(localLogins,ssocallback?0:1);assert.equal(ssoReturns,ssocallback?1:0);
 const dialog=page.getByRole('dialog',{name:'裁剪头像',exact:true});
 if(policy==='off'||existing){
  await page.waitForTimeout(250);assert.equal(await dialog.count(),0);assert.equal(posts,0);return;
 }
 await dialog.waitFor();
 const picker=dialog.locator('.upload-picker-button');await picker.waitFor();
 const rect=await dialog.boundingBox();assert(rect&&rect.x>=0&&rect.x+rect.width<=width+1);
 const pickbox=await picker.boundingBox();assert(pickbox&&pickbox.height>=43.5);
 assert(await dialog.getByRole('note').isVisible());assert(await dialog.getByRole('button',{name:'保存头像'}).isDisabled());
 const contrast=await dialog.evaluate(el=>{
  const rgb=v=>v.match(/[\d.]+/g).slice(0,3).map(Number);
  const luminance=v=>rgb(v).map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((a,x,i)=>a+x*[.2126,.7152,.0722][i],0);
  const bg=luminance(getComputedStyle(el).backgroundColor);
  return [...el.querySelectorAll('.avatar-editor>p')].map(p=>{const fg=luminance(getComputedStyle(p).color);return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);});
 });
 assert(contrast.length===2&&contrast.every(r=>r>=4.5),'avatar policy explanation and crop help contrast '+contrast.join(','));
 await page.screenshot({path:path.join(out,'avatar-'+policy+'-'+theme+'-'+width+'.png')});
 if(policy==='recommend'){
  await dialog.getByRole('button',{name:'稍后设置'}).click();await dialog.waitFor({state:'detached'});
  await page.waitForTimeout(250);assert.equal(await dialog.count(),0);assert.equal(posts,0);return;
 }
 assert.equal(await dialog.getByRole('button',{name:/稍后设置|取消/}).count(),0);
 await page.keyboard.press('Escape');assert(await dialog.isVisible());
 const pickerBox=await picker.boundingBox();
 await page.mouse.click(Math.max(0,rect.x-4),Math.max(0,rect.y-4));assert(await dialog.isVisible());
 assert(pickerBox);
 await picker.focus();await page.waitForFunction(()=>document.hasFocus()&&document.activeElement?.matches('.upload-picker-button'));
 const chooserPromise=page.waitForEvent('filechooser');await picker.press('Enter');const chooser=await chooserPromise;
 assert(await chooser.element().evaluate(el=>el.getAttribute('aria-label')==='选择头像图片'));
 await chooser.setFiles([]);assert(await dialog.isVisible());assert.equal(posts,0);
 const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=c.height=100;const g=c.getContext('2d');g.fillStyle='#197564';g.fillRect(0,0,100,100);return c.toDataURL('image/png').split(',')[1];});
 await dialog.getByLabel('选择头像图片').setInputFiles({name:'synthetic.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
 await dialog.locator('canvas').waitFor();const save=dialog.getByRole('button',{name:'保存头像'});await save.click();
 await dialog.getByText('合成上传失败').waitFor();assert(await dialog.isVisible());assert.equal(posts,1);
 uploadStatus='unconfirmed';await save.click();await dialog.getByText('尚未确认头像已保存，请重试。').waitFor();
 assert(await dialog.isVisible());assert.equal(posts,2);assert.equal(reads,1);
 uploadStatus='saved';await save.click();await dialog.waitFor({state:'detached'});
 assert.equal(posts,3);assert.equal(reads,2);assert.equal(saved,asset);
 await page.waitForTimeout(250);assert.equal(await dialog.count(),0);
 }finally{await context.close();}
}

async function accountSwitchScenario(browser,phase){
 const context=await browser.newContext({viewport:{width:390,height:844}});
 const page=await context.newPage();page.setDefaultTimeout(20000);
 const other='aabbccdd-1111-4222-8333-0123456789ad',otherAsset='aabbccdd-1111-4222-8333-0123456789ae';
 let active=uid,postCount=0,profileReads=0,meReads=0,classReads=0,otherSaved=false,releaseOld,observeOld;
 const released=new Promise(resolve=>{releaseOld=resolve;});
 const oldObserved=new Promise(resolve=>{observeOld=resolve;});
 const user=(id=active)=>({id,username:id===uid?'old-fixture':'new-fixture',display_name:id===uid?'旧合成账号':'新合成账号',avatar_asset_id:id===other&&otherSaved?otherAsset:null,email:'',student_no:'',department:'',phone:'',bio:'',platform_role:'student',identity_source:'local'});
 const oldResult={...user(uid),display_name:'陈旧合成负责人',avatar_asset_id:asset};
 const classItem={id:'aabbccdd-1111-4222-8333-0123456789af',name:'正常合成教学班',description:'合成教学班',owner_id:uid,owner_name:'权威合成负责人',owner_username:'old-fixture',owner_avatar_asset_id:null,my_role:'student',permissions:[],archived:false};
 async function upload(dialog){
  const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=c.height=100;const g=c.getContext('2d');g.fillStyle='#197564';g.fillRect(0,0,100,100);return c.toDataURL('image/png').split(',')[1];});
  await dialog.getByLabel('选择头像图片').setInputFiles({name:'synthetic-switch.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
  await dialog.locator('canvas').waitFor();await dialog.getByRole('button',{name:'保存头像'}).click();
 }
 try{
 await context.route('**/*',async route=>{
  const u=new URL(route.request().url()),p=u.pathname,method=route.request().method();
  if(u.origin!==new URL(origin).origin)return route.abort();
  if(!p.startsWith('/api/v1/'))return route.continue();
  if(p==='/api/v1/auth/branding')return json(route,200,{avatar_policy:'required'});
  if(p==='/api/v1/auth/options')return json(route,200,{cas:false,ldap:false,local:true,providers:[]});
  if(p==='/api/v1/me'){meReads++;return json(route,200,{user:user(),maintenance_mode:'off'});}
  if(p==='/api/v1/classes'){classReads++;return json(route,200,{items:[classItem]});}
  if(p==='/api/v1/features')return json(route,200,{modules:[]});
  if(p==='/api/v1/me/profile/avatar'&&method==='POST'){
   postCount++;
   if(active===uid){
    if(phase==='post'){observeOld();await released;}
    return json(route,200,oldResult);
   }
   otherSaved=true;return json(route,200,user());
  }
  if(p==='/api/v1/me/profile'){
   profileReads++;
   if(active===uid&&phase==='get'){observeOld();await released;return json(route,200,oldResult);}
   return json(route,200,user());
  }
  if(method!=='GET')throw Error('unexpected synthetic mutation');
  return json(route,200,{});
 });
 await page.goto(origin+'/',{waitUntil:'domcontentloaded'});
 const dialog=page.getByRole('dialog',{name:'裁剪头像',exact:true});await dialog.waitFor();
 await upload(dialog);
 let oldTimer;
 await Promise.race([oldObserved,new Promise((_,reject)=>{oldTimer=setTimeout(()=>reject(Error('old request not observed: '+phase)),20000);})]).finally(()=>clearTimeout(oldTimer));
 // Existing UI refresh notification models a normal session change in another tab.
 active=other;
 await page.evaluate(()=>window.dispatchEvent(new Event('access-mode-changed')));
 await page.locator('.profile-shortcut:visible .identity-name').filter({hasText:'新合成账号'}).waitFor();
 await dialog.getByRole('button',{name:'保存头像'}).waitFor({state:'visible'});
 assert(await dialog.getByRole('button',{name:'保存头像'}).isDisabled(),'new account must start with a fresh avatar prompt');
 await page.getByText('负责人 · 权威合成负责人',{exact:true}).first().waitFor({state:'visible'});
 const before={meReads,classReads,profileReads};
 const oldResponse=page.waitForResponse(response=>new URL(response.url()).pathname===('/api/v1/me/profile'+(phase==='post'?'/avatar':'')));
 releaseOld();await (await oldResponse).finished();await page.waitForTimeout(400);
 assert.deepEqual({meReads,classReads,profileReads},before,'released old '+phase+' must not trigger another profile read or workspace refresh');
 assert.equal(await page.getByText('负责人 · 陈旧合成负责人',{exact:true}).count(),0,'old profile result must not replace current class owner');
 assert(await dialog.isVisible()&&await dialog.getByRole('button',{name:'保存头像'}).isDisabled(),'old result must not close new account required prompt');
 await upload(dialog);await dialog.waitFor({state:'detached'});
 assert.equal(postCount,2);assert.equal(profileReads,before.profileReads+1);assert(otherSaved);
 await page.getByText('负责人 · 权威合成负责人',{exact:true}).first().waitFor({state:'visible'});
 assert.equal(await page.getByText('负责人 · 陈旧合成负责人',{exact:true}).count(),0);
 console.log('[avatar account switch]',phase,'PASS');
 }finally{releaseOld();await context.close();}
}

async function main(){
 fs.mkdirSync(out,{recursive:true});
 const browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
 try{
 for(const phase of ['post','get'])await accountSwitchScenario(browser,phase);
 for(const width of [320,390,1440])for(const theme of ['light','dark']){
  for(const policy of ['off','recommend','required'])for(const existing of [true,false]){
   await scenario(browser,width,theme,policy,existing,theme==='dark');
   console.log('[avatar policy]',width,theme,policy,existing?'existing':'missing','PASS');
  }
 }
 }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
