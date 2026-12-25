'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {createCapture}=require('./visual_capture.cjs');
const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5174';
const db=process.env.DATABASE_URL;
const capture=createCapture('institution-management');
const roles=['admin','teacher','student'];
const users=Object.fromEntries(roles.map(role=>[role,randomUUID()]));
const cookies=Object.fromEntries(roles.map(role=>[role,randomUUID()]));
const classId=randomUUID(),assessmentId=randomUUID(),attemptId=randomUUID();
const suffix=classId.slice(0,8),className='机构教学班 '+suffix,studentName='机构测试学生 '+suffix,localName='local-ui-'+suffix;
const password='Institution-ui-2026!';
const sql=statement=>execFileSync('psql',[db,'-v','ON_ERROR_STOP=1','-Atq'],{input:statement,encoding:'utf8'}).trim();
let browser,checks=0;
function check(condition,message){assert(condition,message);checks++;console.log('[check] '+message);}
async function api(role,path,method='GET',data){
 const response=await fetch(origin+'/api/v1'+path,{method,headers:{cookie:'smartcourse_session='+cookies[role],origin,'content-type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
 const raw=await response.text();assert.equal(response.status,200,method+' '+path+' '+raw);return JSON.parse(raw);
}
async function open(role){
 const context=await browser.newContext({viewport:{width:1440,height:900}});
 if(role)await context.addCookies([{name:'smartcourse_session',value:cookies[role],url:origin,httpOnly:true,sameSite:'Lax'}]);
 const page=await context.newPage(),errors=[];
 page.setDefaultTimeout(25000);page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>void d.accept());
 await page.goto(role?origin:origin+'/login');
 if(role)await page.locator('.shell').waitFor();
 return {page,context,errors};
}
async function tab(page,name){await page.getByRole('tab',{name,exact:true}).click();}
async function searchUser(page,name){
 await page.getByPlaceholder('姓名、账号、学号或院系').fill(name);
 await page.getByRole('button',{name:'查询',exact:true}).click();
 return page.getByRole('row').filter({hasText:name});
}
async function snap(page,name){
 for(const [width,height] of [[1440,900],[390,844]]){
  await page.setViewportSize({width,height});
  if(name==='03-local-login')await page.locator('.landing-login-card').scrollIntoViewIfNeeded();else await page.evaluate(()=>window.scrollTo(0,0));
  await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
  const geometry=await page.evaluate(()=>{
   const visible=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).visibility!=='hidden';};
   const controls=[...document.querySelectorAll('main input,main textarea,main select,main button')].filter(e=>visible(e)&&!e.closest('.table-scroll,.tabs,dialog,.ai-window'));
   return {width:document.documentElement.scrollWidth,viewport:innerWidth,overflow:controls.filter(e=>{const r=e.getBoundingClientRect();return r.left<-2||r.right>innerWidth+2;}).map(e=>e.getAttribute('aria-label')||e.textContent||e.tagName)};
  });
  check(geometry.width<=width+1,name+' fits '+width+'px viewport: '+JSON.stringify(geometry));
  check(geometry.overflow.length===0,name+' form controls remain visible: '+JSON.stringify(geometry.overflow));
  await capture(page,name+'-'+width);
  // Compact viewport images supplement full-page screenshot artifacts for visual review.
  const image=await page.screenshot({type:'jpeg',quality:43,animations:'disabled',scale:'css'});
  const thumbnail=await page.evaluate(async source=>{
   const im=new Image();im.src='data:image/jpeg;base64,'+source;await im.decode();
   const canvas=document.createElement('canvas'),scale=Math.min(1,800/im.width);
   canvas.width=Math.round(im.width*scale);canvas.height=Math.round(im.height*scale);
   canvas.getContext('2d').drawImage(im,0,0,canvas.width,canvas.height);
   return canvas.toDataURL('image/webp',0.55).split(',')[1];
  },image.toString('base64'));
  const parts=thumbnail.match(/.{1,3500}/g)||[];
  parts.forEach((part,index)=>console.log('INSTITUTION_IMAGE '+name+'-'+width+' '+index+'/'+parts.length+' '+part));
 }
 await page.setViewportSize({width:1440,height:900});
}
async function main(){
 assert(db);
 const end=new Date().toISOString().slice(0,10),start=new Date(Date.now()-3*86400000).toISOString().slice(0,10),when=start+'T10:00:00Z';
 sql(roles.map(role=>"INSERT INTO users(id,username,display_name,platform_role,department,student_no) VALUES ('"+users[role]+"','institution-ui-"+role+"-"+suffix+"','"+(role==='student'?studentName:'机构测试 '+role)+"','"+role+"','软件学院','IM"+suffix+"'); INSERT INTO sessions(token,user_id,expires_at) VALUES ('"+cookies[role]+"','"+users[role]+"',now()+interval '1 hour');").join('\n')+
 "INSERT INTO classes(id,owner_id,name,created_at) VALUES ('"+classId+"','"+users.teacher+"','"+className+"','"+when+"');"+
 "INSERT INTO members(class_id,user_id,role,status,joined_at) VALUES ('"+classId+"','"+users.teacher+"','teacher','active','"+when+"'),('"+classId+"','"+users.student+"','student','active','"+when+"');"+
 "INSERT INTO assessments(id,class_id,title,mode,published,config,created_at) VALUES ('"+assessmentId+"','"+classId+"','机构考核','homework',true,jsonb_build_object('closes_at',now()-interval '1 day'),'"+when+"');"+
 "INSERT INTO attempts(id,assessment_id,user_id,status,questions,score,deadline,submitted_at,session_token) VALUES ('"+attemptId+"','"+assessmentId+"','"+users.student+"','graded','[{\"id\":\"q\",\"points\":100}]',86,now()-interval '1 day','"+when+"','institution-ui');");
 browser=await chromium.launch({headless:true});
 const admin=await open('admin'),p=admin.page;
 await p.getByRole('button',{name:'系统管理',exact:true}).click();
 await tab(p,'用户与角色');
 await p.getByRole('button',{name:'新增本地账号',exact:true}).click();
 await p.getByLabel('登录账号',{exact:true}).fill(localName);
 await p.getByLabel('姓名',{exact:true}).fill('本地学生 '+suffix);
 await p.getByLabel('新密码',{exact:true}).fill(password);
 await p.getByLabel('确认新密码',{exact:true}).fill(password);
 await snap(p,'01-local-create');
 await p.getByRole('button',{name:'创建账号',exact:true}).click();
 await p.getByText('本地账号已创建。',{exact:true}).waitFor();
 const row=await searchUser(p,localName);
 await row.getByRole('button',{name:'登录身份',exact:true}).click();
 await p.getByRole('heading',{name:'重置本地密码',exact:true}).waitFor();
 await snap(p,'02-identities');
 await p.getByRole('button',{name:'关闭',exact:true}).click();
 const anon=await open(null),a=anon.page;
 await a.getByLabel('用户名或邮箱',{exact:true}).waitFor({timeout:10000}).catch(async()=>{await a.getByRole('button',{name:'使用本地账号登录',exact:true}).click();});
 await a.getByLabel('用户名或邮箱',{exact:true}).fill(localName);
 await a.getByLabel('密码',{exact:true}).fill(password);
 await snap(a,'03-local-login');
 const loginResponse=a.waitForResponse(r=>r.url().endsWith('/api/v1/auth/local')&&r.request().method()==='POST');
 await a.locator('.landing-login-card form button[type=submit]').click();
 const response=await loginResponse;
 check(response.status()===200,'local account browser login: '+response.status()+' '+(response.status()!==200?await response.text():''));
 await a.locator('.shell').waitFor();
 check(await a.getByRole('button',{name:'系统管理',exact:true}).count()===0,'local student cannot see administrator navigation');
 const record=(await api('admin','/admin/directory?search='+encodeURIComponent(localName))).items.find(u=>u.username==='local:'+localName);
 check(!!record,'created local account appears in directory');
 await row.getByRole('button',{name:'合并账号',exact:true}).click();
 await p.getByLabel('查找保留账号',{exact:true}).fill(studentName);
 const lookup=p.waitForResponse(r=>r.url().includes('/api/v1/admin/directory?')&&r.url().includes('filter=student'));
 await p.getByRole('button',{name:'查找',exact:true}).click();
 const candidates=await lookup;check(candidates.status()===200,'merge account search succeeds');
 check((await candidates.json()).items.some(u=>u.id===users.student),'search finds the retained account');
 await p.getByLabel('保留账号',{exact:true}).selectOption(users.student);
 await p.getByLabel(/确认将 .*合并至/).check();
 await snap(p,'04-merge');
 await p.getByRole('button',{name:'确认合并',exact:true}).click();
 await p.getByText('账号已合并，所有已绑定身份使用保留账号登录。',{exact:true}).waitFor();
 await tab(p,'运行配置');
 await p.getByRole('button',{name:'OAuth 2.0 / OIDC / SAML / 独立 LDAP',exact:true}).click();
 await p.getByRole('button',{name:'添加认证源',exact:true}).click();
 await p.getByLabel('认证源名称',{exact:true}).fill('OIDC UI '+suffix);
 await p.getByLabel('OIDC Issuer',{exact:true}).fill('https://id.example.test/'+suffix);
 await p.getByLabel('客户端 ID',{exact:true}).fill('school');
 await p.getByLabel('客户端密钥',{exact:true}).fill('fixture-only');
 await snap(p,'05-oidc-source');
 await p.getByRole('button',{name:'保存认证源',exact:true}).click();
 const providerRow=p.getByRole('row').filter({hasText:'OIDC UI '+suffix});
 await providerRow.getByRole('button',{name:'编辑',exact:true}).click();
 check(await p.getByLabel('客户端密钥',{exact:true}).inputValue()==='','saved client secret remains hidden');
 await p.getByRole('button',{name:'取消',exact:true}).click();
 await snap(p,'06-identity-list');
 await p.getByRole('button',{name:'添加认证源',exact:true}).click();
 await p.getByLabel('认证协议',{exact:true}).selectOption('oauth2');
 await p.getByLabel('认证源名称',{exact:true}).fill('OAuth UI '+suffix);
 await p.getByLabel('授权端点',{exact:true}).fill('https://oauth.example.test/authorize');
 await p.getByLabel('令牌端点',{exact:true}).fill('https://oauth.example.test/token');
 await p.getByLabel('用户信息端点',{exact:true}).fill('https://oauth.example.test/userinfo');
 await p.getByLabel('客户端 ID',{exact:true}).fill('school');
 await p.getByLabel('客户端密钥',{exact:true}).fill('fixture-only');
 await p.getByLabel('授权范围',{exact:true}).fill('profile');
 await p.getByLabel('稳定用户标识属性',{exact:true}).fill('login');
 await p.getByLabel('用户名属性',{exact:true}).fill('login');
 await p.getByLabel('真实姓名属性',{exact:true}).fill('name');
 await p.getByLabel('邮箱属性',{exact:true}).fill('');
 const oauthDialog=p.getByRole('dialog',{name:'添加认证源'});
 for(const width of [320,1440]){
  await p.setViewportSize({width,height:844});
  check(await oauthDialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1&&Array.from(d.querySelectorAll('input,select,button')).every(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1;})),'OAuth source dialog fits '+width+'px viewport');
  check(await oauthDialog.evaluate(d=>Array.from(d.querySelectorAll('.actions button')).every(e=>{const r=e.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight+1&&r.height>=40;})),'OAuth save and cancel remain visible at '+width+'px');
  const fields=oauthDialog.locator('.federation-editor-fields'),emailField=oauthDialog.getByLabel('邮箱属性',{exact:true});
  await emailField.scrollIntoViewIfNeeded();await emailField.click();await emailField.fill('mail');await emailField.fill('');
  check(await emailField.evaluate(e=>{const r=e.getBoundingClientRect(),f=e.closest('.federation-editor-fields').getBoundingClientRect();return r.top>=f.top-1&&r.bottom<=f.bottom+1&&document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===e;}),'OAuth field mappings remain reachable at '+width+'px');
  await capture(p,'oauth-source-mapping-'+width);
  await fields.evaluate(el=>el.scrollTop=0);
 }
 await snap(p,'oauth-source');
 await p.getByRole('button',{name:'保存认证源',exact:true}).click();
 const oauthRow=p.getByRole('row').filter({hasText:'OAuth UI '+suffix});
 await oauthRow.getByRole('button',{name:'编辑',exact:true}).click();
 check(await p.getByLabel('客户端密钥',{exact:true}).inputValue()==='','OAuth client secret remains hidden');
 check(await p.getByLabel('稳定用户标识属性',{exact:true}).inputValue()==='login','OAuth stable identifier saved');
 check((await p.getByLabel('回调地址',{exact:true}).inputValue()).includes('/api/v1/auth/oauth2/'),'OAuth provider callback has protocol-specific route');
 await p.getByRole('button',{name:'取消',exact:true}).click();
 const teacher=await open('teacher'),t=teacher.page;
 const templateRoute='**/api/v1/course-templates';
 const failTemplateRead=route=>route.request().method()==='GET'?route.abort():route.continue();
 await t.route(templateRoute,failTemplateRead);
 try{
  await t.getByRole('button',{name:'课程模板',exact:true}).click();
  await t.getByRole('button',{name:'重新读取模板',exact:true}).waitFor();
  check(await t.getByRole('alert').filter({hasText:'无法读取课程模板，请检查网络连接后重试。'}).isVisible(),'network failure has a readable template error');
  check(await t.getByRole('button',{name:'创建模板',exact:true}).isDisabled(),'template creation disabled until list is loaded');
  check(!await t.getByText('没有符合条件的模板。',{exact:true}).isVisible(),'模板读取失败不会显示为空列表');
  await snap(t,'07-template-read-error');
 }finally{
  await t.unroute(templateRoute,failTemplateRead);
 }
 const templatesRead=t.waitForResponse(response=>response.request().method()==='GET'&&new URL(response.url()).pathname==='/api/v1/course-templates');
 await t.getByRole('button',{name:'重新读取模板',exact:true}).click();
 check((await templatesRead).ok(),'课程模板重新读取成功');
 await t.getByRole('button',{name:'创建模板',exact:true}).waitFor();

 await t.getByRole('button',{name:'创建模板',exact:true}).click();
 check(!await t.getByRole('alert').filter({hasText:'无法读取课程模板，请检查网络连接后重试。'}).isVisible(),'重试成功后清除读取错误提示');
 check(await t.getByRole('button',{name:'保存模板',exact:true}).isDisabled(),'空模板名称及来源禁用保存');
 await t.getByLabel('模板名称',{exact:true}).fill('标准课程 '+suffix);
 await t.getByLabel('来源教学班',{exact:true}).selectOption(classId);
 await t.getByLabel('说明',{exact:true}).fill('保留教学资源及考核配置');
 await snap(t,'07-template-create');
 await t.getByRole('button',{name:'保存模板',exact:true}).click();
 await t.getByText('课程模板已创建。',{exact:true}).waitFor();
 await t.getByRole('row').filter({hasText:'标准课程 '+suffix}).getByRole('button',{name:'使用模板',exact:true}).click();
 await t.getByLabel('新教学班名称',{exact:true}).fill('复制教学班 '+suffix);
 await snap(t,'08-template-use');
 await t.getByRole('button',{name:'创建新教学班',exact:true}).click();
 await t.getByText('新教学班已创建，考核以草稿状态保存。',{exact:true}).waitFor();
 check(sql("SELECT count(*) FROM classes WHERE owner_id='"+users.teacher+"' AND name='复制教学班 "+suffix+"'")==='1','template instantiates a new class');
 await snap(t,'09-template-list');
 const archiveFilter=t.getByRole('checkbox',{name:'显示已归档模板',exact:true});
 const archiveLabel=t.getByText('显示已归档模板',{exact:true});
 for(const width of [320,390,1440]){
  await t.setViewportSize({width,height:844});
  const geometry=await archiveFilter.evaluate(el=>{
   const label=el.closest('label'),box=el.getBoundingClientRect(),bounds=label.getBoundingClientRect();
   const range=document.createRange();
   range.setStartAfter(el);range.setEnd(label,label.childNodes.length);
   const text=Array.from(range.getClientRects()).filter(r=>r.width>0&&r.height>0);
   return {boxWidth:box.width,boxHeight:box.height,labelHeight:bounds.height,textLines:text.length,textFits:text.every(r=>r.left>=box.right-1&&r.right<=bounds.right+1&&r.top>=bounds.top-1&&r.bottom<=bounds.bottom+1),pageFits:document.documentElement.scrollWidth<=innerWidth+1};
  });
  check(geometry.boxWidth>=14&&geometry.boxWidth<=24&&geometry.boxHeight>=14&&geometry.boxHeight<=24&&Math.abs(geometry.boxWidth-geometry.boxHeight)<=2&&geometry.labelHeight>=44&&geometry.textLines===1&&geometry.textFits&&geometry.pageFits,'template archive filter layout '+width+'px: '+JSON.stringify(geometry));
  await archiveLabel.click();
  check(await archiveFilter.isChecked(),'archive filter label checks at '+width+'px');
  await archiveLabel.click();
  check(!await archiveFilter.isChecked(),'archive filter label unchecks at '+width+'px');
 }
 const templateRow=t.getByRole('row').filter({hasText:'标准课程 '+suffix});
 await templateRow.getByRole('button',{name:'归档',exact:true}).click();
 await templateRow.waitFor({state:'detached'});
 await archiveFilter.check();
 await templateRow.getByRole('button',{name:'恢复',exact:true}).waitFor();
 check(await templateRow.getByRole('button',{name:'使用模板',exact:true}).isDisabled(),'归档模板不能创建教学班');
 await templateRow.getByRole('button',{name:'恢复',exact:true}).click();
 await templateRow.getByRole('button',{name:'归档',exact:true}).waitFor();
 await archiveFilter.uncheck();
 check(await templateRow.isVisible()&&await templateRow.getByRole('button',{name:'使用模板',exact:true}).isEnabled(),'恢复后的模板在默认筛选中可用');
 await templateRow.getByRole('button',{name:'归档',exact:true}).click();
 await templateRow.waitFor({state:'detached'});
 await archiveFilter.check();
 await templateRow.getByRole('button',{name:'永久删除',exact:true}).waitFor();
 await snap(t,'09b-template-archived');
 await templateRow.getByRole('button',{name:'永久删除',exact:true}).click();
 await t.getByText('课程模板已删除。',{exact:true}).waitFor();
 await templateRow.waitFor({state:'detached'});
 check(sql("SELECT count(*) FROM classes WHERE owner_id='"+users.teacher+"' AND name='复制教学班 "+suffix+"'")==='1','deleting archived template retains the instantiated class');
 await tab(p,'教学报表');
 await p.getByRole('button',{name:'生成自定义报表',exact:true}).click();
 await p.getByLabel('名称',{exact:true}).fill('教学报告 '+suffix);
 await p.getByLabel('开始日期',{exact:true}).fill(start);
 await p.getByLabel('结束日期（不含当天）',{exact:true}).fill(end);
 await p.getByLabel('统计时区',{exact:true}).fill('UTC');
 await p.getByLabel('搜索教学班',{exact:true}).fill(className);
 await p.getByRole('button',{name:'搜索',exact:true}).click();
 await p.getByLabel('统计范围',{exact:true}).selectOption(classId);
 await p.getByLabel('搜索教学班',{exact:true}).fill('no-matching-class-'+suffix);
 await p.getByRole('button',{name:'搜索',exact:true}).click();
 await p.getByText('没有符合搜索条件的教学班。',{exact:true}).waitFor();
 check(await p.getByLabel('统计范围',{exact:true}).inputValue()===classId,'report retains the selected class when subsequent search has no matches');
 check(await p.getByLabel('统计范围',{exact:true}).getByRole('option',{name:className,exact:true}).count()===1,'selected report class remains visible');
 await snap(p,'10-report-create');
 const reportDetailRoute='**/api/v1/admin/reports/*';
 let detailFailures=0;
 const rejectReportDetail=async route=>{if(route.request().method()==='GET'&&detailFailures++===0)await route.fulfill({status:503,json:{error:'报表详情暂不可用'}});else await route.continue();};
 await p.route(reportDetailRoute,rejectReportDetail);
 await p.getByRole('button',{name:'生成报表',exact:true}).click();
 await p.getByText('报表已生成，可重新查看详情。',{exact:true}).waitFor();
 check(await p.getByRole('button',{name:'生成报表',exact:true}).count()===0,'created report dialog closes even when its detail request fails');
 await p.unroute(reportDetailRoute,rejectReportDetail);
 await p.getByRole('button',{name:'查看新生成的报表',exact:true}).click();
 await p.getByRole('button',{name:'返回报表列表',exact:true}).waitFor();
 await snap(p,'11-report-overview');
 await tab(p,'考核与成绩');
 await p.getByRole('region',{name:'各项考核统计',exact:true}).waitFor();
 check(await p.getByRole('region',{name:'各项考核统计',exact:true}).getByText('机构考核',{exact:true}).count()===1,'assessment appears in generated report');
 await snap(p,'12-report-assessment');
 await tab(p,'AI 助教');
 await snap(p,'13-report-ai');
 const download=p.waitForEvent('download');
 await p.getByRole('button',{name:'导出完整报表 JSON',exact:true}).click();
 check((await download).suggestedFilename().endsWith('.json'),'complete report download works');
 const monitorId=randomUUID(),monitorToken=randomUUID(),monitorName='scope-ui-'+suffix,examId=randomUUID(),examAttempt=randomUUID();
 users.monitor=monitorId;cookies.monitor=monitorToken;
 sql("INSERT INTO users(id,username,display_name,platform_role) VALUES ('"+monitorId+"','"+monitorName+"','授权监考员','student');"+
  "INSERT INTO sessions(token,user_id,expires_at) VALUES ('"+monitorToken+"','"+monitorId+"',now()+interval '1 hour');"+
  "INSERT INTO assessments(id,class_id,title,mode,published,config) VALUES ('"+examId+"','"+classId+"','授权考试','exam',true,'{}');"+
  "INSERT INTO attempts(id,assessment_id,user_id,status,questions,score,deadline,submitted_at,session_token) VALUES ('"+examAttempt+"','"+examId+"','"+users.student+"','graded','[{\"id\":\"q\",\"points\":100}]',86,now()-interval '1 day',now(),'scope-test');");
 await tab(p,'角色与权限');
 await p.getByRole('button',{name:'新建角色',exact:true}).click();
 await p.getByLabel('角色名称',{exact:true}).fill('监考测试 '+suffix);
 await p.getByLabel(/监考：查看考试状态与异常事件/).check();
 await snap(p,'14-role-editor');
 await p.getByRole('button',{name:'保存角色',exact:true}).click();
 await p.getByText('角色已保存。',{exact:true}).waitFor();
 const catalog=await api('admin','/admin/roles');
 const customRole=catalog.roles.find(r=>r.name==='监考测试 '+suffix);
 check(!!customRole,'custom role created through browser');
 await p.getByLabel('用户账号',{exact:true}).fill(monitorName);
 await p.getByLabel('角色',{exact:true}).selectOption(customRole.id);
 await p.getByLabel('管理范围',{exact:true}).selectOption('class');
 await p.getByLabel('搜索教学班',{exact:true}).fill(className);
 await p.getByLabel('教学班',{exact:true}).selectOption(classId);
 await p.getByRole('button',{name:'确认授权',exact:true}).click();
 await p.getByText('授权已保存。',{exact:true}).waitFor();
 await snap(p,'14-role-permissions');
 const monitor=await open('monitor'),m=monitor.page;
 await m.getByRole('button',{name:new RegExp(className)}).click();
 await m.getByRole('heading',{name:'考试监考',exact:true}).waitFor();
 await m.getByText('授权考试',{exact:true}).waitFor();
 check(await m.getByRole('tab',{name:'考核管理',exact:true}).count()===0,'proctor has no assessment or grading interface');
 check(await m.getByRole('tab',{name:'成绩册',exact:true}).count()===0,'proctor has no gradebook');
 check(await m.getByRole('button',{name:'重置作答会话',exact:true}).count()===0,'read-only proctor cannot reset sessions');
 await snap(m,'15-proctor');
 await p.getByLabel('搜索授权记录',{exact:true}).fill(monitorName);
 await p.getByRole('row').filter({hasText:monitorName}).getByRole('button',{name:'撤销',exact:true}).click();
 await p.getByText('授权已撤销。',{exact:true}).waitFor();
 await m.getByRole('heading',{name:'考试监考',exact:true}).waitFor({state:'hidden',timeout:35000});
 check(await m.getByRole('tab',{name:'监考',exact:true}).count()===0,'revocation closes the active classroom without reloading');
 check(!(await api('monitor','/classes')).items.some(c=>c.id===classId),'revocation removes class from current user directory');
 check(monitor.errors.length===0,'no runtime errors in delegated classroom');
 await monitor.context.close();
 for(const c of [admin,teacher,anon]){check(c.errors.length===0,'no browser runtime errors: '+c.errors.join(';'));await c.context.close();}
 console.log('INSTITUTION_MANAGEMENT_CHECKS:'+checks);
}
main().catch(error=>{console.error(error.stack||error);process.exitCode=1;}).finally(async()=>{await browser?.close();});
