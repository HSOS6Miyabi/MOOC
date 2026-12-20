const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {randomUUID,randomBytes,pbkdf2Sync}=require('node:crypto');
const path=require('node:path');
const fs=require('node:fs');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=new URL(process.env.PUBLIC_URL);
const database=new URL(process.env.DATABASE_URL);
const expectedDir=process.env.SC_PASSKEY_TEST_DB_DIR;
const loopback=name=>['localhost','127.0.0.1','[::1]'].includes(name);
assert.equal(origin.origin,process.env.PUBLIC_URL);
assert.equal(origin.protocol,'http:');
assert(loopback(origin.hostname)&&Number(origin.port)>=1024,'disposable browser origin required');
assert(database.protocol==='postgres:'&&loopback(database.hostname)&&Number(database.port)>=1024&&database.pathname==='/sc_web_auth_fixture','disposable database required');
assert(expectedDir&&path.basename(expectedDir)==='db'&&path.basename(path.dirname(expectedDir)).startsWith('SmartCourse-passkey-local-auth-'),'missing disposable cluster pin');
const dbpass=decodeURIComponent(database.password);database.password='';
function sql(statement){
 const result=spawnSync('psql',[database.toString(),'-v','ON_ERROR_STOP=1','-Atq','-f','-'],{encoding:'utf8',input:Buffer.from(statement+';\n','utf8'),env:{...process.env,PGCLIENTENCODING:'UTF8',PGPASSWORD:dbpass}});
 assert.equal(result.status,0,'disposable PostgreSQL statement failed');
 return result.stdout.trim();
}
assert.equal(fs.realpathSync(sql("SELECT current_setting('data_directory')")),fs.realpathSync(expectedDir));
const root=origin.origin,apiRoot=root+'/api/v1',checks=[];
const stamp=randomUUID().slice(0,8),loginName='passkey-student-'+stamp,user=randomUUID(),pass=randomBytes(24).toString('base64url'),salt=randomBytes(16);
const digest=salt.toString('base64url')+'.'+pbkdf2Sync(pass,salt,600000,32,'sha256').toString('base64url');
const quote=value=>"'"+String(value).replaceAll("'","''")+"'";
sql("INSERT INTO users(id,username,display_name,platform_role,email) VALUES ("+[user,loginName,'Synthetic passkey tester','student',loginName+'@example.invalid'].map(quote).join(',')+"); INSERT INTO local_credentials(login_name,user_id,password_hash) VALUES ("+[loginName,user,digest].map(quote).join(',')+")");
function check(label,value){assert.ok(value,label);checks.push(label);console.log('PASS',label);}
async function request(context,p,method='GET',data,extra={}){
 return context.request.fetch(apiRoot+p,{method,data,headers:{Origin:root,...extra},failOnStatusCode:false});
}
function response(page,route){
 return page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1'+route&&r.request().method()==='POST');
}

const names={
 passkey:'\u901a\u884c\u5bc6\u94a5',
 profile:'\u4e2a\u4eba\u8d44\u6599',
 newKey:'\u6dfb\u52a0\u767b\u5f55\u901a\u884c\u5bc6\u94a5',
 label:'\u767b\u5f55\u901a\u884c\u5bc6\u94a5\u540d\u79f0',
 register:'\u7ed1\u5b9a\u901a\u884c\u5bc6\u94a5',
 pending:'\u9a8c\u8bc1\u8eab\u4efd',
 fallback:'\u672a\u5b8c\u6210\u901a\u884c\u5bc6\u94a5\u767b\u5f55',
 device:'QA native login key',
 activate:'\u9a8c\u8bc1\u5e76\u542f\u7528\u901a\u884c\u5bc6\u94a5\uff1aQA native login key',
};
const chromiumExe='C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const passButton=p=>p.getByRole('group',{name:'登录方式',exact:true}).getByRole('button',{name:names.passkey,exact:true});
const currentPassword=p=>p.locator('input[autocomplete=current-password]');
const username=p=>p.getByPlaceholder('\u8bf7\u8f93\u5165\u7528\u6237\u540d');
const pwSubmit=p=>p.locator('form button[type=submit]');
const pauseAtMfa=p=>p.getByRole('heading',{name:names.pending,exact:true});
async function local(c){return request(c,'/auth/local','POST',{username:loginName,password:pass});}
async function logOut(c){await request(c,'/auth/logout','POST',{});assert.equal((await request(c,'/me')).status(),401);}
async function passAction(p){
 const done=response(p,'/auth/passkey/finish');
 await passButton(p).click();
 return done;
}
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:chromiumExe,args:['--disable-background-networking','--disable-sync','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1']});
 let external=0;
 const restrict=ctx=>ctx.route('**/*',route=> {
    if(new URL(route.request().url()).origin!==root){external++;return route.abort();}
    return route.continue();
 });
 try{
  const ctx=await browser.newContext({viewport:{width:390,height:820},locale:'zh-CN'});await restrict(ctx);
  await ctx.addInitScript(()=>{
   const native=CredentialsContainer.prototype.get;
   window.__qaOwnNativeAbort=null;
   window.__qaCancelMode=false;
   CredentialsContainer.prototype.get=function(opts){
      if(!window.__qaCancelMode)return native.call(this,opts);
      const own=new AbortController(); window.__qaOwnNativeAbort=()=>own.abort();
      window.__qaRealNativeWait=true;
      const signals=opts.signal?[opts.signal,own.signal]:[own.signal];
      const result=native.call(this,{...opts,signal:AbortSignal.any(signals)});
      if(window.__qaDeclineMode==='decline')return result.catch(err=>{
         if(own.signal.aborted)throw new DOMException('QA controlled native picker decline','NotAllowedError');
         throw err;
      });
      return result;
   };
  });
  const p=await ctx.newPage();p.setDefaultTimeout(20000);
  const cdp=await ctx.newCDPSession(p);
  await cdp.send('WebAuthn.enable',{enableUI:false});
  const {authenticatorId}=await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:false}});

  const button=passButton(p), fallbackControl=p.locator('.login-back');
  let finished=0;
  p.on('request',r=>{if(new URL(r.url()).pathname==='/api/v1/auth/passkey/finish')finished++;});
  async function pendingCancel(width,mode,keyboard){
    await p.goto(root+'/login');
    await p.setViewportSize({width,height:820});
    await button.waitFor();
    assert.equal(await username(p).inputValue(),'');
    await p.evaluate(mode=>{window.__qaCancelMode=true;window.__qaDeclineMode=mode;window.__qaRealNativeWait=false;},mode);
    const sent=response(p,'/auth/passkey/start');
    if(keyboard){await button.focus();await p.keyboard.press('Enter');}
    else await button.click();
    const start=await sent;
    assert.equal(start.status(),200);assert.deepEqual(start.request().postDataJSON(),{});
    await p.waitForFunction(()=>window.__qaRealNativeWait===true);
  }
  async function cancelHere(){
    await p.evaluate(()=>window.__qaOwnNativeAbort());
    await p.getByText(new RegExp(names.fallback)).waitFor();
    assert.equal(finished,0);
    assert.equal((await request(ctx,'/me')).status(),401);
    assert.equal(await currentPassword(p).isEnabled(),true);
  }
  await pendingCancel(320,'abort',true);
  await cancelHere();
  check('320 keyboard cancellation restores the original trigger',await button.evaluate(el=>document.activeElement===el));
  await pendingCancel(390,'decline',false);
  await cancelHere();
  check('390 pointer decline restores the original trigger',await button.evaluate(el=>document.activeElement===el));
  await pendingCancel(320,'abort',true);
  await fallbackControl.focus();
  await cancelHere();
  check('a focused password-page navigation control is not overridden',await fallbackControl.evaluate(el=>document.activeElement===el));
  await pendingCancel(390,'abort',false);
  await fallbackControl.focus();
  await fallbackControl.blur();
  await cancelHere();
  check('earlier deliberate focus movement still suppresses restoring focus',await button.evaluate(el=>document.activeElement!==el));
  await pendingCancel(390,'abort',true);
  await fallbackControl.click();
  await p.waitForURL(root+'/');
  check('leaving the pending login does not restore the old control',await button.count()===0&&(await request(ctx,'/me')).status()===401&&finished===0);
  await p.goto(root+'/login');
  await p.evaluate(()=>window.__qaCancelMode=false);
  await cdp.send('WebAuthn.setAutomaticPresenceSimulation',{authenticatorId,enabled:true});

  // Continue through the normal product, not a mocked login route.
  await username(p).fill(loginName);await currentPassword(p).fill(pass);
  const passwordDone=response(p,'/auth/local');await pwSubmit(p).click();
  check('existing password can actually sign in after cancellation',(await passwordDone).status()===200);
  await p.locator('.shell').waitFor();
  await p.setViewportSize({width:1440,height:900});
  await p.getByRole('button',{name:names.profile,exact:true}).click();
  await p.getByRole('button',{name:names.newKey,exact:true}).click();
  const add=p.getByRole('dialog',{name:names.newKey,exact:true});
  await add.getByRole('textbox',{name:names.label,exact:true}).fill(names.device);
  const reg=response(p,'/me/mfa/login-passkeys/register/finish');
  await add.getByRole('button',{name:names.register,exact:true}).click();
  const registered=await reg;assert.equal(registered.status(),200);
  const regId=(await registered.json()).id;
  const active=response(p,'/me/mfa/login-passkeys/'+regId+'/activate/finish');
  await p.getByRole('button',{name:names.activate,exact:true}).click();
  check('real resident Chrome credential registered and verified in app',(await active).status()===204);
  await logOut(ctx);
  await p.goto(root+'/login');
  const authenticated=await passAction(p);
  check('ordinary active discoverable key signs in without credentials in form',authenticated.status()===200);
  const identity=await (await request(ctx,'/me')).json();assert.equal(identity.user.id,user);
  await logOut(ctx);

  check('zero external traffic',external===0);
  console.log('PASS focus regression Chrome '+browser.version()+', total '+checks.length);
 }finally{await browser.close();}
})().catch(err=>{console.error(err?.name+': '+err?.message);process.exitCode=1;});
