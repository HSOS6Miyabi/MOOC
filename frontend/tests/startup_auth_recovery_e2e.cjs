'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const user={id:'user-1',username:'local:student.account',display_name:'测试学生',platform_role:'student'};
const profile={...user,email:'',student_no:'',department:'',phone:'',bio:'',identity_source:'local'};
const protectedPath='/?view=profile';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function runCase(browser,origin,first){
 const context=await browser.newContext(),page=await context.newPage();
 const navigations=[],errors=[];
 let meCalls=0,postCalls=0,release,retryArrived;
 const gate=new Promise(resolve=>{release=resolve;});
 const retry=new Promise(resolve=>{retryArrived=resolve;});
 page.on('framenavigated',frame=>{if(frame===page.mainFrame())navigations.push(frame.url());});
 page.on('pageerror',error=>errors.push(error.message));
 if(first==='body')await page.addInitScript(()=>{
  const fetchOriginal=window.fetch.bind(window);let failures=0;
  window.fetch=(input,init)=>{
   if(input==='/api/v1/me'&&failures++<2){
    const body=new ReadableStream({start(controller){controller.error(new TypeError('Connection interrupted'));}});
    return Promise.resolve(new Response(body,{status:200,headers:{'Content-Type':'application/json'}}));
   }
   return fetchOriginal(input,init);
  };
 });
 await page.route('**/api/v1/**',async route=>{
  const req=route.request(),p=new URL(req.url()).pathname,method=req.method();
  const json=(status,value)=>route.fulfill({status,json:value});
  if(p==='/api/v1/me'&&method==='GET'){
   meCalls++;
   if(first==='unauthorized')return json(401,{error:'未登录'});
   if(first!=='body'&&meCalls<=2){
    if(first==='network')return route.abort('failed');
    return json(503,{error:'服务暂时不可用'});
   }
   retryArrived();await gate;return json(200,{user,mfa:null,maintenance_mode:'off'});
  }
  if(p==='/api/v1/auth/local'&&method==='POST'){
   postCalls++;return json(503,{error:'登录服务暂时不可用'});
  }
  if(p==='/api/v1/auth/branding')return json(200,{});
  if(p==='/api/v1/auth/options')return json(200,{cas:false,ldap:false,local:true,providers:[]});
  if(p==='/api/v1/classes')return json(200,{items:[]});
  if(p==='/api/v1/features')return json(200,{modules:[]});
  if(p==='/api/v1/me/profile')return json(200,profile);
  if(p==='/api/v1/me/email-preferences')return json(200,{system:{},personal:{},effective:{},smtp_enabled:false});
  if(p==='/api/v1/me/local-credentials')return json(200,{items:[]});
  if(p==='/api/v1/me/mfa')return json(200,{factors:[],passkey_available:false,totp_available:false,recovery_remaining:0});
   if(p==='/api/v1/me/mfa/login-passkeys'&&method==='GET')return json(200,{keys:[],eligible:false,can_change:false});
  if(p==='/api/v1/access-events')return route.fulfill({status:204});
  errors.push('Unexpected API '+method+' '+p);return json(404,{error:'未找到请求'});
 });
 try{
  await page.goto(origin+protectedPath,{waitUntil:'domcontentloaded'});
  if(first==='unauthorized'){
   await page.locator('input[name="username"]').waitFor();
   assert.equal(new URL(page.url()).pathname,'/login');
   const initialMeCalls=meCalls;
   await page.locator('input[name="username"]').fill('student.account');
   await page.locator('#login-password').fill('test-password');
   await page.getByRole('button',{name:'进入教学空间',exact:true}).click();
   await page.getByText('登录服务暂时不可用',{exact:true}).waitFor();
   await delay(4000);
   assert.equal(meCalls,initialMeCalls,'401 does not retry the session check');
   assert.equal(postCalls,1,'A failed login POST is not retried');
  }else{
   let timeout;
   try{
    await Promise.race([retry,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(new Error('Session check did not retry')),20000);})]);
   }finally{clearTimeout(timeout);}
   assert.equal(page.url(),origin+protectedPath,'Protected URL remains during retry');
   assert.equal(await page.locator('input[name="username"]').count(),0,'No login form during retry');
   release();
   await page.getByRole('heading',{name:'个人资料',exact:true}).waitFor({timeout:20000});
   assert.equal(page.url(),origin+protectedPath,'Protected workspace opens after recovery');
   assert(!navigations.some(url=>new URL(url).pathname==='/login'),'No redirect to login');
   assert(meCalls>=(first==='body'?1:3),'Session check reaches the server after earlier failures');
  }
  assert.deepEqual(errors,[]);
 }finally{release();await context.close();}
}

async function main(){
 const {createServer}=await import('vite');
 const {default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-auth-recovery-'));
 const vite=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,
  plugins:[react()],optimizeDeps:{entries:['index.html']},server:{host:'127.0.0.1',port:5200,strictPort:true,hmr:false}});
 let browser;
 try{
  await vite.listen();browser=await chromium.launch({headless:true});
  const origin='http://127.0.0.1:5200';
  await runCase(browser,origin,'network');
  await runCase(browser,origin,'unavailable');
  await runCase(browser,origin,'body');
  await runCase(browser,origin,'unauthorized');
  console.log('PASS startup session recovery, protected URL, unauthorized login and no POST retry');
 }finally{if(browser)await browser.close();await vite.close();}
}
main().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
