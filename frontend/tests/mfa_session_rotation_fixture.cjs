// Real browser ordering with isolated synthetic API; never use real accounts.
const assert=require('node:assert/strict');
const deferred=()=>{let yes;return {p:new Promise(r=>yes=r),yes};};
async function within(promise,label){
 let timer;
 try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Missing '+label)),12000);})]);}
 finally{clearTimeout(timer);}
}
const fresh=(value)=>({required:true,verified:true,fresh:value,primary_recent:true,passkey_available:false,totp_available:true,
 recovery_remaining:0,administrator:true,factors:[{id:'fixture',kind:'totp',name:'synthetic'}]});
const owner={id:'00000000-0000-4000-8000-000000000701',username:'fixture-teacher',display_name:'Fixture',platform_role:'admin'};
const title='合成课程 会话轮换验证';
const created={id:'00000000-0000-4000-8000-000000000702',name:title,description:'',my_role:'admin',archived:false};
async function scenario(browser,base,order){
 const ctx=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',serviceWorkers:'block'});
 const stream=deferred(),cookie=deferred(),started=deferred(),streamLoaded=deferred(),renewed=deferred(),close=deferred();
 let phase='old',sse=0,post=0,writes=0,old401=0,external=0,finishCalls=0;
 const trace=[];
 await ctx.addCookies([{name:'smartcourse_session',value:'fixture-old',url:base}]);
 await ctx.addInitScript(()=>{
  const add=EventSource.prototype.addEventListener;
  EventSource.prototype.addEventListener=function(kind,handler,...opts){
   if(kind==='session')return add.call(this,kind,event=>{window.__fixtureEnded=true;return handler(event);},...opts);
   return add.call(this,kind,handler,...opts);
  };
 });
 await ctx.route('**/*',async r=>{
  const u=new URL(r.request().url());
  if(u.origin!==base){external++;return r.abort();}
  if(!u.pathname.startsWith('/api/v1/'))return r.continue();
  const send=(status,json)=>r.fulfill({status,json});
  const method=r.request().method();
  const cookieHeader=(await r.request().allHeaders()).cookie||'';
  const withNew=cookieHeader.includes('smartcourse_session=fixture-new');
  const auth=phase==='old'||withNew;
  switch(u.pathname){
   case '/api/v1/auth/branding':return send(200,{});
   case '/api/v1/auth/options':return send(200,{local:true,cas:false,ldap:false,passkey_login:false});
   case '/api/v1/me':
    if(!auth){old401++;trace.push('old me 401');return send(401,{error:'synthetic old session revoked'});}
    trace.push(withNew?'new me 200':'old me 200');
    return send(200,{user:owner,mfa:fresh(withNew)});
   case '/api/v1/classes':
    if(method==='GET')return auth?send(200,{items:writes?[created]:[]}):send(401,{error:'old session'});
    post++;trace.push('create '+(withNew?'new':'old'));
    assert.deepEqual(r.request().postDataJSON(),{name:title,description:''});
    if(!auth)return send(401,{error:'old session'});
    if(!withNew)return send(428,{error:'step-up required'});
    writes++;return send(201,created);
   case '/api/v1/me/mfa':return auth?send(200,fresh(withNew)):send(401,{error:'old session'});
   case '/api/v1/access-events':
    if(++sse===1){
     streamLoaded.yes();
     await stream.p;
     trace.push('old stream session event');
     try {return await r.fulfill({status:200,contentType:'text/event-stream',body:'event: session\ndata: {}\n\n'});}
     catch(e){if(!e.message.includes('Target closed'))throw e;}
     return;
    }
    renewed.yes();await close.p;
    try{await r.abort();}catch{}
    return;
   case '/api/v1/me/mfa/verify/totp':
    finishCalls++;
    assert.equal(r.request().postDataJSON().code,'000000');
    phase='rotating';trace.push('server rotates');started.yes();
    if(order!=='late')stream.yes();
    await cookie.p;
    if(order==='rejected'||order==='cancelled'){
     trace.push('verification rejected');try{return await send(403,{error:'synthetic true revocation'});}catch{return;}
    }
    phase='new';trace.push('response sets new cookie');
    try{return await r.fulfill({status:200,headers:{'Set-Cookie':'smartcourse_session=fixture-new; Path=/; HttpOnly; SameSite=Lax'},json:{}});}
    catch(e){throw e;}
   case '/api/v1/features':return send(200,{});
   case '/api/v1/notifications':
   case '/api/v1/admin/security/records/alerts':return send(200,{unread:0});
   default:return send(404,{error:'fixture only'});
  }
 });
 const p=await ctx.newPage();p.setDefaultTimeout(12000);
 try{
  await p.goto(base+'/');
  const button=p.getByRole('button',{name:'创建教学班',exact:true});
  await p.locator('.shell').waitFor();await within(streamLoaded.p,'initial event stream');
  if(order==='unrelated-revocation'){
   phase='revoked';stream.yes();await p.locator('.shell').waitFor({state:'hidden'});
   assert.deepEqual([old401,finishCalls,post,writes,sse,external],[1,0,0,0,1,0]);return;
  }
  await button.click();
  const create=p.getByRole('dialog',{name:'创建教学班',exact:true});
  await create.getByLabel('教学班名称').fill(title);
  await create.getByRole('button',{name:'创建教学班',exact:true}).click();
  const verify=p.getByRole('dialog',{name:'确认身份',exact:true});
  await verify.getByRole('button',{name:'确认验证',exact:true}).waitFor();
  await verify.getByRole('button',{name:'取消操作',exact:true}).click();
  await verify.waitFor({state:'hidden'});
  assert.equal(writes,0,'cancelled write is never applied');
  await create.getByRole('button',{name:'创建教学班',exact:true}).click();
  await verify.getByLabel('6 位动态验证码').fill('000000');
  await verify.getByRole('button',{name:'确认验证',exact:true}).click();
  await within(started.p,'server verification request');
  if(order!=='late'){
   await p.waitForFunction(()=>window.__fixtureEnded===true);
   assert.equal(old401,0,'refresh must wait for the bounded local MFA reply');
   assert(await p.locator('.shell').isVisible());
  }
  if(order==='cancelled'){
   await verify.getByRole('button',{name:'取消操作',exact:true}).click();
   await verify.waitFor({state:'hidden'});
  }
  cookie.yes();
  if(order==='rejected'||order==='cancelled'){
   await p.locator('.shell').waitFor({state:'hidden'});
   assert.deepEqual([old401,post,writes,sse],[1,2,0,1],trace.join('; '));
  }else{
   await p.getByRole('heading',{name:title,exact:true}).waitFor();
   if(order==='late')stream.yes();
   await within(renewed.p,'fresh event stream');
   assert.deepEqual([old401,post,writes,sse],[0,3,1,2],trace.join('; '));
  }
  assert.equal(finishCalls,1);assert.equal(external,0);
 }finally{
  stream.yes();cookie.yes();close.yes();await ctx.close();
 }
}

module.exports=async function verifyMfaSessionRotation(browser,input,check){
 const url=new URL(input);
 assert.equal(url.origin,input);
 assert.equal(url.protocol,'http:');
 assert(['localhost','127.0.0.1','[::1]'].includes(url.hostname)&&Number(url.port)>=1024,'local test origin required');
 for(const order of ['early','late','rejected','cancelled','unrelated-revocation']){
  await scenario(browser,input,order);
  check('synthetic access stream and MFA response ordering: '+order,true);
 }
};
