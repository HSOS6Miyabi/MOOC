'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createRequire}=require('node:module');
const {pathToFileURL}=require('node:url');
const root=path.resolve(process.env.SMARTCOURSE_FIXTURE_FRONTEND||path.join(__dirname,'..'));
const fromFrontend=createRequire(path.join(root,'package.json'));
const {chromium}=fromFrontend(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const user={id:'fixture-learner',username:'local:learner',display_name:'会话验收学生',platform_role:'student'};
const profile={...user,email:'',student_no:'',department:'',phone:'',bio:'',identity_source:'local'};
const protectedPath='/?view=profile';
const loginName='fixture-learner',loginPassword='loopback-demo-password';
const nap=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const loginForm=p=>p.locator('input[name="username"]');
const profileTitle=p=>p.getByRole('heading',{name:'个人资料',exact:true});

async function main(){
 const {createServer}=await import(pathToFileURL(fromFrontend.resolve('vite')).href);
 const {default:react}=await import(pathToFileURL(fromFrontend.resolve('@vitejs/plugin-react')).href);
 const {randomUUID}=require('node:crypto');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-session-lifecycle-'));
 const sessions=new Set(),connections=new Set(),unexpected=[],failures=[];
 const log={lostEvent:null,healthyReconnect:false,sseDenied:0,loginPosts:0,logoutPosts:0,unauthorizedMeWithCookie:0,unauthorizedMeWithoutCookie:0,sso:[],events:[]};
 let ttl=60,failMe=0,active;
 const cookieName='smartcourse_session';
 const send=(res,status,body)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(body));};
 const emitEnd=(id,reason,loseEvent=false)=>{
  sessions.delete(id);
  for(const stream of connections)if(stream.id===id){
   stream.res.end(loseEvent?'':'event: session\ndata: {}\n\n');
  }
  log.events.push(reason);
 };
 function fixtures(req,res,next){
  const url=new URL(req.url,'http://127.0.0.1'),p=url.pathname.replace(/^\/api\/v1/,'');
  if(!url.pathname.startsWith('/api/v1/'))return next();
  const id=req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='))?.slice(cookieName.length+1);
  const finish=(ttlValue)=>{active=randomUUID();sessions.add(active);res.setHeader('set-cookie',cookieName+'='+active+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+ttlValue);};
  if(p==='/auth/branding')return send(res,200,{});
  if(p==='/auth/options')return send(res,200,{local:true,cas:true,ldap:false,providers:[{id:'fixture-oauth',label:'回环 SSO',protocol:'oauth2'}]});
  if(p==='/auth/local'&&req.method==='POST'){
   log.loginPosts++;
   const buf=[];req.on('data',chunk=>buf.push(chunk));
   req.on('end',()=>{
    const creds=JSON.parse(Buffer.concat(buf).toString());
    if(creds.username!==loginName||creds.password!==loginPassword)return send(res,401,{error:'Fixture login rejected'});
    finish(ttl);send(res,200,{user});
   });
   return;
  }
  if(p==='/auth/logout'&&req.method==='POST'){
   log.logoutPosts++;emitEnd(id,'explicit logout');
   res.writeHead(204,{'set-cookie':cookieName+'=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'});return res.end();
  }
  if(p==='/auth/cas'||p==='/auth/oauth2/fixture-oauth'){
   log.sso.push({path:p,target:url.searchParams.get('return_to')});
   return send(res,200,{test:'link target observed; no provider simulation'});
  }
  if(!sessions.has(id)){
   if(p==='/access-events')log.sseDenied++;
   if(p==='/me')log[id?'unauthorizedMeWithCookie':'unauthorizedMeWithoutCookie']++;
   return send(res,401,{error:'未登录'});
  }
  if(p==='/me'){
   if(failMe>0){failMe--;return send(res,503,{error:'短暂连接中断'});}
   return send(res,200,{user,mfa:null,maintenance_mode:'off'});
  }
  if(p==='/access-events'){
   res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});
   const row={id,res};connections.add(row);res.on('close',()=>connections.delete(row));
   return res.write('event: access\ndata: {"access_mode":"normal"}\n\n');
  }
  if(p==='/classes')return send(res,200,{items:[]});
  if(p==='/features')return send(res,200,{modules:[]});
  if(p==='/me/profile')return send(res,200,profile);
  if(p==='/me/email-preferences')return send(res,200,{system:{},personal:{},effective:{},smtp_enabled:false});
  if(p==='/me/local-credentials')return send(res,200,{items:[]});
  if(p==='/me/mfa')return send(res,200,{factors:[],passkey_available:false,totp_available:false,recovery_remaining:0});
  if(p==='/me/mfa/login-passkeys')return send(res,200,{keys:[],eligible:false,can_change:false});
  if(p==='/notifications')return send(res,200,{unread:0});
  unexpected.push(req.method+' '+p);return send(res,404,{error:'未找到请求'});
 }
 const vite=await createServer({configFile:false,root,cacheDir:dir,plugins:[{name:'auth-lifecycle-fixture',configureServer(server){server.middlewares.use(fixtures);}},react()],
  optimizeDeps:{entries:['index.html']},server:{host:'127.0.0.1',port:0,hmr:false}});
 let browser;
 try{
  await vite.listen();
  const origin='http://127.0.0.1:'+vite.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  async function page(ctx){
   const p=await ctx.newPage();
   await p.addInitScript(()=>{window.connectedAccessEvents=0;window.addEventListener('smartcourse-access-updated',event=>{if(event.detail?.connected)window.connectedAccessEvents++;});});
   p.on('pageerror',e=>failures.push(e.message));
   return p;
  }
  async function waitForSse(id,count){
   for(let i=0;i<60&&[...connections].filter(row=>row.id===id).length<count;i++)await nap(80);
   assert([...connections].filter(row=>row.id===id).length>=count,'live browser SSE registered');
  }
  async function anonymous(p){
   await p.getByRole('tab',{name:'本地登录',exact:true}).waitFor();assert.equal(new URL(p.url()).pathname,'/login');
   assert.equal(new URL(p.url()).search,'?view=profile');
   assert.equal(await profileTitle(p).count(),0);
  }
  async function login(p){
   await p.goto(origin+protectedPath,{waitUntil:'domcontentloaded'});
   await anonymous(p);
    const localTab=p.getByRole('tab',{name:'本地登录',exact:true});await localTab.click();assert.equal(await localTab.getAttribute('aria-selected'),'true');await loginForm(p).waitFor();
   await loginForm(p).fill(loginName);
   await p.locator('#login-password').fill(loginPassword);
   await p.getByRole('button',{name:'进入教学空间',exact:true}).click();
   await profileTitle(p).waitFor();
   assert.equal(p.url(),origin+protectedPath);
  }
  const ctx=await browser.newContext({viewport:{width:1320,height:860}});
  const a=await page(ctx);await login(a);
  const b=await page(ctx);await b.goto(origin+protectedPath,{waitUntil:'domcontentloaded'});await profileTitle(b).waitFor();
  failMe=2;
  const nav=[];
  b.on('framenavigated',frame=>{if(frame===b.mainFrame())nav.push(new URL(frame.url()).pathname);});
  await b.reload({waitUntil:'domcontentloaded'});
  await profileTitle(b).waitFor({timeout:20000});
  assert.equal(failMe,0);assert.equal(b.url(),origin+protectedPath);assert(!nav.includes('/login'));assert.equal(log.loginPosts,1);
  await waitForSse(active,2);
  await a.getByRole('button',{name:'账户菜单',exact:true}).click();
  await a.getByRole('button',{name:'退出登录',exact:true}).click();
  await a.getByRole('dialog',{name:'退出登录',exact:true}).getByRole('button',{name:'退出登录',exact:true}).click();
  await anonymous(b);await b.reload({waitUntil:'domcontentloaded'});await anonymous(b);
  assert.equal(log.loginPosts,1);assert.equal(log.logoutPosts,1);
  await ctx.close();

  const revoked=await browser.newContext(),rp=await page(revoked);await login(rp);
  for(let i=0;i<25&&![...connections].some(row=>row.id===active);i++)await nap(80);
  assert([...connections].some(row=>row.id===active),'revocation proof requires live browser SSE');
  const old=log.unauthorizedMeWithCookie;
  emitEnd(active,'fixture server revocation');
  await anonymous(rp);await rp.reload({waitUntil:'domcontentloaded'});await anonymous(rp);
  assert(log.unauthorizedMeWithCookie>old,'fixture server rejected extant browser cookie');
  assert.equal(log.loginPosts,2);await revoked.close();

  const lost=await browser.newContext(),lp=await page(lost);await login(lp);
  await waitForSse(active,1);
  // A silent transport loss is not proof of revocation. The real browser must
  // reconnect and keep the existing authenticated workspace when /me is valid.
  const prior=[...connections].find(row=>row.id===active);
  await lp.waitForFunction(()=>window.connectedAccessEvents>0);
  const snapshotCount=await lp.evaluate(()=>window.connectedAccessEvents);
  prior.res.end();
  for(let i=0;i<60&&![...connections].some(row=>row.id===active&&row!==prior);i++)await nap(80);
  assert([...connections].some(row=>row.id===active&&row!==prior),'browser reacquired the live stream');
  await lp.waitForFunction(n=>window.connectedAccessEvents>n,snapshotCount);
  assert(await profileTitle(lp).isVisible());
  log.healthyReconnect=true;
  assert.equal(log.loginPosts,3);
  const oldSse=log.sseDenied,oldUnauthorized=log.unauthorizedMeWithCookie;
  emitEnd(active,'fixture revocation plus lost SSE terminal message',true);
  for(let i=0;i<45&&log.sseDenied===oldSse&&log.unauthorizedMeWithCookie===oldUnauthorized;i++)await nap(80);
  await nap(600);
  let lostStillVisible=await profileTitle(lp).isVisible();
  if(process.env.SMARTCOURSE_PROVE_UNPATCHED_LIFECYCLE!=='1'){
   await anonymous(lp);
   lostStillVisible=await profileTitle(lp).isVisible();
   assert(!lostStillVisible);
   assert.equal(log.unauthorizedMeWithCookie-oldUnauthorized,1,'one revalidation of the interrupted stream');
  }else{
   assert(log.sseDenied>oldSse,'fixture rejected a real native browser SSE retry');
   assert.equal(log.unauthorizedMeWithCookie,oldUnauthorized,'old UI did not revalidate after terminal event was lost');
   assert(lostStillVisible,'old UI still rendered after authoritative server declined SSE');
  }
  log.lostEvent={protectedViewStillRendered:lostStillVisible,reauthorizedReadsAttempted:log.unauthorizedMeWithCookie-oldUnauthorized,sseDenied:log.sseDenied-oldSse};
  await lp.reload({waitUntil:'domcontentloaded'});await anonymous(lp);
  assert.equal(log.loginPosts,3);await lost.close();

  ttl=4;
  const expired=await browser.newContext(),ep=await page(expired);await login(ep);
  const unauth=log.unauthorizedMeWithoutCookie;
  await nap(4700); // real Chromium Max-Age; never inject, remove, reveal, or save cookie contents.
  await ep.reload({waitUntil:'domcontentloaded'});await anonymous(ep);
  assert(log.unauthorizedMeWithoutCookie>unauth,'expiry request did not carry fixture cookie');
  assert(sessions.has(active),'fixture expirations deliberately independent of DB revocation');
  assert.equal(log.loginPosts,4);await expired.close();

  const urls=await browser.newContext(),sp=await page(urls);
  const candidates=p=>p.locator('a[href^="/api/v1/auth/cas"],a[href^="/api/v1/auth/oauth2/"]');
  for(const [suffix,wanted] of [['/join/fixture-invite','/join/fixture-invite'],[protectedPath,null]]){
   await sp.goto(origin+suffix,{waitUntil:'domcontentloaded'});
   await candidates(sp).first().waitFor();
   assert.equal(await candidates(sp).count(),2);
   for(const href of await candidates(sp).evaluateAll(items=>items.map(x=>x.href))){
    const url=new URL(href);assert.equal(url.origin,origin);assert.equal(url.searchParams.get('return_to'),wanted);
    const response=await sp.request.get(href);assert.equal(response.status(),200);
   }
  }
  assert.deepEqual(unexpected,[]);assert.deepEqual(failures,[]);
  console.log(JSON.stringify({result:'pass',browser:browser.version(),scenarios:['local login then other-tab reload through two 503s','explicit logout across tabs via SSE and subsequent reload','server revocation with cookie still present','natural Chromium expiration by loopback Max-Age','silent transport reconnect preserves a valid session', 'lost terminal event triggers one authoritative recheck', 'CAS/OAuth link return on registered invite only'],...log},null,2));
  await urls.close();
 }finally{if(browser)await browser.close();for(const stream of connections)stream.res.end();await vite.close();}
}
if(require.main===module)main().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
module.exports={main};
