const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const assert=require('node:assert/strict');
const {createHmac,createHash,randomBytes,randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const origin=process.env.PUBLIC_URL||'http://localhost:5178';
const output=process.env.SMARTCOURSE_VISUAL_DIR||'.local/mfa-visual';
const admin=process.env.ADMIN_TOKEN;
const enrollment=process.env.MFA_ADMIN_ENROLLMENT_TOKEN;
const results=[];
fs.mkdirSync(output,{recursive:true});
function check(name,condition){assert.ok(condition,name);results.push(name);console.log('PASS',name);}
function sql(statement){return execFileSync('psql',[process.env.DATABASE_URL,'-v','ON_ERROR_STOP=1','-Atq','-c',statement],{encoding:'utf8'}).trim();}
function quoted(value){return "'"+String(value).replaceAll("'","''")+"'";}
function totp(secret,step){const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let bits=0,n=0;const bytes=[];for(const char of secret){n=(n<<5)|alphabet.indexOf(char);bits+=5;if(bits>=8){bits-=8;bytes.push((n>>bits)&255);}}const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(step));const mac=createHmac('sha1',Buffer.from(bytes)).update(counter).digest();return String((mac.readUInt32BE(mac[19]&15)&0x7fffffff)%1000000).padStart(6,'0');}
async function api(context,url,method='GET',data,headers={}){
 return context.request.fetch(origin+'/api/v1'+url,{method,data,headers:{Origin:origin,...headers},failOnStatusCode:false});
}
async function expectStatus(response,status,label){check(label,response.status()===status);}
async function capture(page,name,focus){
 for(const width of [1440,390,320]){
  await page.setViewportSize({width,height:width===1440?900:740});
  if(focus)await page.locator(focus).scrollIntoViewIfNeeded();
  await page.evaluate(()=>document.fonts.ready);
  const layout=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,dialog:[...document.querySelectorAll('dialog[open]')].every(d=>d.getBoundingClientRect().width<=innerWidth+1),overflow:[...document.querySelectorAll('main.workspace *, .mfa-entry *')].map(el=>({tag:el.tagName,class:typeof el.className==='string'?el.className:'',right:Math.round(el.getBoundingClientRect().right)})).filter(el=>el.right>innerWidth+1).sort((a,b)=>b.right-a.right).slice(0,12)}));
  check(name+' responsive '+width+(layout.scroll>width+1?' '+JSON.stringify(layout):''),layout.scroll<=width+1&&layout.dialog);
  const data=await page.screenshot({path:path.join(output,name+'-'+width+'.jpg'),type:'jpeg',quality:68,animations:'disabled',maskColor:'#e2e8f0',mask:[page.locator('input[type=password]'),page.locator('input[readonly]'),page.locator('.mfa-code-grid'),page.locator('input[autocomplete=one-time-code]')]});
  if(width!==320){const encoded=data.toString('base64');const parts=encoded.match(/.{1,6000}/g);parts.forEach((part,i)=>console.log('MFA_VISUAL '+name+'-'+width+' '+(i+1)+'/'+parts.length+' '+part));}
 }
 await page.setViewportSize({width:1440,height:900});
}
async function login(page,context){
 const response=await api(context,'/auth/admin','POST',{token:admin});
 await expectStatus(response,200,'primary authentication');
 await page.goto(origin);
}
async function cookie(context){return (await context.cookies(origin)).find(c=>c.name==='smartcourse_session')?.value;}
async function state(context){const r=await api(context,'/me/mfa');assert.equal(r.status(),200);return r.json();}
async function verifyLocalRememberMfa(browser, adminContext) {
 const username='remember-'+randomUUID().slice(0,10),password=randomBytes(24).toString('hex');
 await expectStatus(await api(adminContext,'/admin/local-accounts','POST',{username,password,role:'student',display_name:'Remember login test'}),200,'create isolated local login fixture');
 const local=await browser.newContext();
 try{
  const session=async()=>(await local.cookies(origin)).find(c=>c.name==='smartcourse_session');
  await expectStatus(await api(local,'/auth/local','POST',{username,password,remember_login:false}),200,'local login before enrolling a factor');
  await expectStatus(await api(local,'/me'),200,'local account is authenticated');
  const setup=await api(local,'/me/mfa/totp/start','POST',{name:'Remember login test'});
  await expectStatus(setup,200,'start local MFA enrollment');
  const {challenge_id,secret}=await setup.json();
  const code=totp(secret,Math.floor(Date.now()/30000));
  await expectStatus(await api(local,'/me/mfa/totp/finish','POST',{challenge_id,code}),200,'complete local MFA enrollment');
  const recovery=await api(local,'/me/mfa/recovery','POST',{});
  await expectStatus(recovery,200,'generate test-only recovery codes');
  const {codes:recoveryCodes}=await recovery.json();
  assert.ok(recoveryCodes?.length>=2);
  await expectStatus(await api(local,'/auth/logout','POST',{}),204,'close local enrollment session');
  for(const [index,remember_login] of [false,true].entries()){
   await expectStatus(await api(local,'/auth/local','POST',{username,password,remember_login}),200,'local password step with explicit remember preference');
   const pending=await session();
   check('unverified local cookie is non-persistent even if remembered',pending.expires===-1&&pending.httpOnly&&pending.sameSite==='Lax');
   const expiry=sql("SELECT expires_at::text FROM sessions WHERE token="+quoted(pending.value));
   await expectStatus(await api(local,'/classes'),428,'unverified local session still cannot access the workspace');
   await expectStatus(await api(local,'/me/mfa/verify/recovery','POST',{code:recoveryCodes[index]}),200,'verify independent second factor');
   const verified=await session();
   check('local MFA rotates the cookie without changing expiry',verified.value!==pending.value&&sql("SELECT expires_at::text FROM sessions WHERE token="+quoted(verified.value))===expiry);
   const browserExpires=Number(sql("SELECT floor(extract(epoch FROM expires_at)) FROM sessions WHERE token="+quoted(verified.value)));
   check('only checked local MFA session receives persistence',remember_login?verified.expires>0&&verified.expires<=browserExpires+1:verified.expires===-1);
   await expectStatus(await api(local,'/classes'),200,'verified local session can access the workspace');
   if(remember_login){
    sql("UPDATE sessions SET expires_at=now()-interval '1 second' WHERE token="+quoted(verified.value));
    await expectStatus(await api(local,'/me'),401,'remembered cookie does not survive server-side expiration');
   }else{
    await expectStatus(await api(local,'/auth/logout','POST',{}),204,'local sign-out clears session');
   }
  }
 }finally{await local.close();}
}
(async()=>{
 sql(`INSERT INTO system_settings(key,value) VALUES('security','{"session_hours":2}'::jsonb) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`);
 const browser=await chromium.launch({headless:true});
 try{
  const context=await browser.newContext({viewport:{width:1440,height:900}});
  const page=await context.newPage();page.setDefaultTimeout(25000);
  const cdp=await context.newCDPSession(page);await cdp.send('WebAuthn.enable');
  const auth=await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});
  let prematureAdminRequests=0;
  const observePending=request=>{if(/^\/api\/v1\/(admin\/|notifications)/.test(new URL(request.url()).pathname))prematureAdminRequests++;};
  page.on('request',observePending);
  await login(page,context);
  await page.getByRole('heading',{name:'设置多因素认证'}).waitFor();
  const oldSession=await cookie(context);
  const originalDevice=sql("SELECT id::text||':'||expires_at::text||':'||login_method FROM sessions WHERE token="+quoted(oldSession));
  check('security policy limits initial cookie duration',(await context.cookies(origin)).find(c=>c.name==='smartcourse_session').expires-Math.floor(Date.now()/1000)<=7201);
  const pending=await state(context);
  check('admin first-factor session restricted',pending.required&&!pending.verified&&pending.factors.length===0);
  await expectStatus(await api(context,'/classes'),428,'unverified admin cannot read classes');
  await expectStatus(await api(context,'/classes','POST',{name:'Blocked'}),428,'unverified admin cannot write');
  await expectStatus(await api(context,'/me/mfa/passkey/start','POST',{name:'Test',enrollment_token:'incorrect'}),403,'enrollment secret required');
  await expectStatus(await api(context,'/me/mfa/passkey/start','POST',{name:'Test',enrollment_token:enrollment},{Origin:'https://invalid.example'}),403,'foreign origin denied');
  await capture(page,'enroll');
  check('pending MFA UI makes no premature administration requests',prematureAdminRequests===0);
  page.off('request',observePending);
  await page.getByLabel('管理员 MFA 登记密钥').fill(enrollment);
  await page.getByLabel('认证方式名称（可选）').fill('工作电脑 Passkey');
  await page.getByRole('button',{name:'添加 Passkey',exact:true}).click();
  await page.locator('.shell').waitFor();
  let current=await state(context);
  check('real WebAuthn registration with user verification',current.verified&&current.fresh&&current.factors.length===1&&current.factors[0].kind==='passkey');
  check('authenticator generated credential',(await cdp.send('WebAuthn.getCredentials',{authenticatorId:auth.authenticatorId})).credentials.length===1);
  check('initial verification rotates session',await cookie(context)!==oldSession);
  check('session rotation preserves device identity and original expiry',sql("SELECT id::text||':'||expires_at::text||':'||login_method FROM sessions WHERE token="+quoted(await cookie(context)))===originalDevice);
  check('rotated cookie respects configured session duration',(await context.cookies(origin)).find(c=>c.name==='smartcourse_session').expires-Math.floor(Date.now()/1000)<=7201);
  await verifyLocalRememberMfa(browser,context);
  const loginRecords=await (await api(context,'/admin/security/records/logins?search=admin')).json();
  check('security center records first factor and verified passkey separately',loginRecords.items.some(x=>x.method==='admin'&&x.outcome==='success')&&loginRecords.items.some(x=>x.method==='mfa_passkey'&&x.outcome==='success'));
  const old=await fetch(origin+'/api/v1/me',{headers:{Cookie:'smartcourse_session='+oldSession}});
  check('old session revoked',old.status===401);
  await expectStatus(await api(context,'/me/mfa/factors/'+current.factors[0].id,'DELETE'),400,'last factor cannot be removed');
  await page.getByRole('button',{name:'个人资料',exact:true}).click();
  await page.getByRole('heading',{name:'已登记的认证方式'}).waitFor();
  await page.getByLabel('认证方式名称（可选）').fill('手机验证器');
  await page.getByRole('button',{name:'添加动态验证码',exact:true}).click();
  const secret=await page.getByLabel('身份验证器密钥').inputValue();
  check('TOTP enrollment secret returned only for enrollment',/^[A-Z2-7]{32}$/.test(secret));
  await capture(page,'totp-enroll','.mfa-block input[readonly]');
  const step=Math.floor(Date.now()/30000);
  const code=totp(secret,step);
  await page.getByLabel('6 位动态验证码').fill(code);
  await page.getByRole('button',{name:'确认登记',exact:true}).click();
  await page.getByRole('button',{name:'移除 手机验证器'}).waitFor();
  current=await state(context);
  check('TOTP enrolled',current.factors.some(f=>f.kind==='totp'));
  check('factor status excludes secrets',!JSON.stringify(current).includes(secret)&&current.factors.every(f=>!('secret' in f)&&!('credential' in f)));
  await page.getByRole('button',{name:'生成恢复码',exact:true}).click();
  await page.locator('.mfa-code-grid code').last().waitFor();
  const codes=await page.locator('.mfa-code-grid code').allTextContents();
  check('eight unique recovery codes',codes.length===8&&new Set(codes).size===8&&codes.every(c=>/^[A-Za-z0-9_-]{22}$/.test(c)));
  await capture(page,'account-security','.mfa-factor-list');
  await capture(page,'recovery-codes','.mfa-recovery');
   check('visible recovery codes cannot be replaced before acknowledgement',await page.getByRole('button',{name:'重新生成恢复码',exact:true}).isDisabled());
   await page.evaluate(()=>{const confirm=window.confirm;window.confirm=()=>{window.confirm=confirm;return false;};});
   await page.getByRole('button',{name:'外部接入',exact:true}).click();
   check('canceling navigation retains recovery codes',JSON.stringify(await page.locator('.mfa-code-grid code').allTextContents())===JSON.stringify(codes));
  await page.getByRole('button',{name:'已保存',exact:true}).click();
  const me=await (await api(context,'/me')).json();
  check('recovery digests stored',Number(sql("SELECT count(*) FROM mfa_recovery_codes WHERE user_id="+quoted(me.user.id)))===8);
  await expectStatus(await api(context,'/integrations/tokens','POST',{name:'blocked',expires_days:30}),400,'MFA admin cannot issue integration token');
  const bearer='sc_'+randomBytes(32).toString('hex');
  sql("INSERT INTO integration_tokens(id,user_id,name,token_hash,expires_at) VALUES ("+quoted(randomUUID())+","+quoted(me.user.id)+",'MFA test',"+quoted(createHash('sha256').update(bearer).digest('hex'))+",now()+interval '1 hour')");
  check('existing bearer cannot bypass MFA',(await fetch(origin+'/api/v1/classes',{headers:{Authorization:'Bearer '+bearer}})).status===403);
  await page.getByRole('button',{name:'外部接入',exact:true}).click();
  await page.getByText('当前账号受多因素认证保护，不能签发或使用外部接入令牌。仍可查看及撤销已有令牌。',{exact:true}).waitFor();
  await page.getByText('MFA test',{exact:true}).waitFor();
  check('protected integration UI prevents issuance but retains revocation',await page.getByRole('button',{name:'创建令牌',exact:true}).count()===0&&await page.getByRole('button',{name:'撤销',exact:true}).isEnabled());
  await capture(page,'protected-integrations','.integration-page');
  await api(context,'/auth/logout','POST',{});
  await login(page,context);
  await page.getByRole('heading',{name:'验证身份',exact:true}).waitFor();
  await capture(page,'verify');
  await expectStatus(await api(context,'/me/mfa/verify/totp','POST',{code}),400,'TOTP replay rejected');
  const other=await browser.newContext();
  await expectStatus(await api(other,'/auth/admin','POST',{token:admin}),200,'second pending session');
  const start=await (await api(context,'/me/mfa/verify/passkey/start','POST',{})).json();
  await expectStatus(await api(other,'/me/mfa/verify/passkey/finish','POST',{challenge_id:start.challenge_id,credential:{}}),400,'challenge bound to session');
  await other.close();
  const tamperOrigin=async route=>{
   const data=route.request().postDataJSON();
   const client=JSON.parse(Buffer.from(data.credential.response.clientDataJSON,'base64url').toString());
   client.origin='https://invalid.example';
   data.credential.response.clientDataJSON=Buffer.from(JSON.stringify(client)).toString('base64url');
   await route.continue({postData:JSON.stringify(data)});
  };
  await page.route('**/me/mfa/verify/passkey/finish',tamperOrigin);
  await page.getByRole('button',{name:'使用 Passkey 验证',exact:true}).click();
  await page.getByText('Passkey 验证失败',{exact:true}).waitFor();
  check('tampered WebAuthn origin rejected',!(await state(context)).verified);
  await page.unroute('**/me/mfa/verify/passkey/finish',tamperOrigin);
  let credential;
  const captureAssertion=async route=>{credential=route.request().postDataJSON();await route.continue();};
  await page.route('**/me/mfa/verify/passkey/finish',captureAssertion);
  await page.getByRole('button',{name:'使用 Passkey 验证',exact:true}).click();
  await page.locator('.shell').waitFor();
  await page.unroute('**/me/mfa/verify/passkey/finish',captureAssertion);
  check('real WebAuthn signature authentication',(await state(context)).verified);
  await expectStatus(await api(context,'/me/mfa/verify/passkey/finish','POST',credential),400,'WebAuthn challenge replay rejected');
  const session=await cookie(context);
  sql("UPDATE sessions SET mfa_verified_at=now()-interval '11 minutes' WHERE token="+quoted(session));
  await expectStatus(await api(context,'/classes'),200,'verified session retains read access');
  await expectStatus(await api(context,'/classes','POST',{name:'Blocked stale'}),428,'stale MFA blocks management write');
  await expectStatus(await api(context,'/admin/users','POST',{}),428,'stale MFA blocks account administration');
  await expectStatus(await api(context,'/admin/runtime-settings','PATCH',{}),428,'stale MFA blocks system settings');
  const title='MFA 管理操作验证';
  await page.getByRole('button',{name:'创建教学班',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'创建教学班'});
  await dialog.getByLabel('教学班名称').fill(title);
  await dialog.getByRole('button',{name:'创建教学班',exact:true}).click();
  const verify=page.getByRole('dialog',{name:'确认身份'});
  await verify.waitFor();
  await verify.getByRole('button',{name:'使用 Passkey 验证',exact:true}).waitFor();
  await capture(page,'stepup');
  await verify.getByRole('button',{name:'取消操作',exact:true}).click();
  await verify.waitFor({state:'hidden'});
  check('cancelled management operation not executed',Number(sql('SELECT count(*) FROM classes WHERE name='+quoted(title)))===0);
  await dialog.getByRole('button',{name:'创建教学班',exact:true}).click();
  await verify.getByRole('button',{name:'使用 Passkey 验证',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  await page.getByRole('heading',{name:title,exact:true}).waitFor();
  check('step-up resumes management operation exactly once',Number(sql('SELECT count(*) FROM classes WHERE name='+quoted(title)))===1);
  check('step-up rotates the session on privilege renewal',await cookie(context)!==session);
  await api(context,'/auth/logout','POST',{});
  await login(page,context);await page.getByRole('heading',{name:'验证身份',exact:true}).waitFor();
  const future=Math.floor(Date.now()/30000)+1;
  await expectStatus(await api(context,'/me/mfa/verify/totp','POST',{code:totp(secret,future)}),200,'valid TOTP verifies pending session');
  check('TOTP grants verified session',(await state(context)).verified);
  await api(context,'/auth/logout','POST',{});
  await login(page,context);await page.getByRole('heading',{name:'验证身份',exact:true}).waitFor();
  await page.getByRole('button',{name:'恢复码',exact:true}).click();
  await page.getByLabel('一次性恢复码').fill(codes[0]);
  await page.getByRole('button',{name:'确认验证',exact:true}).click();
  await page.locator('.shell').waitFor();
  check('recovery code consumed',(await state(context)).recovery_remaining===7);
  await api(context,'/auth/logout','POST',{});
  await login(page,context);await page.getByRole('heading',{name:'验证身份',exact:true}).waitFor();
  await expectStatus(await api(context,'/me/mfa/verify/recovery','POST',{code:codes[0]}),400,'recovery code replay denied');
  let limited=false;
  for(let i=0;i<13;i++){const response=await api(context,'/me/mfa/verify/recovery','POST',{code:'x'.repeat(22)});if(response.status()===429){limited=true;break;}assert.equal(response.status(),400);}
  check('repeated failures rate limited',limited);
  check('MFA failures and rate limiting are recorded',Number(sql("SELECT count(*) FROM security_login_events WHERE method='mfa_recovery' AND outcome IN ('failure','blocked')"))>=2);
  check('MFA rate limiting produces security alert',Number(sql("SELECT count(*) FROM security_alerts WHERE kind='login_blocked' AND message='多因素认证尝试超过限制'"))>=1);
  execFileSync('target/debug/smartcourse',['mfa-reset',me.user.username],{stdio:'pipe'});
  await expectStatus(await api(context,'/me'),401,'operator reset revokes sessions');
  await login(page,context);await page.getByRole('heading',{name:'设置多因素认证'}).waitFor();
  current=await state(context);check('reset preserves mandatory admin enrollment',current.required&&!current.verified&&!current.factors.length&&current.recovery_remaining===0);
  const teacherId=randomUUID(),teacherToken=randomBytes(32).toString('hex');
  sql("INSERT INTO users(id,username,display_name,platform_role) VALUES("+quoted(teacherId)+",'mfa-test-teacher','测试教师','teacher'); INSERT INTO sessions(token,user_id,expires_at,primary_authenticated_at) VALUES("+quoted(teacherToken)+","+quoted(teacherId)+",now()+interval '1 hour',now())");
  const teacher=await browser.newContext({viewport:{width:1440,height:900}});
  await teacher.addCookies([{name:'smartcourse_session',value:teacherToken,url:origin}]);
  const teacherPage=await teacher.newPage();
  await teacherPage.goto(origin);
  await teacherPage.locator('.shell').waitFor();
  check('teacher without factors may read ordinary workspace',!(await state(teacher)).required);
  await expectStatus(await api(teacher,'/classes'),200,'teacher ordinary read access');
  await expectStatus(await api(teacher,'/classes','POST',{name:'Denied'}),428,'teacher management operation requires enrollment');
  const teacherBearer='sc_'+randomBytes(32).toString('hex');
  sql("INSERT INTO integration_tokens(id,user_id,name,token_hash,expires_at) VALUES("+quoted(randomUUID())+","+quoted(teacherId)+",'MFA teacher test',"+quoted(createHash('sha256').update(teacherBearer).digest('hex'))+",now()+interval '1 hour')");
  check('unenrolled teacher bearer cannot bypass management verification',(await fetch(origin+'/api/v1/classes',{method:'POST',headers:{Authorization:'Bearer '+teacherBearer,'Content-Type':'application/json'},body:JSON.stringify({name:'Denied'})})).status===403);
  await teacherPage.getByRole('button',{name:'创建教学班',exact:true}).click();
  await teacherPage.getByRole('dialog',{name:'创建教学班'}).getByLabel('教学班名称').fill('教师管理认证测试');
  await teacherPage.getByRole('dialog',{name:'创建教学班'}).getByRole('button',{name:'创建教学班',exact:true}).click();
  const teacherVerify=teacherPage.getByRole('dialog',{name:'确认身份'});
  await teacherVerify.getByRole('button',{name:'添加动态验证码',exact:true}).click();
  const teacherSecret=await teacherVerify.getByLabel('身份验证器密钥').inputValue();
  await teacherVerify.getByLabel('6 位动态验证码').fill(totp(teacherSecret,Math.floor(Date.now()/30000)));
  await teacherVerify.getByRole('button',{name:'确认登记',exact:true}).click();
  await teacherPage.getByRole('heading',{name:'教师管理认证测试',exact:true}).waitFor();
  check('teacher first enrollment resumes protected management operation',(await state(teacher)).verified&&Number(sql("SELECT count(*) FROM classes WHERE name='教师管理认证测试'"))===1);
  const classId=sql("SELECT id FROM classes WHERE name='教师管理认证测试'");
  const roleId=randomUUID(),roleSession=randomUUID();
  sql("INSERT INTO users(id,username,display_name,platform_role) VALUES("+quoted(roleId)+",'mfa-class-teacher','班级教师','student'); INSERT INTO sessions(token,user_id,expires_at,primary_authenticated_at) VALUES("+quoted(roleSession)+","+quoted(roleId)+",now()+interval '1 hour',now()); INSERT INTO members(class_id,user_id,role,status) VALUES("+quoted(classId)+","+quoted(roleId)+",'teacher','active')");
  const roleContext=await browser.newContext();
  await roleContext.addCookies([{name:'smartcourse_session',value:roleSession,url:origin}]);
  await expectStatus(await api(roleContext,'/classes/'+classId+'/members','POST',{username:'mfa-test-teacher',role:'teacher',status:'active'}),428,'class management requires recent MFA regardless of platform role');
  await roleContext.close();
  sql("UPDATE system_settings SET value=jsonb_set(value,'{maintenance_mode}',to_jsonb('read_only'::text)) WHERE key='security'");
  await expectStatus(await api(teacher,'/me/mfa'),200,'authentication state accessible during maintenance');
  await expectStatus(await api(teacher,'/classes','POST',{name:'维护期间的测试'}),503,'maintenance restrictions remain effective after verification');
  sql("UPDATE system_settings SET value=jsonb_set(value,'{maintenance_mode}',to_jsonb('blocked'::text)) WHERE key='security'");
  await teacherPage.reload();
  await teacherPage.getByRole('heading',{name:'系统维护中'}).waitFor();
  await expectStatus(await api(teacher,'/classes'),503,'blocked maintenance remains effective');
  await capture(teacherPage,'maintenance');
  sql("UPDATE system_settings SET value=jsonb_set(value,'{maintenance_mode}',to_jsonb('off'::text)) WHERE key='security'");
  await teacher.close();
  console.log('MFA checks: '+results.length);
 }finally{await browser.close();fs.writeFileSync(path.join(output,'results.json'),JSON.stringify({passed:results.length,checks:results},null,2));}
})().catch(error=>{console.error(error);process.exitCode=1;});
