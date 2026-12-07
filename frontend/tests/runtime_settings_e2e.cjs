'use strict';
const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {createCapture}=require('./visual_capture.cjs');
const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5174';
const db=process.env.DATABASE_URL;
const schema=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../backend/src/runtime_settings.json'),'utf8'));
const roles=['admin','teacher','student'];
const users=Object.fromEntries(roles.map(role=>[role,randomUUID()]));
const tokens=Object.fromEntries(roles.map(role=>[role,randomUUID()]));
const sql=s=>execFileSync('psql',[db,'-v','ON_ERROR_STOP=1','-Atq','-c',s],{encoding:'utf8'}).trim();
const capture=createCapture('runtime-settings');
let browser,checks=0;
const errors=[];
function check(condition,message){assert(condition,message);checks++;console.log('[check] '+message);}
async function api(role,endpoint,method='GET',body,expected=200){
 const response=await fetch(origin+'/api/v1'+endpoint,{method,headers:{...(role?{cookie:'smartcourse_session='+tokens[role]}:{}),origin,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 const data=await response.json().catch(()=>null);
 assert.equal(response.status,expected,method+' '+endpoint+' '+JSON.stringify(data));checks++;return data;
}
const field=(value,key)=>value.fields.find(f=>f.key===key);
const setting=key=>'#runtime-'+key;
async function tab(page,name){
 if(page.viewportSize().width>760){await page.getByRole('tab',{name,exact:true}).click();return;}
 const groups=['身份认证','站点与品牌','外部服务','AI 策略','任务与并发','资源保留','基础部署'];
 const select=page.getByLabel(groups.includes(name)?'运行配置分类':'系统管理页面',{exact:true});
 await select.waitFor({state:'visible'});
 await select.selectOption({label:name});
}
async function save(page){await page.getByRole('button',{name:'保存运行配置',exact:true}).click();await page.getByText('运行配置已保存。',{exact:true}).waitFor();}
async function snap(page,name,width,height){
 await page.setViewportSize({width,height});
 await page.evaluate(()=>window.scrollTo(0,0));
 await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
 const g=await page.evaluate(()=>{
  const visible=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).visibility!=='hidden';};
  const controls=[...document.querySelectorAll('.runtime-settings input,.runtime-settings select,.runtime-settings textarea,.runtime-settings button')].filter(visible);
  return {width:document.documentElement.scrollWidth,viewport:innerWidth,controls:controls.map(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,height:r.height,name:e.id||e.textContent.trim()};})};
 });
 check(g.width<=g.viewport+1,name+' document fits viewport');
 check(g.controls.every(c=>c.left>=-1&&c.right<=g.viewport+1&&c.height>=16),name+' controls fit viewport');
 if(width<=760&&!name.includes('unsaved')){const first=page.locator('.runtime-setting input:visible,.runtime-setting select:visible,.runtime-setting textarea:visible').first();if(await first.count()){const r=await first.boundingBox();check(r.y>=58&&r.y+Math.min(32,r.height)<height,name+' first configuration control visible in initial viewport');}const cleanBar=page.locator('.runtime-save-bar');if(await cleanBar.count())check(await cleanBar.evaluate(e=>getComputedStyle(e).position)==='static',name+' clean save bar does not cover settings');}
 await capture(page,name);
}
async function main(){
 assert(db);
 sql('BEGIN; INSERT INTO users(id,username,display_name,platform_role) VALUES '+roles.map(r=>"('"+users[r]+"','runtime-"+users[r]+"','配置测试"+r+"','"+r+"')").join(',')+'; INSERT INTO sessions(token,user_id,expires_at) VALUES '+roles.map(r=>"('"+tokens[r]+"','"+users[r]+"',now()+interval '1 day')").join(',')+'; COMMIT;');
 const endpoint='/admin/runtime-settings';
 const initial=await api('admin',endpoint);
 check(initial.fields.length===schema.length&&new Set(initial.fields.map(f=>f.key)).size===schema.length,'all runtime fields exposed once');
 check(schema.every(f=>initial.fields.some(item=>item.key===f.key)),'schema and HTTP configuration match');
 check(!initial.fields.some(f=>['DATABASE_URL','ADMIN_TOKEN','STORAGE_PATH','FFMPEG_PATH'].includes(f.key)),'deployment credentials and executable paths excluded');
 await api(null,endpoint,'GET',undefined,401);
 for(const role of ['teacher','student']){
  await api(role,endpoint,'GET',undefined,403);
  await api(role,endpoint,'PATCH',{values:{AI_MODEL_CONCURRENCY:2}},403);
  await api(role,endpoint+'/test','POST',{service:'cas'},403);
 }
 for(const values of [{IMAGE_CONCURRENCY:0},{DIFY_CHAT_TIMEOUT_SECONDS:601},{LDAP_USER_ATTRIBUTE:'uid)(*'},{DIFY_ALLOWED_BASE_URLS:'file:///v1'},{PISTON_URL:'http://user:password@localhost'},{JAVA_RUNTIME_VERSION:'17.0.0'},{IDENTITY_SYNC_MODE:'invalid'},{DATABASE_URL:'invalid'},{ASSISTANT_PROMPT_PREFIX:'a'.repeat(4001)}]){
  await api('admin',endpoint,'PATCH',{values},400);
 }
 await api('admin',endpoint,'PATCH',{values:{IMAGE_CONCURRENCY:2},reset:['IMAGE_CONCURRENCY']},400);
 const valid=await api('admin',endpoint,'PATCH',{values:{DIFY_ALLOWED_BASE_URLS:'https://dify.example.edu/v1/,\nhttps://dify.example.edu/v1',DIFY_CHAT_TIMEOUT_SECONDS:240}});
 check(field(valid,'DIFY_ALLOWED_BASE_URLS').value==='https://dify.example.edu/v1','Dify addresses normalized and deduplicated');
 const before=field(valid,'DIFY_CHAT_TIMEOUT_SECONDS').value;
 await api('admin',endpoint,'PATCH',{values:{DIFY_CHAT_TIMEOUT_SECONDS:300,IMAGE_CONCURRENCY:0}},400);
 check(field(await api('admin',endpoint),'DIFY_CHAT_TIMEOUT_SECONDS').value===before,'invalid update is atomic');
 const secret='runtime-password-'+randomUUID();
 const saved=await api('admin',endpoint,'PATCH',{values:{LDAP_BIND_PASSWORD:secret}});
 check(field(saved,'LDAP_BIND_PASSWORD').configured&&field(saved,'LDAP_BIND_PASSWORD').value===null&&!JSON.stringify(saved).includes(secret),'secret write-only response');
 check(!sql("SELECT coalesce(string_agg(details::text,' '),'') FROM audit_log WHERE action='admin_runtime_settings_updated'").includes(secret),'audit excludes password');
 browser=await chromium.launch({headless:true});
 const context=await browser.newContext({viewport:{width:1440,height:900}});
 await context.addCookies([{name:'smartcourse_session',value:tokens.admin,url:origin,httpOnly:true,sameSite:'Lax'}]);
 const page=await context.newPage();page.setDefaultTimeout(25000);page.on('pageerror',e=>errors.push(e.message));
 let dismissNext=false;
 page.on('dialog',dialog=>{if(dismissNext){dismissNext=false;void dialog.dismiss();}else void dialog.accept();});
 await page.goto(origin);await page.getByRole('heading',{name:'我的教学班',exact:true}).waitFor();
 await page.getByRole('button',{name:'系统管理',exact:true}).click();
 await tab(page,'运行配置');
 await page.locator(setting('CAS_URL')).waitFor();
 await snap(page,'01-cas-desktop',1440,900);
 await page.getByRole('button',{name:'LDAP 目录认证',exact:true}).click();
 const password=page.locator(setting('LDAP_BIND_PASSWORD'));
 check(await password.inputValue()===''&&await password.getAttribute('type')==='password','LDAP password not displayed');
 await snap(page,'02-ldap-desktop',1440,900);
 await page.getByRole('button',{name:'清除 LDAP 查询账号密码',exact:true}).click();
 await save(page);
 check(!field(await api('admin',endpoint),'LDAP_BIND_PASSWORD').configured,'UI clears stored password');
 await password.fill(secret);
 await save(page);
 check(field(await api('admin',endpoint),'LDAP_BIND_PASSWORD').configured&&await password.inputValue()==='','UI saves password and clears editor');
 await page.getByRole('button',{name:'恢复部署配置 LDAP 查询账号密码',exact:true}).click();
 await save(page);
 check(field(await api('admin',endpoint),'LDAP_BIND_PASSWORD').source!=='saved','UI restores secret deployment fallback');
 await page.getByRole('button',{name:'资料同步',exact:true}).click();
 await page.locator(setting('IDENTITY_SYNC_MODE')).selectOption('preserve');await save(page);
 check(field(await api('admin',endpoint),'IDENTITY_SYNC_MODE').value==='preserve','identity policy persisted');
 await snap(page,'03-sync-desktop',1440,900);
 await page.getByRole('button',{name:'资料补全',exact:true}).click();
 await snap(page,'sso-settings-desktop',1440,900);
 await snap(page,'sso-settings-mobile',393,852);
 await page.setViewportSize({width:1440,height:900});
 const completion=page.locator(setting('SSO_PROFILE_COMPLETION'));
 const verification=page.locator(setting('SSO_EMAIL_VERIFICATION_REQUIRED'));
 check(await completion.inputValue()==='remind'&&!(await verification.isChecked()),'SSO completion defaults to reminder without verification');
 await completion.selectOption('required');await verification.check();await save(page);
 const completionSaved=await api('admin',endpoint);
 check(field(completionSaved,'SSO_PROFILE_COMPLETION').value==='required'&&field(completionSaved,'SSO_EMAIL_VERIFICATION_REQUIRED').value===true,'SSO completion settings persisted through UI');
 await completion.selectOption('remind');await verification.uncheck();await save(page);
 sql("UPDATE users SET external_id='runtime-sso-"+users.student+"',email='' WHERE id='"+users.student+"'");
 const ssoContext=await browser.newContext({viewport:{width:1280,height:800}});
 await ssoContext.addCookies([{name:'smartcourse_session',value:tokens.student,url:origin,httpOnly:true,sameSite:'Lax'}]);
 const ssoPage=await ssoContext.newPage();
 ssoPage.on('pageerror',e=>errors.push(e.message));
 const modal=ssoPage.getByRole('dialog',{name:'补全电子邮箱'});
 await ssoPage.goto(origin);await modal.waitFor();
 async function checkModal(name,width,height){
  await ssoPage.setViewportSize({width,height});
  const layout=await modal.evaluate(dialog=>{
   const visible=Array.from(dialog.querySelectorAll('input,button')).filter(e=>e.getClientRects().length);
   return {fits:dialog.scrollWidth<=dialog.clientWidth+1&&document.documentElement.scrollWidth<=innerWidth+1,
    controls:visible.every(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.height>=40;})};
  });
  check(layout.fits&&layout.controls,name+' modal fits viewport with accessible controls');
  await capture(ssoPage,name);
  const jpg=await ssoPage.screenshot({type:'jpeg',quality:60,animations:'disabled'});
  const thumbnail=await ssoPage.evaluate(async source=>{
   const im=new Image();im.src='data:image/jpeg;base64,'+source;await im.decode();
   const canvas=document.createElement('canvas'),scale=Math.min(1,900/im.width);
   canvas.width=Math.round(im.width*scale);canvas.height=Math.round(im.height*scale);
   canvas.getContext('2d').drawImage(im,0,0,canvas.width,canvas.height);
   return canvas.toDataURL('image/webp',0.7).split(',')[1];
  },jpg.toString('base64'));
  const parts=thumbnail.match(/.{1,3500}/g)||[];
  parts.forEach((part,index)=>console.log('SSO_IMAGE '+name+' '+index+'/'+parts.length+' '+part));
 }
 await checkModal('sso-reminder-desktop',1280,800);
 await checkModal('sso-reminder-mobile',320,720);
 await modal.getByRole('button',{name:'稍后填写'}).click();await modal.waitFor({state:'hidden'});
 await ssoPage.reload();await modal.waitFor();
 check(await modal.getByRole('button',{name:'稍后填写'}).isVisible(),'reminder reappears after reload');
 await api('admin',endpoint,'PATCH',{values:{SSO_PROFILE_COMPLETION:'off'}});
 await ssoPage.reload();await ssoPage.getByRole('heading',{name:'我的教学班',exact:true}).waitFor();
 check(await modal.count()===0,'disabled completion has no modal');
 await api('admin',endpoint,'PATCH',{values:{SSO_PROFILE_COMPLETION:'required'}});
 await ssoPage.reload();await modal.waitFor();
 await checkModal('sso-required-mobile',320,720);
 check(await modal.getByRole('button',{name:'稍后填写'}).count()===0,'required dialog has no dismissal action');
 await ssoPage.keyboard.press('Escape');check(await modal.isVisible(),'required dialog cannot be dismissed with Escape');
 await api('student','/classes','GET',undefined,423);
 await modal.getByLabel('电子邮箱',{exact:true}).fill('runtime-sso@example.test');
 await modal.getByRole('button',{name:'保存邮箱'}).click();await modal.waitFor({state:'hidden'});
 await api('student','/classes');
 check((await api('student','/me')).user.email==='runtime-sso@example.test','saving email unlocks system');
 await ssoPage.reload();await ssoPage.getByRole('heading',{name:'我的教学班',exact:true}).waitFor();
 check(await modal.count()===0,'completed user is not prompted again');
 await api('admin',endpoint,'PATCH',{values:{SSO_PROFILE_COMPLETION:'required',SSO_EMAIL_VERIFICATION_REQUIRED:true}});
 const address='runtime-sso@example.test',otp='12345678';
 const digest=createHash('sha256').update(users.student+':'+address+':'+otp).digest('hex');
 sql("INSERT INTO profile_email_challenges(user_id,email,code_hash,expires_at) VALUES ('"+users.student+"','"+address+"','"+digest+"',now()+interval '10 minutes')");
 await ssoPage.reload();await modal.waitFor();
 await checkModal('sso-verification-desktop',1280,800);
 await checkModal('sso-verification-mobile',320,720);
 await modal.getByLabel('邮箱验证码',{exact:true}).fill(otp);
 await modal.getByRole('button',{name:'保存邮箱'}).click();
 await modal.waitFor({state:'hidden'});
 await ssoPage.getByRole('heading',{name:'我的教学班',exact:true}).waitFor();
 check((await api('student','/me')).profile_completion.email_verified,'valid code received before refresh can be submitted');
 await api('student','/classes');
 await ssoContext.close();
 await api('admin',endpoint,'PATCH',{values:{SSO_PROFILE_COMPLETION:'remind',SSO_EMAIL_VERIFICATION_REQUIRED:false}});
 await tab(page,'外部服务');
 await page.locator(setting('DIFY_CHAT_TIMEOUT_SECONDS')).fill('180');await save(page);
 await page.locator(setting('DIFY_ALLOWED_BASE_URLS')).fill('https://dify.example.edu/v1\nhttp://dify-api:5001/v1');await save(page);
 check(field(await api('admin',endpoint),'DIFY_CHAT_TIMEOUT_SECONDS').value===180,'Dify timeout saved through UI');
 await snap(page,'04-services-desktop',1440,900);
 await tab(page,'AI 策略');
 await page.locator(setting('ASSISTANT_PROMPT_PREFIX')).fill('请优先解释概念。');
 await page.locator(setting('ASSISTANT_MODEL_PRIORITY')).fill('35');await save(page);
 check(field(await api('admin',endpoint),'ASSISTANT_MODEL_PRIORITY').value===35,'AI priority saved through UI');
 await snap(page,'05-ai-policy-desktop',1440,900);
 await tab(page,'任务与并发');
 await page.locator(setting('IMAGE_CONCURRENCY')).fill('3');await save(page);
 await page.locator(setting('IMAGE_CONCURRENCY')).fill('4');
 await page.getByRole('button',{name:'取消修改',exact:true}).click();
 check(await page.locator(setting('IMAGE_CONCURRENCY')).inputValue()==='3','discard restores saved value');
 await page.locator(setting('IMAGE_CONCURRENCY')).fill('0');
 await page.getByRole('button',{name:'保存运行配置',exact:true}).click();
 check(await page.locator(setting('IMAGE_CONCURRENCY')).evaluate(e=>!e.validity.valid),'numeric input range enforced');
 await page.getByRole('button',{name:'取消修改',exact:true}).click();
 await snap(page,'06-workers-desktop',1440,900);
 await page.locator(setting('IMAGE_CONCURRENCY')).fill('4');
 const workersTab=page.getByRole('tab',{name:'任务与并发',exact:true});
 const retentionTab=page.getByRole('tab',{name:'资源保留',exact:true});
 await workersTab.focus();dismissNext=true;await workersTab.press('ArrowRight');
 check(await workersTab.evaluate(e=>document.activeElement===e&&e.getAttribute('aria-selected')==='true'),'cancelled keyboard category navigation retains focus and selection');
 dismissNext=true;await retentionTab.click();
 check(await workersTab.evaluate(e=>document.activeElement===e&&e.getAttribute('aria-selected')==='true'),'cancelled pointer category navigation restores selected focus');
 const runtimeTab=page.getByRole('tab',{name:'运行配置',exact:true});
 await runtimeTab.focus();dismissNext=true;await runtimeTab.press('ArrowDown');
 check(await runtimeTab.evaluate(e=>document.activeElement===e&&e.getAttribute('aria-selected')==='true'),'cancelled management navigation retains focus');
 check(await page.locator(setting('IMAGE_CONCURRENCY')).inputValue()==='4','rejected navigation preserves draft');
 await page.getByRole('button',{name:'取消修改',exact:true}).click();
 await tab(page,'资源保留');
 await page.locator(setting('ASSET_RECYCLE_DAYS')).fill('14');await save(page);
 check(field(await api('admin',endpoint),'ASSET_RECYCLE_DAYS').value===14,'retention policy persisted');
 await snap(page,'07-retention-desktop',1440,900);
 await tab(page,'基础部署');await snap(page,'08-deployment-desktop',1440,900);
 await tab(page,'AI 服务');await page.getByLabel('模型名称',{exact:true}).waitFor();
 const aiInitial=await api('admin','/admin/ai-settings');
 await page.getByLabel('API 密钥',{exact:true}).fill(secret);
 check(await page.getByRole('button',{name:'测试已保存的 AI 配置',exact:true}).isDisabled(),'AI test disabled with unsaved changes');
 await page.getByRole('button',{name:'保存 AI 配置',exact:true}).click();await page.getByText('AI 服务配置已保存。',{exact:true}).waitFor();
 const aiSaved=await api('admin','/admin/ai-settings');check(aiSaved.api_key_configured&&!JSON.stringify(aiSaved).includes(secret),'AI key stored without disclosure');
 await page.getByLabel('清除当前 API 密钥').check();await page.getByRole('button',{name:'保存 AI 配置',exact:true}).click();await page.getByText('AI 服务配置已保存。',{exact:true}).waitFor();
 check(!(await api('admin','/admin/ai-settings')).api_key_configured,'explicit AI key removal');
 await page.getByRole('button',{name:'恢复部署配置',exact:true}).click();await page.getByText('已恢复 AI 服务的部署配置。',{exact:true}).waitFor();
 await capture(page,'09-ai-service-desktop');
 await page.reload();await page.getByRole('button',{name:'系统管理',exact:true}).waitFor();
 await page.getByRole('button',{name:'系统管理',exact:true}).click();await tab(page,'运行配置');
 await page.locator(setting('CAS_URL')).waitFor();
 await snap(page,'10-cas-mobile',393,852);
 await page.getByRole('button',{name:'LDAP 目录认证',exact:true}).click();await snap(page,'11-ldap-mobile',393,852);
 await page.getByRole('button',{name:'资料同步',exact:true}).click();await snap(page,'12-sync-mobile',393,852);
 for(const [name,key] of [['外部服务','13-services'],['AI 策略','14-ai-policy'],['任务与并发','15-workers'],['资源保留','16-retention'],['基础部署','17-deployment']]){
  await tab(page,name);await snap(page,key+'-mobile',393,852);
 }
 await tab(page,'任务与并发');check(await page.locator(setting('IMAGE_CONCURRENCY')).inputValue()==='3','saved settings survive page reload');
 await snap(page,'18-workers-narrow-mobile',320,720);
 await page.locator(setting('IMAGE_CONCURRENCY')).fill('5');
 await page.getByRole('button',{name:'保存运行配置',exact:true}).waitFor({state:'visible'});
 const dirtyBar=page.locator('.runtime-save-bar-dirty');
 check(await dirtyBar.count()===1,'dirty save bar appears only after editing');
 await snap(page,'19-workers-unsaved-mobile',393,852);
 dismissNext=true;await tab(page,'资源保留');
 check(await page.locator(setting('IMAGE_CONCURRENCY')).inputValue()==='5','cancelled category navigation retains edit');
 check(await page.getByLabel('运行配置分类',{exact:true}).inputValue()==='workers','cancelled category selection remains selected');
 await page.getByRole('button',{name:'打开导航'}).click();
 dismissNext=true;await page.getByRole('button',{name:'我的教学班',exact:true}).click();
 check(await page.locator(setting('IMAGE_CONCURRENCY')).inputValue()==='5','cancelled sidebar navigation retains edit');
 await page.locator('.mobile-nav-close').click();
 await tab(page,'资源保留');
 await tab(page,'任务与并发');
 check(await page.locator(setting('IMAGE_CONCURRENCY')).inputValue()==='3','confirmed navigation discards unsaved edits');
 await page.getByRole('button',{name:'恢复部署配置 每个 API 进程的图片处理并发数',exact:true}).click();await save(page);
 check(field(await api('admin',endpoint),'IMAGE_CONCURRENCY').source!=='saved','restore default through UI');
 await tab(page,'AI 服务');await page.getByLabel('模型名称',{exact:true}).waitFor();await capture(page,'20-ai-service-mobile');
 await tab(page,'文件存储');await page.getByRole('heading',{name:'文件存储',exact:true}).waitFor();await capture(page,'21-storage-mobile');
 await page.setViewportSize({width:1440,height:900});await capture(page,'22-storage-desktop');
 check(errors.length===0,'no browser runtime errors');
 console.log('RUNTIME_SETTINGS_CHECKS:'+checks);
}
main().catch(e=>{console.error(e.stack||e);process.exitCode=1;}).finally(async()=>{
 try{await api('admin','/admin/runtime-settings','PATCH',{reset:schema.map(f=>f.key)});}catch(e){console.error(e);}
 await browser?.close();
});
