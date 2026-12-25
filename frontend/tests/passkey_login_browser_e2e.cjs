const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {randomUUID,randomBytes,pbkdf2Sync,createHmac}=require('node:crypto');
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
function totp(secret,step){
 const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let bits=0,v=0;const bytes=[];
 for(const c of secret){v=v<<5|alphabet.indexOf(c);bits+=5;if(bits>=8){bits-=8;bytes.push(v>>bits&255);}}
 const input=Buffer.alloc(8);input.writeBigUInt64BE(BigInt(step));
 const mac=createHmac('sha1',Buffer.from(bytes)).update(input).digest(),offset=mac[mac.length-1]&15;
 return String((mac.readUInt32BE(offset)&0x7fffffff)%1000000).padStart(6,'0');
}
function response(page,route){
 return page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1'+route&&r.request().method()==='POST');
}
async function persistentSession(context,label){
 const cookie=(await context.cookies(origin.origin)).find(c=>c.name==='smartcourse_session');
 const remaining=(cookie?.expires??0)-Date.now()/1000;
 check(label,Boolean(cookie?.httpOnly&&cookie.sameSite==='Lax'&&remaining>=30*24*3600-30&&remaining<=30*24*3600));
}
async function passwordLogin(page){
 await page.goto(root+'/login');
 await page.getByPlaceholder('请输入用户名').fill(loginName);
 await page.locator('input[autocomplete="current-password"]').fill(pass);
 const finish=response(page,'/auth/local');
 await page.locator('form button[type="submit"]').click();
 check('real local-password primary sign-in',(await finish).status()===200);
 await persistentSession(page.context(),'password login has a persistent thirty-day HttpOnly session');
 await page.locator('.shell').waitFor();
}
const passkeyButton=page=>page.getByRole('group',{name:'登录方式',exact:true}).getByRole('button',{name:'通行密钥',exact:true});
async function profile(page){
 await page.getByRole('button',{name:'个人资料',exact:true}).click();
 const region=page.getByRole('region',{name:'登录通行密钥',exact:true});
 await region.waitFor();
 return region;
}
(async()=>{
 const browser=await chromium.launch({headless:true,args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1']});
 try{
  const context=await browser.newContext({viewport:{width:1440,height:900}}),page=await context.newPage();
  const cdp=await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const native=await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});
  await page.goto(root+'/login');
  for(const width of [1440,390,320]){
   await page.setViewportSize({width,height:900});
   const group=page.getByRole('group',{name:'登录方式',exact:true});
   const passwordMethod=group.getByRole('tab',{name:'密码登录',exact:true});
   const passkey=passkeyButton(page);
   await passkey.waitFor();
   await group.locator('.login-passkey-button:not(:disabled)').waitFor();
   const [before,after]=await Promise.all([passwordMethod.boundingBox(),passkey.boundingBox()]);
   check('passkey is a single right-side login method '+width,!!before&&!!after&&
     after.x>=before.x+before.width-1&&Math.abs(before.y-after.y)<=1&&after.height>=44&&
     await page.getByRole('button',{name:'通行密钥',exact:true}).count()===1&&
     await page.getByRole('button',{name:'使用通行密钥登录',exact:true}).count()===0);
   await passwordMethod.focus();
   await page.keyboard.press('Tab');
   check('Tab reaches passkey and the page fits '+width,await passkey.evaluate(el=>
     el===document.activeElement&&el.matches(':focus-visible')&&document.documentElement.scrollWidth<=innerWidth+1));
  }
  await page.setViewportSize({width:1440,height:900});
  await passwordLogin(page);
  let panel=await profile(page);
  await panel.getByRole('button',{name:'添加登录通行密钥',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'添加登录通行密钥',exact:true});
  await dialog.getByRole('textbox',{name:'登录通行密钥名称',exact:true}).fill('本地试验设备');
  const regStart=response(page,'/me/mfa/login-passkeys/register/start');
  const regFinish=response(page,'/me/mfa/login-passkeys/register/finish');
  await dialog.getByRole('button',{name:'绑定通行密钥',exact:true}).click();
  const options=(await (await regStart).json()).options?.publicKey?.authenticatorSelection;
  check('registration requests resident credential and user verification',options?.residentKey==='required'&&options?.userVerification==='required');
  const registered=await regFinish;
  check('real browser registers a new credential',(registered).status()===200);
  const id=(await registered.json()).id;
  check('native credential is resident',(await cdp.send('WebAuthn.getCredentials',{authenticatorId:native.authenticatorId})).credentials[0].isResidentCredential===true);
  await panel.getByText('待验证启用',{exact:true}).waitFor();
  check('new key pending and separate from legacy MFA',sql("SELECT activated_at IS NULL AND NOT EXISTS(SELECT 1 FROM mfa_factors WHERE user_id="+quote(user)+") FROM login_passkeys WHERE id="+quote(id))==='t');
  await request(context,'/auth/logout','POST',{});
  await page.goto(root+'/login');
  let direct=response(page,'/auth/passkey/finish');
  await passkeyButton(page).click();
  check('not activated cannot sign in through the actual browser',(await direct).status()===403);
  check('failed passkey did not issue a session',(await request(context,'/me')).status()===401);

  await passwordLogin(page);
  panel=await profile(page);
  const activated=response(page,'/me/mfa/login-passkeys/'+id+'/activate/finish');
  await panel.getByRole('button',{name:'验证并启用通行密钥：本地试验设备',exact:true}).click();
  check('native same-credential discoverable activation succeeds',(await activated).status()===204);
  await panel.getByText('从未用于登录',{exact:true}).waitFor();
  check('activation is not recorded as a login',sql("SELECT activated_at IS NOT NULL AND last_used_at IS NULL FROM login_passkeys WHERE id="+quote(id))==='t');
  await request(context,'/auth/logout','POST',{});
  await page.goto(root+'/login');
  const start=response(page,'/auth/passkey/start');
  direct=response(page,'/auth/passkey/finish');
  await passkeyButton(page).click();
  const startResult=await start,started=await startResult.json();
  check('anonymous challenge has no allowed credential identifiers',!started.options.publicKey.allowCredentials?.length&&started.options.publicKey.userVerification==='required');
  const ephemeral=(await startResult.headersArray()).find(h=>h.name.toLowerCase()==='set-cookie')?.value||'';
  check('single-use challenge cookie marked HttpOnly and SameSite',/HttpOnly/i.test(ephemeral)&&/SameSite=Strict/i.test(ephemeral));
  check('active credential directly signs in with real native authenticator',(await direct).status()===200);
  await persistentSession(context,'passkey login has a persistent thirty-day HttpOnly session');
  await page.locator('.shell').waitFor();
  const me=await (await request(context,'/me')).json();
  check('real route issues the exact account session',me.user.id===user);
  check('first-factor passkey credential is associated with the session',sql("SELECT count(*) FROM sessions WHERE user_id="+quote(user)+" AND login_method='passkey' AND mfa_verified_at IS NULL AND login_passkey_id="+quote(id))==='1');
  check('last-used written on successful sign-in only',sql("SELECT last_used_at IS NOT NULL FROM login_passkeys WHERE id="+quote(id))==='t');
  check('the completed single-use challenge was consumed',sql("SELECT count(*) FROM login_passkey_challenges WHERE id="+quote(started.challenge_id))==='0');
  check('the direct sign-in challenge cookie was cleared',!(await context.cookies()).some(c=>c.name==='smartcourse_passkey_login'));

  const editor=await browser.newContext({viewport:{width:1440,height:900}}),ep=await editor.newPage();
  await passwordLogin(ep);
  const otherPanel=await profile(ep);
  await otherPanel.getByRole('button',{name:'编辑登录通行密钥名称：本地试验设备',exact:true}).click();
  const rename=ep.getByRole('dialog',{name:'编辑登录通行密钥名称',exact:true});
  await rename.getByRole('textbox',{name:'登录通行密钥名称',exact:true}).fill('改名后的试验设备');
  await rename.getByRole('button',{name:'保存名称',exact:true}).click();
  await otherPanel.getByText('改名后的试验设备',{exact:true}).waitFor();
  check('rename keeps the credential identity unchanged',sql("SELECT count(*) FROM login_passkeys WHERE id="+quote(id)+" AND name="+quote('改名后的试验设备'))==='1');
  // Enable a real existing second factor from a separate, legitimately
  // authenticated session. The passkey is never an entry in its MFA list.
  const enroll=await request(editor,'/me/mfa/totp/start','POST',{});
  check('starting existing separate TOTP enrollment still works',enroll.status()===200);
  const otp=await enroll.json();
  const step=Math.floor(Date.now()/30000);
  check('actual TOTP enrollment succeeds on the independent session',(await request(editor,'/me/mfa/totp/finish','POST',{challenge_id:otp.challenge_id,code:totp(otp.secret,step)})).status()===200);
  check('enabling MFA retains existing session revocation policy',(await request(context,'/me')).status()===401);
  await page.goto(root+'/login');
  direct=response(page,'/auth/passkey/finish');
  await passkeyButton(page).click();
  check('passkey still establishes only the first factor on an MFA account',(await direct).status()===200);
  await page.getByRole('heading',{name:'验证身份',exact:true}).waitFor();
  const pending=await (await request(context,'/me')).json();
  check('separate MFA remains required and unverified',pending.mfa?.required===true&&pending.mfa?.verified===false);
  check('pending passkey first factor cannot read ordinary protected routes',(await request(context,'/classes')).status()===428);
  const factors=await (await request(context,'/me/mfa')).json();
  check('login-only passkey cannot be offered as the second factor',factors.factors.length===1&&factors.factors[0].kind==='totp');
  if(Math.floor(Date.now()/30000)<=step)await new Promise(resolve=>setTimeout(resolve,(step+1)*30000-Date.now()+100));
  const currentStep=Math.floor(Date.now()/30000);
  check('different real factor completes the existing MFA flow',(await request(context,'/me/mfa/verify/totp','POST',{code:totp(otp.secret,currentStep)})).status()===200);
  check('MFA rotation preserves the login-key association',sql("SELECT count(*) FROM sessions WHERE user_id="+quote(user)+" AND login_method='passkey' AND mfa_verified_at IS NOT NULL AND login_passkey_id="+quote(id))==='1');

  // The TOTP API rotated this context's cookie outside the current React
  // page. Re-enter the actual profile from its new verified session.
  const ownSession=await (await request(editor,'/me')).json();
  check('independent primary session is still MFA-verified',ownSession.mfa?.verified===true);
  await ep.goto(root+'/login');
  await ep.locator('.shell').waitFor();
  const removalPanel=await profile(ep);
  await removalPanel.getByRole('button',{name:'删除登录通行密钥：改名后的试验设备',exact:true}).click();
  const del=ep.getByRole('dialog',{name:'删除登录通行密钥',exact:true});
  await del.getByRole('button',{name:'确认删除',exact:true}).click();
  await removalPanel.getByText('尚未添加登录通行密钥。',{exact:true}).waitFor();
  check('removal revokes the direct-key session',(await request(context,'/me')).status()===401);
  check('removal does not revoke the independent primary session',(await request(editor,'/me')).status()===200);

  const admin=await browser.newContext();
  assert(process.env.ADMIN_TOKEN&&process.env.ADMIN_TOKEN.length>=32);
  check('synthetic administrator still uses existing primary route',(await request(admin,'/auth/admin','POST',{token:process.env.ADMIN_TOKEN})).status()===200);
  check('administrator cannot enroll a standalone login key',(await request(admin,'/me/mfa/login-passkeys/register/start','POST',{})).status()===403);
  await admin.close();
  await editor.close();
  await context.close();
  console.log('PASSKEY LOGIN CHECKS',checks.length);
 }finally{await browser.close();}
})().catch(error=>{console.error(error.name+': '+error.message);process.exitCode=1;});
