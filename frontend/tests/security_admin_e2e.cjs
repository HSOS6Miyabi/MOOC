'use strict';
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {chromium} = require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE || 'playwright');
const {createCapture} = require('./visual_capture.cjs');
const origin = process.env.SMARTCOURSE_UI_ORIGIN || 'http://localhost:5174';
const db = process.env.DATABASE_URL;
const capture = createCapture('security-administration');
const admin = randomUUID(), teacher = randomUUID(), token = randomUUID(), device = randomUUID();
const username = 'security-' + teacher;
const sql = s => execFileSync('psql', [db, '-v', 'ON_ERROR_STOP=1', '-Atq', '-c', s], {encoding:'utf8'}).trim();
async function api(path, method='GET', data) {
 const res = await fetch(origin + '/api/v1' + path, {method,headers:{cookie:'smartcourse_session='+token,origin,'content-type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
 const value = await res.json();
 assert.equal(res.status,200,method+' '+path+' '+JSON.stringify(value));
 return value;
}
async function main(){
 assert(db);
 sql("INSERT INTO users(id,username,display_name,platform_role) VALUES ('"+admin+"','security-"+admin+"','安全管理测试员','admin'),('"+teacher+"','"+username+"','安全测试教师','teacher'); INSERT INTO sessions(token,user_id,expires_at) VALUES ('"+token+"','"+admin+"',now()+interval '1 day'),('"+device+"','"+teacher+"',now()+interval '1 day');");
 const endpoint='/admin/security/policy';
 let original, browser;
 try{
  original=await api(endpoint);
  browser=await chromium.launch({headless:true});
  const context=await browser.newContext({viewport:{width:1440,height:900}});
  await context.addCookies([{name:'smartcourse_session',value:token,url:origin,httpOnly:true,sameSite:'Lax'}]);
  const page=await context.newPage(); page.setDefaultTimeout(25000);
  const errors=[]; page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',d=>void d.accept());
  await page.goto(origin);
  await page.getByRole('button',{name:'系统管理',exact:true}).click();
  await page.getByRole('tab',{name:'安全管理',exact:true}).click();
  const limit=page.getByLabel('每个账号的尝试次数',{exact:true});
  await limit.waitFor();
  const next=original.login_account_limit===25?26:25;
  await limit.fill(String(next));
  await page.getByRole('button',{name:'保存安全策略',exact:true}).click();
  await page.getByText('安全策略已保存。',{exact:true}).waitFor();
  assert.equal((await api(endpoint)).login_account_limit,next);
  await capture(page,'01-policy-desktop');
  await page.setViewportSize({width:390,height:844});
  await page.getByLabel('安全管理分类',{exact:true}).waitFor();
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'mobile page fits viewport');
  await capture(page,'02-policy-mobile');
  await page.setViewportSize({width:1440,height:900});
  await page.getByRole('tab',{name:'用户与角色',exact:true}).click();
  await page.getByLabel('搜索',{exact:true}).fill(username);
  await page.getByRole('button',{name:'查询',exact:true}).click();
  const select=page.getByLabel('安全测试教师的角色',{exact:true});
  await select.waitFor();
  await select.selectOption('admin');
  const dialog=page.getByRole('dialog',{name:'确认角色变更'});
  await dialog.waitFor();
  assert(await dialog.getByRole('button',{name:'确认角色变更',exact:true}).isDisabled());
  await dialog.getByLabel('输入目标账号以确认',{exact:true}).fill(username);
  await capture(page,'03-role-confirmation');
  await dialog.getByRole('button',{name:'确认角色变更',exact:true}).click();
  await page.getByText('安全测试教师 的角色已更新。',{exact:true}).waitFor();
  assert.equal(sql("SELECT platform_role FROM users WHERE id='"+teacher+"'"),'admin');
  await select.selectOption('teacher');
  await dialog.getByLabel('输入目标账号以确认',{exact:true}).fill(username);
  await dialog.getByRole('button',{name:'确认角色变更',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[aria-label="安全测试教师的角色"]')?.value==='teacher');
  await page.getByRole('button',{name:'停用账号',exact:true}).click();
  await page.getByText('账号已停用。',{exact:true}).waitFor();
  assert.equal(sql("SELECT enabled FROM users WHERE id='"+teacher+"'"),'f');
  assert.equal(sql("SELECT count(*) FROM sessions WHERE token='"+device+"'"),'0');
  await page.getByRole('button',{name:'启用账号',exact:true}).click();
  await page.getByText('账号已启用。',{exact:true}).waitFor();
  await page.getByRole('tab',{name:'安全管理',exact:true}).click();
  for(const label of ['设备会话','API 令牌','登录日志','异常告警']){
   await page.getByRole('tab',{name:label,exact:true}).click();
   const query=page.getByRole('button',{name:'查询',exact:true});
   await query.waitFor();
   await page.waitForFunction(()=>Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='查询'&&!b.disabled));
   await capture(page,'records-'+label);
  }
  assert.deepEqual(errors,[]);
  console.log('PASS security administration UI regression');
 }finally{
  if(original){const previous=await api(endpoint);await api(endpoint,'PATCH',{previous,policy:original});}
  if(browser)await browser.close();
  sql("DELETE FROM sessions WHERE user_id IN ('"+admin+"','"+teacher+"'); DELETE FROM audit_log WHERE actor_id IN ('"+admin+"','"+teacher+"'); UPDATE system_settings SET updated_by=NULL WHERE updated_by IN ('"+admin+"','"+teacher+"'); DELETE FROM users WHERE id IN ('"+admin+"','"+teacher+"');");
 }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
