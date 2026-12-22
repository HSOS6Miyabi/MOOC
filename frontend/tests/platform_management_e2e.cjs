'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {readFileSync}=require('node:fs');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {createCapture}=require('./visual_capture.cjs');
const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5174';
const db=process.env.DATABASE_URL;
const capture=createCapture('platform-management');
const roles=['admin','teacher','student'];
const users=Object.fromEntries(roles.map(role=>[role,randomUUID()]));
const cookies=Object.fromEntries(roles.map(role=>[role,randomUUID()]));
const classId=randomUUID(),assessmentId=randomUUID(),attemptId=randomUUID(),layoutClassId=randomUUID();
const fileId=randomUUID(),fileCollection=randomUUID(),fileItem=randomUUID(),taskId=randomUUID();
const suffix=classId.slice(0,8),jobIds=Array.from({length:21},()=>suffix+randomUUID().slice(8));
const className='平台管理测试 '+suffix,layoutClassName='课程卡片布局 '+suffix,studentName='成绩测试学生 '+suffix,providerName='教学模型 '+suffix;
const sql=statement=>execFileSync('psql',[db,'-v','ON_ERROR_STOP=1','-Atq'],{input:statement,encoding:'utf8'}).trim();
let browser,providerId,checks=0;
function check(condition,message){assert(condition,message);checks++;console.log('[check] '+message);}
async function api(role,path,method='GET',data){
 const response=await fetch(origin+'/api/v1'+path,{method,headers:{cookie:'smartcourse_session='+cookies[role],origin,'content-type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
 const body=await response.json();
 assert.equal(response.status,200,method+' '+path+' '+JSON.stringify(body));
 return body;
}
async function open(role){
 const context=await browser.newContext({viewport:{width:1440,height:900}});
 await context.addCookies([{name:'smartcourse_session',value:cookies[role],url:origin,httpOnly:true,sameSite:'Lax'}]);
 const page=await context.newPage();
 page.setDefaultTimeout(25000);
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('dialog',dialog=>void dialog.accept());
 await page.goto(origin);
 await page.locator('.shell').waitFor();
 return {page,context,errors};
}
async function tab(page,name){await page.getByRole('tab',{name,exact:true}).click();}
async function checkScheduledRefresh(p,refreshTasks,scheduledRow,sample){
 const schedulePath='**/api/v1/admin/scheduled-tasks';
 const routes=[],arrivals=[];
 const firstReady=new Promise(resolve=>arrivals.push(resolve));
 const replacementReady=new Promise(resolve=>arrivals.push(resolve));
 const holdScheduleRequest=route=>new Promise(done=>{
  const held={route,done,handled:false};
  routes.push(held);arrivals[routes.length-1]?.(held);
 });
 async function respond(held,json,aborted=false){
  if(held.handled)return;
  held.handled=true;
  try{await held.route.fulfill({json});}
  catch(error){if(!aborted)throw error;}
  finally{held.done();}
 }
 const capture=await p.evaluateHandle(()=>{
  const type='smartcourse-site-updated';
  const event=()=>new CustomEvent(type,{detail:{topic:'admin_scheduler'}});
  const deliver=window.dispatchEvent;
  let deferred=0,replayed=0;
  const hold=function(e){
   if(e.type!==type||e.detail?.topic!=='admin_scheduler')return deliver.call(this,e);
   deferred++;return true;
  };
  // Defer only the dispatch for this topic during the unchanged-data scenario.
  // The stream and all other topics remain live; release reconciles pending changes.
  window.dispatchEvent=hold;
  return {
   pending:()=>deferred,
   bufferFixtureBurst:()=>{
    const before=deferred;
    window.dispatchEvent(event());window.dispatchEvent(event());
    return deferred-before;
   },
   replayOnce:()=>{
    if(!deferred||replayed)return replayed;
    deferred=0;replayed++;
    deliver.call(window,event());
    return replayed;
   },
   release:()=>{
    if(window.dispatchEvent===hold)window.dispatchEvent=deliver;
    if(deferred)deliver.call(window,event());
   },
  };
 });
 const responseWith=enabled=>({...sample,items:sample.items.map(t=>
  t.task_key==='storage_snapshot'?{...t,enabled}:t)});
 try{
  await p.route(schedulePath,holdScheduleRequest);
  const firstRequest=p.waitForRequest(schedulePath);
  await refreshTasks.click();
  const [started,previous]=await Promise.all([firstRequest,firstReady]);
  await refreshTasks.click();
  await p.waitForTimeout(5250);
  const deferred=await capture.evaluate(state=>state.pending());
  check(routes.length===1,'manual refresh and idle time share the pending schedule request (requests='+
   routes.length+', deferred scheduling notifications='+deferred+')');

  const buffered=await capture.evaluate(state=>state.bufferFixtureBurst());
  check(buffered===2&&routes.length===1,'two explicit scheduling inputs are buffered without starting more requests (events='+
   buffered+', requests='+routes.length+')');
  const nextRequest=p.waitForRequest(schedulePath);
  const cancelled=p.waitForEvent('requestfailed',{predicate:request=>request===started});
  check(await capture.evaluate(state=>state.replayOnce())===1,'the burst of scheduler invalidations is replayed once');
  const [replacement,interrupted]=await Promise.all([replacementReady,cancelled,nextRequest]);
  check(interrupted.failure()?.errorText?.includes('ABORTED')&&routes.length===2,
   'scheduler invalidation cancels the first request and starts exactly one replacement (requests='+routes.length+
   ', cancellation='+JSON.stringify(interrupted.failure())+')');
  await refreshTasks.click();
  check(routes.length===2,'manual refresh also shares the in-flight replacement (requests='+routes.length+')');
  const response=p.waitForResponse(r=>r.request()===replacement.route.request());
  await respond(replacement,responseWith(false));await response;
  const updated=scheduledRow.getByRole('button',{name:'恢复',exact:true});
  await updated.waitFor();
  await respond(previous,responseWith(true),true);
  check(await updated.isVisible()&&await scheduledRow.getByRole('button',{name:'暂停',exact:true}).count()===0&&routes.length===2,
   'the abandoned response never overwrites the replacement and no additional refresh is issued');
 }finally{
  await Promise.allSettled(routes.filter(held=>!held.handled).map(async held=>{
   held.handled=true;
   try{await held.route.abort();}
   finally{held.done();}
  }));
  await p.unroute(schedulePath,holdScheduleRequest);
  await capture.evaluate(state=>state.release());
  await capture.dispose();
 }
 await refreshTasks.click();
 const source=sample.items.find(t=>t.task_key==='storage_snapshot');
 await scheduledRow.getByRole('button',{name:source.enabled?'暂停':'恢复',exact:true}).waitFor();
}

async function checkDiscussionPagination(page){
 const prefix='讨论分页 '+suffix+' ';
 const path='/api/v1/classes/'+classId+'/comments';
 const oldestId=randomUUID();
 sql("INSERT INTO comments(id,class_id,author_id,target_kind,body,created_at) VALUES ('"+oldestId+"','"+classId+"','"+users.teacher+"','class','"+prefix+"001',now()-interval '2 hours');"+
  "INSERT INTO comments(id,class_id,author_id,target_kind,body,created_at) SELECT gen_random_uuid(),'"+classId+"','"+users.teacher+"','class','"+prefix+"'||lpad(n::text,3,'0'),now()-interval '2 hours'+n*interval '1 second' FROM generate_series(2,105) n");
 const article=text=>page.locator('article.comment').filter({has:page.getByText(text,{exact:true})});
 try{
  const initialRead=url=>url.pathname===path&&!url.searchParams.has('before_id')&&!url.searchParams.has('comment_id');
  const failInitial=route=>route.fulfill({status:503,json:{error:'首次讨论读取暂时不可用'}});
  await page.route(initialRead,failInitial);
  await tab(page,'自由讨论');
  await page.getByRole('alert').filter({hasText:'首次讨论读取暂时不可用'}).waitFor();
  await page.getByLabel('讨论内容',{exact:true}).fill(prefix+'draft');
  check(await page.getByRole('button',{name:'发布讨论',exact:true}).isDisabled(),'initial read failure preserves the draft and prevents an incomplete discussion state');
  await page.unroute(initialRead,failInitial);
  await page.getByRole('button',{name:'重新加载讨论',exact:true}).click();
  await article(prefix+'105').waitFor();
  check(await page.locator('article.comment').count()===100&&await article(prefix+'001').count()===0,'a large discussion initially shows the newest 100 comments');
  const posted=prefix+'new',concurrent=prefix+'concurrent';
  await api('student','/classes/'+classId+'/comments','POST',{target_kind:'class',body:concurrent});
  await page.getByLabel('讨论内容',{exact:true}).fill(posted);
  await page.getByRole('button',{name:'发布讨论',exact:true}).click();
  await article(posted).waitFor();
  await article(concurrent).waitFor();
  await page.getByRole('button',{name:'查看新评论',exact:true}).click();
  check(await page.locator('article.comment').count()===102,'posting refreshes concurrent comments and retains the current page');
  await page.route(url=>url.pathname===path&&url.searchParams.has('before_id'),route=>route.fulfill({status:503,json:{error:'分页暂时不可用'}}),{times:1});
  await page.getByRole('button',{name:'加载更早的讨论',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'分页暂时不可用'}).waitFor();
  check(await article(posted).count()===1,'a failed older page preserves the current comments');
  const another=prefix+'another';
  await page.getByLabel('讨论内容',{exact:true}).fill(another);
  await page.getByRole('button',{name:'发布讨论',exact:true}).click();
  await article(another).waitFor();
  await page.getByRole('button',{name:'重新加载讨论',exact:true}).waitFor();
  check(await page.getByRole('alert').filter({hasText:'分页暂时不可用'}).count()===1,'publishing does not discard a failed older-page request');
  await page.getByRole('button',{name:'重新加载讨论',exact:true}).click();
  const oldest=article(prefix+'001');
  await oldest.waitFor();
  check(await page.locator('article.comment').count()===108&&await page.getByRole('button',{name:'加载更早的讨论',exact:true}).count()===0,'retry loads the remaining comments without duplicates');
  const edited='x'.repeat(100);
  await oldest.getByRole('button',{name:'编辑',exact:true}).click();
  await page.getByLabel('编辑评论内容',{exact:true}).fill(edited);
  await page.route(url=>url.pathname===path&&url.searchParams.get('comment_id')===oldestId,route=>route.fulfill({status:503,json:{error:'评论刷新暂时不可用'}}),{times:1});
  await page.getByRole('button',{name:'保存修改',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'评论刷新暂时不可用'}).waitFor();
  check(await page.getByLabel('编辑评论内容',{exact:true}).count()===0&&await page.locator('article.comment').count()===108,'confirmed editing preserves pages when the individual refresh fails');
  await page.getByRole('button',{name:'刷新最新讨论',exact:true}).click();
  await page.getByRole('button',{name:'重新加载讨论',exact:true}).waitFor();
  check(await page.getByRole('alert').filter({hasText:'评论刷新暂时不可用'}).count()===1,'refreshing the latest page preserves an unrelated failed comment refresh');
  await page.getByRole('button',{name:'重新加载讨论',exact:true}).click();
  const changed=article(edited);
  await changed.waitFor();
  check(await page.locator('article.comment').count()===108&&await article(posted).count()===1,'refreshing an edited comment retains the loaded discussion');
  await changed.getByRole('button',{name:'删除',exact:true}).click();
  const deleted=article('此评论已删除');
  await deleted.waitFor();
  check(await page.locator('article.comment').count()===108,'deleting an older comment retains loaded pages');
  await deleted.getByRole('button',{name:'恢复',exact:true}).click();
  await changed.waitFor();
  await changed.getByRole('button',{name:'回复',exact:true}).click();
  const reply=prefix+'reply';
  await page.getByLabel('讨论内容',{exact:true}).fill(reply);
  await page.getByRole('button',{name:'发布讨论',exact:true}).click();
  await article(reply).waitFor();
  await page.reload();
  await article(reply).waitFor();
  check(await article(edited).count()===0&&(await article(reply).locator('.comment-quote').innerText()).includes(edited),'reply quotes its parent when the parent is outside the current page');
  await page.setViewportSize({width:320,height:720});
  const quote=article(reply).locator('.comment-quote');
  await quote.scrollIntoViewIfNeeded();
  check(await quote.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&document.documentElement.scrollWidth<=innerWidth+1),'long unbroken reply quotes fit a 320px viewport');
 }finally{
  await page.setViewportSize({width:1440,height:900});
  sql("DELETE FROM comments WHERE class_id='"+classId+"'");
 }
}

async function checkLateInboxResponses(page){
 const home=page.locator('#workspace-navigation .nav:has(.site-nav-title)');
 const inbox=page.getByRole('button',{name:'消息中心',exact:true});
 for(const poll of [false,true]){
  if(poll)await home.click();
  const matches=url=>url.pathname==='/api/v1/notifications'&&(poll?url.searchParams.has('count_only'):!url.searchParams.has('count_only'));
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  await page.route(matches,async route=>{
   await gate;
   await route.fulfill({json:{items:[],more:false,unread:73}}).catch(()=>{});
  },{times:1});
  try{
   const pending=page.waitForRequest(request=>matches(new URL(request.url())));
   if(poll)await page.reload();
   else await page.getByRole('button',{name:'刷新',exact:true}).click();
   const request=await pending;
   const cancelled=page.waitForEvent('requestfailed',failed=>failed===request);
   if(!poll)await home.click();
   await inbox.click();
   await page.getByText('未读消息 0 条',{exact:true}).waitFor();
   release();await cancelled;
   check(!await page.locator('.nav-unread').count(),poll?'an earlier badge poll cannot replace the current count':'leaving the inbox cancels a pending refresh');
  }finally{release();}
 }
}
async function snap(page,name){
 for(const [width,height] of [[1440,900],[390,844]]){
  await page.setViewportSize({width,height});
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
  const geometry=await page.evaluate(()=>{
   const visible=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).visibility!=='hidden';};
   const controls=[...document.querySelectorAll('main input,main textarea,main select,main button')].filter(e=>visible(e)&&!e.closest('.table-scroll,.tabs,dialog,.ai-window'));
   return {width:document.documentElement.scrollWidth,viewport:innerWidth,overflow:controls.filter(e=>{const r=e.getBoundingClientRect();return r.left<-2||r.right>innerWidth+2;}).map(e=>e.getAttribute('aria-label')||e.textContent||e.tagName)};
  });
  check(geometry.width<=width+1,name+' fits '+width+'px viewport: '+JSON.stringify(geometry));
  check(geometry.overflow.length===0,name+' form controls remain visible: '+JSON.stringify(geometry.overflow));
  if(width===390){
   const heading=page.locator('.page-heading:has(.classroom-owner) h1').first();
   if(await heading.isVisible()){
    const bounds=await heading.boundingBox();
    check(bounds&&bounds.width>=width*0.75,name+' classroom title has sufficient width on mobile');
   }
  }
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
  parts.forEach((part,index)=>console.log('PLATFORM_IMAGE '+name+'-'+width+' '+index+'/'+parts.length+' '+part));
 }
 await page.setViewportSize({width:1440,height:900});
}
async function checkDelegatedScheduling(){
 const name='Queue operations '+suffix;
 const permissions=['system.jobs.read'];
 const role=await api('admin','/admin/roles','POST',{name,permissions});
 try{
  await api('admin','/admin/role-assignments','POST',{username:'pm-ui-student-'+suffix,role_id:role.id,scope_kind:'global'});
  for(const canWrite of [false,true]){
   if(canWrite)await api('admin','/admin/roles','POST',{id:role.id,name,permissions:[...permissions,'system.jobs.write']});
   const {page,context,errors}=await open('student');
   try{
    await page.getByRole('button',{name:'系统管理',exact:true}).click();
    await tab(page,'后台任务');
    const queue=page.getByRole('region',{name:'后台任务监控表'});
    await queue.getByRole('button',{name:'详情',exact:true}).first().waitFor();
    check(await page.getByRole('button',{name:'批量修改优先级'}).count()===(canWrite?1:0),'delegated queue actions follow write permission');
    await tab(page,'定时任务管理');
    const row=page.getByRole('region',{name:'系统定时任务'}).getByRole('row').filter({hasText:'存储容量统计'});
    await row.getByRole('button',{name:'执行历史'}).click();
    await page.getByRole('dialog',{name:'执行历史'}).getByRole('button',{name:'关闭'}).click();
    check(await row.getByRole('button',{name:'执行间隔'}).count()===(canWrite?1:0),'delegated schedule history and settings follow permissions');
    await page.setViewportSize({width:390,height:720});
    const selector=page.getByLabel('授权管理页面',{exact:true});
    check(await selector.isVisible(),'delegated management has a compact mobile navigation');
    await selector.selectOption('jobs');
    await queue.getByRole('button',{name:'详情',exact:true}).first().waitFor();
    if(canWrite){
     const batch=page.locator('.admin-job-batch-toolbar');
     const select=await batch.getByRole('button',{name:'选择本页'}).boundingBox();
     const clear=await batch.getByRole('button',{name:'取消选择'}).boundingBox();
     const priority=await batch.getByLabel('批量优先级',{exact:true}).boundingBox();
     const apply=await batch.getByRole('button',{name:'批量修改优先级'}).boundingBox();
     check(select&&clear&&priority&&apply&&Math.abs(select.x-clear.x)<=1&&Math.abs(select.width-clear.width)<=1&&Math.abs(priority.y+priority.height-apply.y-apply.height)<=1,'delegated mobile batch selection and priority controls align');
    }
    await selector.selectOption('scheduler');
    await row.getByRole('button',{name:'执行历史'}).waitFor();
    await capture(page,'delegated-navigation-'+String(canWrite));
    check(errors.length===0,'delegated job management runs without browser errors');
   }finally{await context.close();}
  }
 }finally{await api('admin','/admin/roles/'+role.id,'DELETE');}
}


async function checkDelegatedConfiguration(){
 const name='Read-only configuration '+suffix;
 const permissions=['system.security.read','system.runtime.read','system.storage.read','system.ai.settings.read','system.ai.read','system.smtp.read','system.reports.read'];
 const role=await api('admin','/admin/roles','POST',{name,permissions});
 try{
  await api('admin','/admin/role-assignments','POST',{username:'pm-ui-teacher-'+suffix,role_id:role.id,scope_kind:'global'});
  const {page,context,errors}=await open('teacher');
  try{
   await page.getByRole('button',{name:'系统管理',exact:true}).click();
   const report=await api('admin','/admin/reports','POST',{name:'授权报表 '+suffix,period:'custom',starts_on:'2026-01-01',ends_on:'2026-01-02',time_zone:'Asia/Shanghai',class_id:classId});
   try{for(const [id,label,heading,forbidden] of [
    ['security','安全配置','登录与会话','保存策略'],
    ['runtime','运行配置','公开访问地址','保存运行配置'],
    ['ai','AI 服务','默认 AI 服务','保存 AI 服务配置'],
    ['smtp','邮件服务','SMTP 邮件服务','保存 SMTP 配置'],
    ['storage','存储配置','文件存储','添加 S3 存储'],
    ['ai-management','AI 模型与用量','模型服务','添加模型服务'],
    ['reports','教学报表','历史报表','生成自定义报表']
   ]){
    await page.setViewportSize({width:1440,height:900});
    await tab(page,label);
    await page.getByRole('heading',{name:heading,exact:true}).waitFor();
    check(await page.getByRole('button',{name:forbidden,exact:true}).count()===0,label+' hides modification actions');
    check(await page.locator('main pre').count()===0,label+' uses a readable configuration view');
    if(id==='security')check(await page.getByText('单个文件最大大小（MiB）',{exact:true}).isVisible(),'security policy displays upload limit');
    if(id==='smtp'){
     await page.getByText('smtps://smtp.example.test:465',{exact:true}).waitFor();
     check(!(await page.locator('main').innerText()).includes('fixture-only'),'SMTP secret remains concealed');
    }
    if(id==='storage')await page.getByRole('region',{name:'存储提供商',exact:true}).getByRole('cell',{name:'内置本地存储',exact:false}).waitFor();
    if(id==='ai-management'){
     await page.getByRole('region',{name:'模型服务列表'}).getByText(providerName,{exact:true}).waitFor();
     check(await page.getByRole('region',{name:'模型服务列表'}).getByRole('button',{name:'编辑',exact:true}).count()===0,'read-only AI provider actions are hidden');
    }
    if(id==='reports'){
     check(await page.getByRole('heading',{name:'定期报表计划',exact:true}).isVisible(),'delegated reader can inspect report schedules');
     check(await page.getByRole('button',{name:'添加计划',exact:true}).count()===0,'delegated reader cannot add report schedules');
     await page.getByRole('row').filter({hasText:'授权报表 '+suffix}).getByRole('button',{name:'查看报表',exact:true}).click();
     await page.getByRole('heading',{name:'综合教学指标',exact:true}).waitFor();
     check(await page.getByRole('button',{name:'导出完整报表 JSON',exact:true}).isVisible(),'delegated reader can inspect and export report');
     await capture(page,'delegated-report-detail');
     await page.getByRole('button',{name:'返回报表列表',exact:true}).click();
     const history=page.locator('.panel').filter({has:page.getByRole('heading',{name:'历史报表',exact:true})});
     const schedules=page.locator('.panel').filter({has:page.getByRole('heading',{name:'定期报表计划',exact:true})});
     const historyEndpoint=/\/api\/v1\/admin\/reports\?/;
     const scheduleEndpoint='**/api/v1/admin/report-schedules';
     let scheduleReads=0;
     const countSchedules=route=>{scheduleReads++;return route.continue();};
     const failHistory=route=>route.fulfill({status:503,json:{error:'历史报表暂不可用'}});
     await page.route(scheduleEndpoint,countSchedules);
     await page.route(historyEndpoint,failHistory);
     try{
      await history.getByRole('button',{name:'刷新',exact:true}).click();
      await history.getByRole('alert').filter({hasText:'历史报表暂不可用'}).waitFor();
      check(scheduleReads===0,'refreshing history does not query report schedules');
      await schedules.getByRole('button',{name:'刷新计划',exact:true}).click();
      await schedules.getByRole('button',{name:'刷新计划',exact:true}).waitFor({state:'visible'});
      await page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('刷新计划'))?.disabled);
      check(scheduleReads===1,'schedule refresh succeeds independently of history failure');
     }finally{
      await page.unroute(historyEndpoint,failHistory);
      await page.unroute(scheduleEndpoint,countSchedules);
     }
     await history.getByRole('button',{name:'刷新',exact:true}).click();
     await history.getByRole('row').filter({hasText:'授权报表 '+suffix}).waitFor();
    }
    if(id==='runtime'){
     await page.getByRole('tab',{name:'站点与品牌',exact:true}).click();
     await page.getByRole('heading',{name:'站点与品牌',exact:true}).waitFor();
    }
    await snap(page,'delegated-config-'+id);
    await page.setViewportSize({width:390,height:844});
    check(await page.getByLabel('授权管理页面',{exact:true}).isVisible(),label+' remains navigable on mobile');
    if(id==='ai-management'){
     const navigation=page.getByLabel('AI 管理分类',{exact:true});
     await navigation.selectOption('quotas');
     await page.getByRole('heading',{name:'AI 每日额度'}).waitFor();
     check(await page.getByRole('button',{name:'添加额度',exact:true}).count()===0,'read-only AI quotas hide writes');
     await navigation.selectOption('usage');
     await page.getByRole('heading',{name:'全站 AI 用量'}).waitFor();
     await capture(page,'delegated-ai-usage-mobile');
    }
   }
   check(errors.length===0,'delegated configuration pages run without browser errors');
   }finally{sql("DELETE FROM teaching_reports WHERE id='"+report.id+"'");}
  }finally{await context.close();}
  await api('admin','/admin/roles','POST',{id:role.id,name,permissions:[...permissions,'system.ai.write']});
  const {page:writer,context:writerContext,errors:writerErrors}=await open('teacher');
  try{
   await writer.getByRole('button',{name:'系统管理',exact:true}).click();
   await tab(writer,'AI 模型与用量');
   await writer.getByRole('button',{name:'添加模型服务',exact:true}).click();
   const draftName=writer.getByRole('textbox',{name:'服务名称',exact:true});
   await draftName.fill('Unsaved provider '+suffix);
   writer.removeAllListeners('dialog');
   let guardMessage='';
   writer.once('dialog',async dialog=>{guardMessage=dialog.message();await dialog.dismiss();});
   await writer.getByRole('button',{name:'个人资料',exact:true}).click();
   check(guardMessage.includes('未保存'),'delegated editor confirms leaving unsaved configuration');
   check(await draftName.inputValue()==='Unsaved provider '+suffix,'declining navigation preserves delegated configuration draft');
   writer.once('dialog',dialog=>void dialog.accept());
   await writer.getByRole('button',{name:'个人资料',exact:true}).click();
   await draftName.waitFor({state:'detached'});
   check(writerErrors.length===0,'delegated editing navigation runs without browser errors');
  }finally{await writerContext.close();}
 }finally{await api('admin','/admin/roles/'+role.id,'DELETE');}
}

async function main(){
 assert(db);
 sql(roles.map(role=>"INSERT INTO users(id,username,display_name,platform_role,department,student_no) VALUES ('"+users[role]+"','pm-ui-"+role+"-"+suffix+"','"+(role==='student'?studentName:'平台测试 '+role)+"','"+role+"','软件学院','PM"+suffix+"'); INSERT INTO sessions(token,user_id,expires_at) VALUES ('"+cookies[role]+"','"+users[role]+"',now()+interval '1 hour');").join('\n')+
 "INSERT INTO classes(id,owner_id,name) VALUES ('"+classId+"','"+users.teacher+"','"+className+"');"+
 "INSERT INTO members(class_id,user_id,role,status) VALUES ('"+classId+"','"+users.teacher+"','teacher','active'),('"+classId+"','"+users.student+"','student','active');"+
 "INSERT INTO assessments(id,class_id,title,mode,published,config) VALUES ('"+assessmentId+"','"+classId+"','期末作业','homework',true,jsonb_build_object('closes_at',now()-interval '1 day'));"+
 "INSERT INTO attempts(id,assessment_id,user_id,status,questions,answers,score,deadline,submitted_at,session_token) VALUES ('"+attemptId+"','"+assessmentId+"','"+users.student+"','graded','[{\"id\":\"q\",\"type\":\"single\",\"prompt\":\"选择正确答案\",\"options\":[{\"id\":\"a\",\"text\":\"正确选项\"},{\"id\":\"b\",\"text\":\"其他选项\"}],\"points\":100,\"answer\":\"a\"}]','{\"q\":\"a\"}',86,now()-interval '1 day',now()-interval '2 days','pm-ui');");
 browser=await chromium.launch({headless:true});
 const admin=await open('admin'),p=admin.page;
 await p.getByRole('button',{name:'系统管理',exact:true}).click();
 await tab(p,'运行概览');
 await p.locator('.admin-overview-metrics>div').first().waitFor();
 await snap(p,'admin-workbench');
 for(const width of [320,390,768,1024,1440]){
  await p.setViewportSize({width,height:900});
  if(width<=760){
   await p.getByRole('button',{name:'打开导航'}).click();
   await p.getByRole('button',{name:'系统管理',exact:true}).click();
   await p.locator('.mobile-topbar button[aria-controls="workspace-navigation"][aria-expanded="false"]').waitFor();
  }
  const layout=await p.locator('.admin-overview-metrics').evaluate(el=>{const parent=el.getBoundingClientRect(),rows={};for(const child of el.children){const r=child.getBoundingClientRect(),button=child.querySelector('button')?.getBoundingClientRect();(rows[r.y]??=[]).push({left:r.left,right:r.right,bottom:r.bottom,buttonBottom:button?.bottom});}return {left:parent.left,right:parent.right,rows:Object.values(rows)};});
  check(layout.rows.every(row=>Math.abs(row[0].left-layout.left)<2&&Math.abs(row.at(-1).right-layout.right)<2&&row.every(card=>Math.abs(card.bottom-row[0].bottom)<2&&Math.abs(card.buttonBottom-row[0].buttonBottom)<2)),'operations metric cards fill rows and align actions at '+width+'px');
 }
 await p.setViewportSize({width:1440,height:900});
 const managementNavigation=p.getByRole('navigation',{name:'系统管理导航'});
 for(const width of [768,1024,1199]){
  await p.setViewportSize({width,height:720});
  const selector=managementNavigation.getByLabel('系统管理页面',{exact:true});
  check(await selector.isVisible()&&!(await managementNavigation.getByRole('tablist').isVisible()),'compact administration navigation at '+width+'px');
  const bounds=await managementNavigation.boundingBox();
  check(bounds&&bounds.height<=88,'management navigation leaves room for content at '+width+'px');
  await selector.selectOption('files');
  await p.getByRole('heading',{name:'全站文件管理',exact:true}).waitFor();
  await capture(p,'admin-navigation-'+width);
  await selector.selectOption('overview');
  await p.getByRole('heading',{name:'管理工作台',exact:true}).waitFor();
 }
 for(const width of [1200,1440]){
  await p.setViewportSize({width,height:900});
  check(await managementNavigation.getByRole('tablist').isVisible()&&!(await managementNavigation.getByLabel('系统管理页面',{exact:true}).isVisible()),'desktop administration navigation at '+width+'px');
 }
 sql("INSERT INTO collections(id,owner_id,kind,name) VALUES ('"+fileCollection+"','"+users.teacher+"','course','文件管理测试');"+
 "INSERT INTO assets(id,owner_id,name,path,media_type,size) VALUES ('"+fileId+"','"+users.teacher+"','文件管理测试 "+suffix+".pdf','"+fileId+".pdf','application/pdf',4096);"+
 "INSERT INTO items(id,collection_id,title,kind,asset_id) VALUES ('"+fileItem+"','"+fileCollection+"','文件引用测试','document','"+fileId+"');"+
 "INSERT INTO item_revisions(item_id,revision,asset_id) VALUES ('"+fileItem+"',1,'"+fileId+"');"+
 "INSERT INTO jobs(id,kind,payload,status,owner_id,available_at) VALUES ('"+taskId+"','probe','{}','queued','"+users.teacher+"',now()+interval '1 day');");
 await tab(p,'教学班管理');
 await p.getByPlaceholder('教学班、负责人、组织机构或学期').fill(className);
 await p.getByRole('button',{name:'查询',exact:true}).click();
 const classRow=p.getByRole('row').filter({hasText:className});
 await classRow.waitFor();
 const classDetailRoute='**/api/v1/classes/'+classId;
 let releaseClass;
 const classGate=new Promise(resolve=>{releaseClass=resolve;});
 let receivedClass;
 const classRequested=new Promise(resolve=>{receivedClass=resolve;});
 const slowClass=async route=>{receivedClass();await classGate;await route.continue().catch(()=>{});};
 await p.route(classDetailRoute,slowClass);
 try{
  await classRow.getByRole('button',{name:'进入教学班',exact:true}).click();
  await classRequested;
  await p.getByText('正在加载教学班…',{exact:true}).waitFor();
  await p.getByRole('button',{name:'系统管理',exact:true}).click();
  await tab(p,'运行概览');
  await p.getByRole('heading',{name:'管理工作台',exact:true}).waitFor();
  releaseClass();
  await p.getByText('正在加载教学班…',{exact:true}).waitFor({state:'detached'});
  check(await p.getByRole('heading',{name:'管理工作台',exact:true}).isVisible(),'navigation cancels an outstanding classroom request');
 }finally{releaseClass();await p.unroute(classDetailRoute,slowClass);}
 await tab(p,'全站文件管理');
 await p.getByPlaceholder('文件名、编号、所有者').fill(fileId);
 await p.getByRole('button',{name:'查询',exact:true}).click();
 await p.getByText('文件管理测试 '+suffix+'.pdf',{exact:true}).waitFor();
 await snap(p,'admin-files');
 await p.setViewportSize({width:320,height:720});
 check(await p.locator('.admin-file-filters').evaluate(el=>el.getBoundingClientRect().width<=innerWidth),'file filters fit narrow mobile screen');
 await capture(p,'admin-files-320');
 await p.setViewportSize({width:1440,height:900});
 await p.getByRole('button',{name:'详情与引用',exact:true}).click();
 await p.getByRole('heading',{name:/引用记录/}).waitFor();
 check(await p.getByText('内容历史版本',{exact:true}).count()===1,'file detail displays historical teaching reference');
 check(await p.getByText('文件管理测试',{exact:true}).count()>=1,'file references show owning collection');
 check(await p.getByRole('link',{name:'查看预览',exact:true}).count()===1,'native PDF preview is available');
 check((await p.getByRole('dialog',{name:'文件详情与引用'}).boundingBox()).width>=760,'file details use available desktop width');
 await snap(p,'admin-file-detail');
 await p.setViewportSize({width:320,height:720});
 const modalBounds=await p.getByRole('dialog',{name:'文件详情与引用'}).boundingBox();
 check(modalBounds.x>=0&&modalBounds.x+modalBounds.width<=320,'file detail dialog fits narrow mobile screen');
 await capture(p,'admin-file-detail-320');
 await p.setViewportSize({width:1440,height:900});
 await p.getByLabel('文件名称',{exact:true}).fill('已重命名 '+suffix+'.pdf');
 await p.evaluate(()=>{const confirm=window.confirm;window.confirm=()=>{window.confirm=confirm;return false;};});
 await p.getByRole('button',{name:'关闭',exact:true}).last().click();
 check(await p.getByLabel('文件名称',{exact:true}).inputValue()==='已重命名 '+suffix+'.pdf','canceling file dialog dismissal preserves the edited name');
 await p.getByRole('button',{name:'保存文件名',exact:true}).click();
 await p.getByText('文件名已更新。',{exact:true}).waitFor();
 await p.getByRole('button',{name:'关闭',exact:true}).last().click();
 check(sql("SELECT name FROM assets WHERE id='"+fileId+"'")==='已重命名 '+suffix+'.pdf','file rename persisted');
 await tab(p,'后台任务');
 await p.getByPlaceholder('任务编号或类型').fill(taskId);
 await p.getByRole('button',{name:'查询',exact:true}).click();
 await p.getByRole('checkbox',{name:'选择任务 '+taskId,exact:true}).check();
 await snap(p,'admin-job-batch');
 sql("UPDATE jobs SET status='failed' WHERE id='"+taskId+"'");
 await p.getByRole('button',{name:'刷新',exact:true}).click();
 await p.getByRole('button',{name:'批量取消 (0)',exact:true}).waitFor();
 check(!await p.getByRole('checkbox',{name:'选择任务 '+taskId,exact:true}).isChecked(),'refresh removes selection when the available task operation changes');
 sql("UPDATE jobs SET status='queued' WHERE id='"+taskId+"'");
 await p.getByRole('button',{name:'刷新',exact:true}).click();
 await p.getByRole('checkbox',{name:'选择任务 '+taskId,exact:true}).check();
 await p.getByRole('button',{name:'批量取消 (1)',exact:true}).click();
 await p.getByText('成功 1 项，失败 0 项。',{exact:true}).waitFor();
 check(sql("SELECT status FROM jobs WHERE id='"+taskId+"'")==='cancelled','batch cancellation persisted');
 await p.getByRole('checkbox',{name:'选择任务 '+taskId,exact:true}).check();
 await p.getByRole('button',{name:'批量重试 (1)',exact:true}).click();
 await p.getByText('成功 1 项，失败 0 项。',{exact:true}).waitFor();
 check(sql("SELECT status FROM jobs WHERE id='"+taskId+"'")==='queued','batch retry persisted');
 await tab(p,'备份与恢复');
 await p.getByRole('heading',{name:'备份与恢复',exact:true}).waitFor();
 await snap(p,'admin-maintenance');
 await tab(p,'用户与角色');
 sql("INSERT INTO users(id,username,display_name,platform_role) SELECT gen_random_uuid(),'export-"+suffix+"-'||lpad(n::text,2,'0'),'Export "+suffix+" '||lpad(n::text,2,'0'),'student' FROM generate_series(1,55) n");
 await p.getByPlaceholder('姓名、账号、学号或院系').fill('export-'+suffix);
 await p.getByRole('button',{name:'查询',exact:true}).click();
 await p.getByText(/55 条/).waitFor();
 const downloadEvent=p.waitForEvent('download');
 await p.getByRole('button',{name:'导出全部记录',exact:true}).click();
 const download=await downloadEvent;
 const csv=readFileSync(await download.path(),'utf8');
 check(csv.trim().split(/\r?\n/).length===56,'CSV includes all 55 matching rows across normal list pages');
 await p.getByPlaceholder('姓名、账号、学号或院系').fill('');
 await p.getByRole('button',{name:'查询',exact:true}).click();
 await p.getByLabel('排序字段',{exact:true}).selectOption('name');
 await p.getByLabel('账号状态',{exact:true}).selectOption('enabled');
 await p.getByText('列设置',{exact:true}).click();
 await p.getByRole('checkbox',{name:'有效会话',exact:true}).uncheck();
 check(await p.getByRole('columnheader',{name:'有效会话',exact:true}).count()===0,'column visibility preference hides session column');
 await p.getByRole('button',{name:'恢复默认列',exact:true}).click();
 await p.getByText('列设置',{exact:true}).click();
 for(const width of [1024,1280,1440]){
  await p.setViewportSize({width,height:900});
  const aligned=await p.locator('.admin-filter-form').evaluate(form=>{const fields=form.querySelector('.admin-filter-fields'),actions=form.querySelector('.admin-filter-actions'),bounds=fields.getBoundingClientRect();const rects=[...fields.querySelectorAll('input,select')].map(el=>el.getBoundingClientRect());const firstLabel=fields.querySelector('label').getBoundingClientRect();return Math.abs(firstLabel.top-bounds.top)<=1&&actions.getBoundingClientRect().top>=bounds.bottom&&rects.every(r=>r.left>=bounds.left-1&&r.right<=bounds.right+1&&Math.abs(r.height-44)<=1)&&document.documentElement.scrollWidth<=innerWidth+1;});
  check(aligned,'admin fields and actions align at '+width+'px');
  if(width===1280)await capture(p,'admin-filter-alignment-1280');
 }
 for(const width of [320,390]){
  await p.setViewportSize({width,height:844});
  const filterGeometry=await p.locator('.admin-filter-form').evaluate(form=>{
   const field=name=>form.querySelector('[aria-label="'+name+'"]').getBoundingClientRect();
   const sort=field('排序字段'),direction=field('排序方向'),filter=field('筛选'),status=field('账号状态');
   return {sortRow:Math.abs(sort.top-direction.top)<3,filterRow:Math.abs(filter.top-status.top)<3,width:document.documentElement.scrollWidth,viewport:innerWidth};
  });
  check(filterGeometry.sortRow&&filterGeometry.filterRow&&filterGeometry.width<=width+1,'admin filters fit two-column mobile layout at '+width+'px');
  await p.getByText('列设置',{exact:true}).click();
  const picker=await p.locator('.admin-column-picker>div').boundingBox();
  check(!!picker&&picker.x>=0&&picker.x+picker.width<=width+1,'column settings remain inside '+width+'px viewport');
  await capture(p,'admin-directory-columns-'+width);
  await p.getByText('列设置',{exact:true}).click();
 }
 await snap(p,'admin-directory');
 await tab(p,'后台任务');
 await p.getByLabel('调度范围',{exact:true}).selectOption('document');
 await p.getByRole('button',{name:'暂停调度',exact:true}).click();
 await p.getByRole('button',{name:'恢复调度',exact:true}).waitFor();
 await snap(p,'admin-job-scheduling');
 await p.getByRole('button',{name:'恢复调度',exact:true}).click();
 await p.getByRole('button',{name:'暂停调度',exact:true}).waitFor();
 sql("INSERT INTO jobs(id,kind,payload,status,owner_id,available_at) VALUES "+jobIds.map(id=>"('"+id+"','document','{}','queued','"+users.student+"',now()+interval '1 day')").join(','));
 await p.getByLabel('筛选',{exact:true}).selectOption('queued');
 await p.getByRole('combobox',{name:'任务类型',exact:true}).selectOption('document');
 await p.getByPlaceholder('任务编号或类型').fill(suffix);
 await p.getByRole('button',{name:'查询',exact:true}).click();
 await p.getByText(/21 条/).waitFor();
 await p.getByLabel('每页条数',{exact:true}).selectOption('20');
 await p.getByText(/1 \/ 2 页 · 21 条/).waitFor();
 await p.getByRole('checkbox',{name:'选择当前页任务',exact:true}).check();
 await p.setViewportSize({width:390,height:844});
 await p.getByRole('button',{name:'取消本页选择',exact:true}).click();
 await p.getByText(/已选 0 个任务/).waitFor();
 await p.getByRole('button',{name:'选择本页',exact:true}).click();
 await p.getByText(/已选 20 个任务/).waitFor();
 await p.getByRole('button',{name:'下一页',exact:true}).click();
 await p.getByText(/2 \/ 2 页 · 21 条/).waitFor();
 await p.getByRole('button',{name:'选择本页',exact:true}).click();
 await p.getByText(/已选 21 个任务/).waitFor();
 await p.setViewportSize({width:1440,height:900});
 await p.getByLabel('批量优先级',{exact:true}).selectOption('7');
 await p.getByRole('button',{name:'批量修改优先级',exact:true}).click();
 await p.getByText('已修改 21 个任务的优先级。',{exact:true}).waitFor();
 check(sql("SELECT count(*) FROM jobs WHERE priority=7 AND id IN ('"+jobIds.join("','")+"')")==='21','bulk priority persists for selected jobs across pages');
 const initialSchedule=p.waitForResponse(r=>r.request().method()==='GET'&&
  new URL(r.url()).pathname==='/api/v1/admin/scheduled-tasks'&&r.ok());
 await tab(p,'定时任务管理');
 const tasks=p.getByRole('region',{name:'系统定时任务',exact:true});
 const scheduledRow=tasks.getByRole('row').filter({hasText:'存储容量统计'});
 await scheduledRow.getByRole('button',{name:'暂停',exact:true}).waitFor();
 const refreshTasks=p.getByRole('button',{name:'刷新',exact:true}).first();
 await checkScheduledRefresh(p,refreshTasks,scheduledRow,await (await initialSchedule).json());
 await scheduledRow.getByRole('button',{name:'暂停',exact:true}).click();
 await scheduledRow.getByRole('button',{name:'恢复',exact:true}).waitFor();
 check(await scheduledRow.getByRole('button',{name:'立即执行',exact:true}).isDisabled(),'paused task cannot request immediate execution');
 await scheduledRow.getByRole('button',{name:'执行间隔',exact:true}).click();
 await p.getByRole('dialog',{name:'设置执行间隔'}).getByLabel('执行间隔（秒）').fill('180');
 await p.getByRole('dialog',{name:'设置执行间隔'}).getByRole('button',{name:'保存',exact:true}).click();
 await scheduledRow.getByText('180 秒',{exact:true}).waitFor();
 await scheduledRow.getByRole('button',{name:'执行间隔',exact:true}).click();
 await p.getByRole('dialog',{name:'设置执行间隔'}).getByRole('button',{name:'恢复默认',exact:true}).click();
 await scheduledRow.getByText('3600 秒',{exact:true}).waitFor();
 await scheduledRow.getByRole('button',{name:'恢复',exact:true}).click();
 await scheduledRow.getByRole('button',{name:'暂停',exact:true}).waitFor();
 check(await tasks.getByRole('row').filter({hasText:'考试到期自动交卷'}).getByRole('button',{name:'暂停',exact:true}).count()===0,'protected automatic submission cannot be paused');
 await scheduledRow.getByRole('button',{name:'执行历史',exact:true}).click();
 const taskHistory=p.getByRole('dialog',{name:'执行历史'});
 await taskHistory.getByText('列设置',{exact:true}).click();
 const finishedColumn=taskHistory.getByRole('checkbox',{name:'结束时间',exact:true});
 await finishedColumn.uncheck();
 check(await taskHistory.getByRole('columnheader',{name:'结束时间',exact:true}).count()===0,'task history column can be hidden from the dialog');
 await taskHistory.getByRole('button',{name:'恢复默认列',exact:true}).click();
 check(await finishedColumn.isChecked(),'task history column can be restored from the dialog');
 await taskHistory.getByRole('button',{name:'关闭',exact:true}).click();
 await snap(p,'admin-scheduled-tasks');
 await p.setViewportSize({width:390,height:844});
 check(await tasks.locator('thead button:visible').count()===0,'mobile keyboard navigation skips clipped sort buttons');
 const sortField=await p.getByLabel('排序字段',{exact:true}).first().boundingBox();
 const sortDirection=await p.getByLabel('排序方向',{exact:true}).first().boundingBox();
 check(Math.abs(sortField.y-sortDirection.y)<2,'scheduler sort controls share a row on mobile');
 await p.setViewportSize({width:1440,height:900});
 await tab(p,'文件存储');
 await p.getByText('存储容量趋势',{exact:true}).waitFor();
 await snap(p,'admin-storage-usage');
 await tab(p,'AI 模型与用量');
 await p.getByRole('button',{name:'添加模型服务',exact:true}).click();
 await p.getByRole('textbox',{name:'服务名称',exact:true}).fill(providerName);
 await p.getByLabel('兼容接口地址',{exact:true}).fill('http://127.0.0.1:18315/v1');
 await p.getByLabel('模型名称',{exact:true}).fill('smartcourse-test-model');
 await p.getByLabel('API 密钥',{exact:true}).fill('fixture-only');
 await snap(p,'01-provider-form');
 await p.getByRole('button',{name:'保存模型服务',exact:true}).click();
 await p.getByText('模型服务已保存。',{exact:true}).waitFor();
 providerId=(await api('admin','/admin/ai-management')).providers.find(v=>v.name===providerName).id;
 await p.getByLabel('AI 备课',{exact:true}).selectOption(providerId);
 await p.getByText('模型分配已更新。',{exact:true}).waitFor();
 check((await api('admin','/admin/ai-management')).assignments.some(a=>a.feature==='teaching'&&a.provider_id===providerId),'assigned feature persists');
 await snap(p,'02-providers');
 await tab(p,'分级额度');
 await p.getByRole('button',{name:'添加额度',exact:true}).click();
 await p.getByLabel('限制对象',{exact:true}).selectOption('user');
 await p.getByLabel('搜索用户',{exact:true}).fill(studentName);
 await p.getByRole('button',{name:'查询对象',exact:true}).click();
 await p.getByLabel('选择对象',{exact:true}).selectOption(users.student);
 await p.getByLabel('每日请求次数',{exact:true}).fill('12');
 await p.getByLabel('每日 Token 数',{exact:true}).fill('50000');
 await snap(p,'03-quota-form');
 await p.getByRole('button',{name:'保存额度',exact:true}).click();
 await p.getByText('额度已更新。',{exact:true}).waitFor();
 check((await api('admin','/admin/ai-management')).quotas.some(q=>q.subject===users.student&&q.requests===12),'user quota persisted');
 await tab(p,'用量统计');
 await p.getByLabel('统计维度',{exact:true}).selectOption('users');
 await p.getByText('已知 Token 总量',{exact:true}).waitFor();
 await snap(p,'04-usage');
 await api('admin','/admin/ai-providers/'+providerId+'/test','POST',{});
 await tab(p,'AI 调用记录');
 await p.getByRole('heading',{name:'AI 调用记录',exact:true}).waitFor();
 check(await p.getByText('额度已更新。',{exact:true}).count()===0,'previous tab notice cleared');
 const callDetails=p.getByRole('row').filter({hasText:providerName}).getByRole('button',{name:'查看详情',exact:true});
 await callDetails.waitFor();
 await snap(p,'14-ai-call-records');
 const callDetailRoute=url=>/^\/api\/v1\/admin\/ai-calls\/[^/]+$/.test(url.pathname);
 const unavailableDetail=route=>route.fulfill({status:503,json:{error:'Service unavailable'}});
 await p.route(callDetailRoute,unavailableDetail);
 await callDetails.click();
 const callDetailDialog=p.getByRole('dialog',{name:'调用详情'});
 await callDetailDialog.getByRole('alert').filter({hasText:'Service unavailable'}).waitFor();
 await p.unroute(callDetailRoute,unavailableDetail);
 await callDetailDialog.getByRole('button',{name:'重新加载详情',exact:true}).click();
 await p.getByRole('heading',{name:'关联调用与重试记录',exact:true}).waitFor();
 await snap(p,'19-ai-call-detail');
 await p.setViewportSize({width:320,height:720});
 const callDialog=await p.getByRole('dialog',{name:'调用详情'}).boundingBox();
 check(callDialog.x>=0&&callDialog.x+callDialog.width<=320,'AI call detail fits 320px');
 await p.getByRole('button',{name:'关闭详情',exact:true}).click();
 await p.setViewportSize({width:1440,height:900});
 const templateRoute=url=>url.pathname==='/api/v1/admin/templates';
 const rejectTemplate=route=>route.request().method()==='GET'
  ?route.fulfill({status:503,json:{error:'模板列表暂不可用'}}):route.fallback();
 await p.route(templateRoute,rejectTemplate);
 await tab(p,'提示词模板');
 await p.getByText('模板列表暂不可用',{exact:true}).waitFor();
 check(await p.getByRole('button',{name:'创建新版本',exact:true}).count()===0,'template actions are unavailable when the first read fails');
 await p.unroute(templateRoute,rejectTemplate);
 await p.getByRole('button',{name:'重新加载模板',exact:true}).click();
 await p.getByRole('button',{name:'创建新版本',exact:true}).click();
 await p.getByLabel('模板名称',{exact:true}).fill('浏览器测试 '+suffix);
 await p.getByLabel('附加提示词',{exact:true}).fill('使用清晰的教学示例。');
 await p.getByLabel('保存后立即启用',{exact:true}).check();
 await snap(p,'15-prompt-template-editor');
 await p.route(templateRoute,rejectTemplate);
 await p.getByRole('button',{name:'保存版本',exact:true}).click();
 await p.getByText('模板列表暂不可用',{exact:true}).waitFor();
 check(await p.getByRole('button',{name:'创建新版本',exact:true}).count()===0,'failed refresh does not expose stale template actions');
 check(await p.getByText(/已保存版本 /).count()===1,'successful save remains visible after a refresh failure');
 await p.unroute(templateRoute,rejectTemplate);
 await p.getByRole('button',{name:'重新加载模板',exact:true}).click();
 await p.getByText(/当前使用版本 /).waitFor();
 await p.getByRole('button',{name:'恢复系统默认',exact:true}).click();
 await p.getByText('当前使用系统默认模板',{exact:true}).waitFor();
 await tab(p,'知识库管理');
 await p.getByRole('heading',{name:'本地知识库索引',exact:true}).waitFor();
 await snap(p,'16-local-knowledge-index');
 const knowledgeRoute=url=>url.pathname==='/api/v1/admin/knowledge';
 const rejectKnowledge=route=>route.fulfill({status:503,json:{error:'知识库查询暂不可用'}});
 await p.route(knowledgeRoute,rejectKnowledge);
 await p.getByRole('button',{name:'刷新',exact:true}).click();
 await p.getByText('知识库查询暂不可用',{exact:true}).waitFor();
 check(await p.getByText('没有符合条件的文件。',{exact:true}).count()===0,'query failure is not shown as an empty knowledge index');
 check(await p.getByRole('button',{name:/重建所选索引/}).isDisabled(),'stale knowledge rows cannot be reindexed after a failed query');
 await p.unroute(knowledgeRoute,rejectKnowledge);
 await p.getByRole('button',{name:'刷新',exact:true}).click();
 await p.getByText('知识库查询暂不可用',{exact:true}).waitFor({state:'detached'});
 const knowledgeRefresh=p.getByRole('button',{name:'刷新',exact:true});
 const knowledgeJobId=randomUUID();
 const mockSource={id:'event-fixture',name:'索引刷新测试',titles:'测试资料',media_type:'text/vtt',state:'ready',ref_count:1,index_kind:'subtitle',has_index:false,index_status:'queued'};
 const queuedPage={items:[mockSource],total:1,summary:{queued:1}};
 const readyPage={items:[{...mockSource,has_index:true,index_status:'ready'}],total:1,summary:{ready:1}};
 let knowledgeReads=0,releaseIndexResponse,knowledgeJobCreated=false;
 const indexResponse=new Promise(resolve=>{releaseIndexResponse=resolve;});
 const slowKnowledge=async route=>{
  knowledgeReads++;
  if(knowledgeReads===1){await route.fulfill({json:queuedPage});return;}
  await indexResponse;
  await route.fulfill({json:readyPage}).catch(()=>{});
 };
 await p.route(knowledgeRoute,slowKnowledge);
 try{
  await knowledgeRefresh.click();
  await p.getByRole('row').filter({hasText:mockSource.name}).getByText('等待处理',{exact:true}).waitFor();
  await p.waitForTimeout(5500);
  check(knowledgeReads===1,'a queued index does not trigger idle knowledge polling');
  const eventRead=p.waitForRequest(req=>knowledgeRoute(new URL(req.url()))&&req.method()==='GET',{timeout:15000});
  // The real DB trigger publishes admin_knowledge to the logged-in admin's
  // site stream. This fixture never runs an indexing task or contacts a model.
  sql("INSERT INTO jobs(id,kind,payload,status,owner_id,available_at) VALUES ('"+knowledgeJobId+"','knowledge_index','{}','queued','"+users.admin+"',now()+interval '1 day')");
  knowledgeJobCreated=true;
  await eventRead;
  await p.waitForTimeout(5500);
  check(knowledgeReads===2,'one site change starts one refresh and its slow response is not superseded by a timer');
  releaseIndexResponse();
  await p.getByRole('row').filter({hasText:mockSource.name}).getByText('已索引',{exact:true}).waitFor();
  check(knowledgeReads===2,'the site-driven knowledge refresh has no fallback reads');
 }finally{
  releaseIndexResponse();
  await p.unroute(knowledgeRoute,slowKnowledge);
  if(knowledgeJobCreated)sql("DELETE FROM jobs WHERE id='"+knowledgeJobId+"' AND kind='knowledge_index'");
 }
 await tab(p,'Dify 知识库');
 await p.getByRole('heading',{name:'Dify 知识库状态',exact:true}).waitFor();
 await snap(p,'17-dify-knowledge-index');
 const smtpRead=url=>url.pathname==='/api/v1/admin/smtp';
 const audienceRead=url=>url.pathname==='/api/v1/admin/announcement-audiences';
 const unavailableConfig=route=>route.fulfill({status:503,json:{error:'配置读取暂时不可用'}});
 await p.route(smtpRead,unavailableConfig);
 await p.route(audienceRead,unavailableConfig);
 await tab(p,'公告与邮件');
 await p.getByRole('button',{name:'重新读取发布范围'}).waitFor();
 check(await p.getByLabel('学生',{exact:true}).isDisabled(),'unloaded announcement audience cannot be selected');
 await p.getByLabel('公告标题',{exact:true}).fill('测试公告 '+suffix);
 await p.unroute(audienceRead,unavailableConfig);
 await p.getByRole('button',{name:'重新读取发布范围'}).click();
 await p.getByLabel('学生',{exact:true}).check();
 check(await p.getByLabel('公告标题',{exact:true}).inputValue()==='测试公告 '+suffix,'retry preserves announcement draft');
 await p.getByLabel('公告正文',{exact:true}).fill('教学安排已更新，请及时查看。');
 await p.getByLabel('学生',{exact:true}).check();
 await p.getByLabel('搜索教学班',{exact:true}).fill(className);
 await p.getByLabel(className,{exact:true}).check();
 await snap(p,'05-announcement');
 await p.getByRole('button',{name:'发布公告',exact:true}).click();
 await p.getByText('公告已发布，接收人数 1。',{exact:true}).waitFor();
 await tab(p,'SMTP 邮件服务');
 await p.getByRole('button',{name:'重新读取邮件配置'}).waitFor();
 await p.unroute(smtpRead,unavailableConfig);
 await p.getByRole('button',{name:'重新读取邮件配置'}).click();
 await p.getByLabel('SMTP 服务地址',{exact:true}).fill('smtps://smtp.example.test:465');
 await p.getByLabel('发件人地址',{exact:true}).fill('mooc@example.test');
 await p.getByLabel('SMTP 用户名',{exact:true}).fill('fixture');
 await p.getByLabel('SMTP 密码',{exact:true}).fill('fixture-only');
 await p.getByRole('button',{name:'保存 SMTP 配置',exact:true}).click();
 await p.getByText('SMTP 配置已保存。',{exact:true}).waitFor();
 check(await p.getByLabel('SMTP 密码',{exact:true}).inputValue()==='','SMTP password not returned to form');
 check(await p.getByRole('button',{name:'发送测试邮件',exact:true}).isDisabled(),'disabled SMTP cannot send mail');
 await snap(p,'06-smtp');
 await tab(p,'通知模板');
 await p.getByRole('button',{name:'预览默认邮件',exact:true}).click();
 await p.frameLocator('iframe[title="邮件预览"]').getByText('课程学习提醒',{exact:true}).waitFor();
 await snap(p,'18-notification-template-preview');
 await p.setViewportSize({width:320,height:720});
 const emailDialog=await p.getByRole('dialog',{name:'邮件效果预览'}).boundingBox();
 check(emailDialog.x>=0&&emailDialog.x+emailDialog.width<=320,'mail preview fits narrow mobile screen');
 await p.setViewportSize({width:1440,height:900});
 await p.getByRole('button',{name:'查看纯文本',exact:true}).click();
 check(await p.getByText(/此邮件由系统自动发送/).isVisible(),'plain-text alternative is displayed');
 await p.getByRole('button',{name:'关闭预览',exact:true}).click();
 await tab(p,'用户与角色');
 await p.getByPlaceholder('姓名、账号、学号或院系').fill(studentName);
 await p.getByRole('button',{name:'查询',exact:true}).click();
 const row=p.getByRole('row').filter({hasText:studentName});
 await row.getByRole('button',{name:'用户详情',exact:true}).click();
 await p.getByRole('heading',{name:studentName,exact:true}).waitFor();
 await snap(p,'07-user-detail');
 check((await p.getByText(className,{exact:true}).count())>0,'user detail displays teaching membership');
 sql("INSERT INTO classes(id,owner_id,name,description) VALUES ('"+layoutClassId+"','"+users.teacher+"','"+layoutClassName+"','"+'使用课堂项目学习程序设计，完成课程资料阅读、练习、讨论及阶段性考核。'.repeat(6)+"'); INSERT INTO members(class_id,user_id,role,status) VALUES ('"+layoutClassId+"','"+users.teacher+"','teacher','active')");
 const teacher=await open('teacher'),t=teacher.page;
 const shortCard=t.locator('.class-card').filter({hasText:className}),longCard=t.locator('.class-card').filter({hasText:layoutClassName});
 await shortCard.waitFor();await longCard.waitFor();
 const cardBounds=async card=>({card:await card.boundingBox(),cover:await card.locator('.cover').boundingBox(),action:await card.locator('.card-action').boundingBox()});
 const short=await cardBounds(shortCard),long=await cardBounds(longCard);
 check(Math.abs(short.card.y-long.card.y)<=1&&Math.abs(short.cover.y-long.cover.y)<=1&&Math.abs(short.action.y+short.action.height-long.action.y-long.action.height)<=1,'course cards align covers and actions when descriptions differ in length');
 check(await longCard.locator('.card-body>p').evaluate(el=>el.scrollHeight>el.clientHeight&&el.clientHeight<=4*parseFloat(getComputedStyle(el).lineHeight)+1),'long card descriptions fit four lines');
 await snap(t,'class-card-alignment');
 await shortCard.click();
 await tab(t,'学习与成绩统计');
 await tab(t,'综合成绩');
 await t.getByLabel('作业权重（%）',{exact:true}).waitFor();
 await t.getByLabel('作业权重（%）',{exact:true}).fill('50');
 check(await t.getByRole('button',{name:'保存成绩规则',exact:true}).isDisabled(),'invalid total weight cannot be saved');
 await t.getByLabel('考试权重（%）',{exact:true}).fill('30');
 const gradeRoute='**/api/v1/classes/'+classId+'/grade-calculation*';
 let rejectGradeRefresh=true;
 const gradeHandler=route=>{if(route.request().method()==='GET'&&rejectGradeRefresh){rejectGradeRefresh=false;return route.fulfill({status:503,json:{error:'Service unavailable'}});}return route.continue();};
 await t.route(gradeRoute,gradeHandler);
 await t.getByRole('button',{name:'保存成绩规则',exact:true}).click();
 await t.getByRole('status').filter({hasText:'成绩计算规则已保存。'}).waitFor();
 const refreshFailure='成绩规则已保存，但综合成绩刷新失败：Service unavailable';
 const inlineFailure=t.getByRole('alert').filter({hasText:refreshFailure});
 await inlineFailure.waitFor();
 const exportGrades=t.getByRole('button',{name:'导出 CSV',exact:true});
 check(await exportGrades.isDisabled(),'outdated grades cannot be exported');
 const viewport=t.viewportSize();
 await t.setViewportSize({width:390,height:500});
 try{
  await exportGrades.scrollIntoViewIfNeeded();
  check(await inlineFailure.evaluate(el=>el.getBoundingClientRect().bottom<=0),'refresh error is outside the mobile viewport');
  const viewportError=t.getByRole('region',{name:'操作错误',exact:true});
  await viewportError.getByText(refreshFailure,{exact:true}).waitFor();
  const bounds=await viewportError.boundingBox();
  check(bounds&&bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=390&&bounds.y+bounds.height<=500,'refresh error remains readable at the current scroll position');
  check(await t.getByRole('alert').filter({hasText:refreshFailure}).count()===1,'inline refresh error is the single live alert');
  await viewportError.getByRole('button',{name:'定位错误',exact:true}).click();
  check(await inlineFailure.evaluate(el=>el===document.activeElement),'locating a refresh error focuses its inline explanation');
  await viewportError.waitFor({state:'hidden'});
 }finally{await t.setViewportSize(viewport);}
 await t.unroute(gradeRoute,gradeHandler);
 await t.getByRole('button',{name:'刷新',exact:true}).click();
 await t.getByRole('region',{name:'综合成绩表'}).waitFor();
 check((await api('teacher','/classes/'+classId+'/grade-calculation')).rules.weights[0]===50,'grade rule persisted');
 await snap(t,'08-grade-rules');
 check((await t.getByRole('row').filter({hasText:studentName}).count())===1,'student grade row shown');
 const student=await open('student'),st=student.page;
 check(await st.getByRole('button',{name:'系统管理',exact:true}).count()===0,'student has no administrator navigation');
 await st.getByRole('button',{name:'消息中心',exact:true}).click();
 await st.getByRole('heading',{name:'测试公告 '+suffix,exact:true}).waitFor();
 check(await st.getByRole('button',{name:'消息中心',exact:true}).getAttribute('aria-current')==='page','notification navigation exposes the current page');
 const noticeTime=st.locator('.notification-entry').filter({has:st.getByRole('heading',{name:'测试公告 '+suffix,exact:true})}).locator('time');
 check(!!(await noticeTime.getAttribute('datetime'))&&/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/.test(await noticeTime.innerText()),'notification dates use a Chinese 24-hour format');
 await snap(st,'09-inbox');
 const assessmentNotice=st.locator('.notification-entry').filter({has:st.getByRole('heading',{name:'新的教学考核已发布',exact:true})}).filter({hasText:'期末作业'});
 await assessmentNotice.getByRole('button',{name:'查看相关考核',exact:true}).click();
 await st.getByRole('heading',{name:'期末作业',exact:true}).waitFor();
 check(new URL(st.url()).searchParams.get('assessment')===assessmentId,'publication notification opens the specific assessment');
 await st.getByRole('button',{name:'消息中心',exact:true}).click();
 const gradeNotice=st.locator('.notification-entry').filter({has:st.getByRole('heading',{name:'考核成绩已更新',exact:true})}).first();
 await gradeNotice.getByRole('button',{name:'查看作答',exact:true}).click();
 await st.getByRole('heading',{name:'期末作业',exact:true}).waitFor();
 await st.getByText('作答已提交',{exact:true}).waitFor();
 check(new URL(st.url()).searchParams.get('attempt')===attemptId,'grade notification opens the specific submitted attempt');
 await st.getByRole('button',{name:'消息中心',exact:true}).click();
 await st.getByRole('heading',{name:'测试公告 '+suffix,exact:true}).waitFor();
 for(const width of [320,390]){
  await st.setViewportSize({width,height:720});
  const heading=await st.locator('.page-heading>div:first-child').boundingBox();
  const actions=await st.locator('.page-heading>.heading-actions').boundingBox();
  check(heading&&actions&&heading.width>=width-36&&actions.y>=heading.y+heading.height&&actions.x+actions.width<=width,'inbox heading and actions fit '+width+'px');
 }
 await st.setViewportSize({width:1440,height:900});
 sql("INSERT INTO user_notifications(user_id,event_key,kind,title,body) SELECT '"+users.student+"','layout-"+suffix+"-'||n,'announcement','分页消息 "+suffix+" '||lpad(n::text,2,'0'),'分页消息测试' FROM generate_series(1,55) n ORDER BY n");
 await st.getByRole('button',{name:'刷新',exact:true}).click();
 await st.getByRole('heading',{name:'分页消息 '+suffix+' 55',exact:true}).waitFor();
 await st.getByRole('button',{name:'加载更多',exact:true}).click();
 const older=st.locator('.notification-entry').filter({has:st.getByRole('heading',{name:'分页消息 '+suffix+' 01',exact:true})});
 await older.waitFor();
 const loaded=await st.locator('.notification-entry').count();
 const unreadHeading=await older.locator('h3').boundingBox();
 await older.getByRole('button',{name:'标为已读',exact:true}).click();
 await older.locator('small.muted').filter({hasText:/ · 已读$/}).waitFor();
 const readHeading=await older.locator('h3').boundingBox();
 check(unreadHeading&&readHeading&&Math.abs(unreadHeading.x-readHeading.x)<1,'marking a notification read preserves its horizontal alignment');
 check(await st.locator('.notification-entry').count()===loaded,'marking an older message preserves loaded pages');
 check(!(await older.getByRole('button',{name:'标为已读',exact:true}).count()),'older message remains visible and marked read');
 await st.getByLabel('仅查看未读消息').check();
 await st.getByRole('heading',{name:'分页消息 '+suffix+' 55',exact:true}).waitFor();
 const cursorMessage=st.locator('.notification-entry').filter({has:st.getByRole('heading',{name:'分页消息 '+suffix+' 06',exact:true})});
 sql("UPDATE user_notifications SET read_at=now() WHERE user_id='"+users.student+"' AND read_at IS NULL AND event_key NOT IN ('layout-"+suffix+"-55','layout-"+suffix+"-6','layout-"+suffix+"-2')");
 await cursorMessage.getByRole('button',{name:'标为已读',exact:true}).click();
 await cursorMessage.waitFor({state:'detached'});
 await st.getByRole('button',{name:'加载更多',exact:true}).click();
 await st.getByRole('heading',{name:'分页消息 '+suffix+' 02',exact:true}).waitFor();
 check(await st.getByRole('heading',{name:'分页消息 '+suffix+' 06',exact:true}).count()===0,'unread pagination retains its position after marking the cursor message read');
 await st.getByLabel('仅查看未读消息').uncheck();
 await st.getByRole('heading',{name:'分页消息 '+suffix+' 55',exact:true}).waitFor();
 await st.getByRole('button',{name:'加载更多',exact:true}).click();
 await older.waitFor();
 const loadedBeforeAll=await st.locator('.notification-entry').count();
 await st.getByRole('button',{name:'全部标为已读',exact:true}).click();
 await st.getByText('未读消息 0 条',{exact:true}).waitFor();
 check(await st.locator('.notification-entry').count()===loadedBeforeAll,'marking all messages read preserves loaded pages');
 await st.getByText('未读消息 0 条',{exact:true}).waitFor();
 check(await st.locator('.nav-unread').count()===0,'unread badge updates after reading');
 await st.getByLabel('仅查看未读消息').check();
 await st.getByText('暂无消息。',{exact:true}).waitFor();
 sql("INSERT INTO user_notifications(user_id,event_key,kind,title,body) VALUES ('"+users.student+"','layout-"+suffix+"-refresh','announcement','刷新测试 "+suffix+"','测试正文')");
 await st.getByRole('button',{name:'刷新',exact:true}).click();
 await st.getByRole('heading',{name:'刷新测试 '+suffix,exact:true}).waitFor();
 await st.route(url=>url.pathname==='/api/v1/notifications'&&url.searchParams.has('unread'),route=>route.fulfill({status:503,json:{error:'无法刷新未读消息'}}),{times:1});
 await st.getByRole('button',{name:'全部标为已读',exact:true}).click();
 await st.getByRole('alert').filter({hasText:'无法刷新未读消息'}).waitFor();
 check(!await st.locator('.notification-entry').count()&&await st.getByText('未读消息 0 条',{exact:true}).isVisible(),'a failed refresh retains the confirmed read-all result');
 await st.getByRole('button',{name:'刷新',exact:true}).click();
 await st.getByText('暂无消息。',{exact:true}).waitFor();
 await checkLateInboxResponses(st);
 const readId=sql("INSERT INTO user_notifications(user_id,event_key,kind,title,body) VALUES ('"+users.student+"','layout-"+suffix+"-pending','announcement','待处理消息 "+suffix+"','测试正文') RETURNING id");
 await st.getByRole('button',{name:'刷新',exact:true}).click();
 const pendingEntry=st.locator('.notification-entry').filter({has:st.getByRole('heading',{name:'待处理消息 '+suffix,exact:true})});
 const readPath='**/notifications/'+readId+'/read';
 let finishRead;
 const readGate=new Promise(resolve=>{finishRead=resolve;});
 await st.route(readPath,async route=>{await readGate;await route.continue();},{times:1});
 try{
  const started=st.waitForRequest(readPath);
  await pendingEntry.getByRole('button',{name:'标为已读',exact:true}).click();
  await started;
  await st.locator('#workspace-navigation .nav:has(.site-nav-title)').click();
  await st.getByRole('button',{name:'消息中心',exact:true}).click();
  await pendingEntry.getByRole('button',{name:'标为已读',exact:true}).waitFor();
  finishRead();
  await pendingEntry.locator('small.muted').filter({hasText:/ · 已读$/}).waitFor();
  check(await st.getByText('未读消息 0 条',{exact:true}).isVisible(),'returning to the inbox reflects a previously submitted read');
 }finally{finishRead();}

 await tab(p,'功能开关');
 await p.getByRole('checkbox',{name:/^讨论/}).uncheck();
 await p.getByText('功能设置已保存。',{exact:true}).waitFor();
 check(!(await api('admin','/features')).modules.find(v=>v.id==='discussion').enabled,'site module disabled');
 await snap(p,'10-site-modules');
 const teacherClassRoute=t.url();
 await t.reload();
 await t.getByRole('tab',{name:'学习与成绩统计',exact:true,selected:true}).waitFor();
 check(t.url()===teacherClassRoute&&new URL(t.url()).searchParams.get('class')===classId,'teacher reload preserves the classroom route');
 await tab(t,'教学班设置');
 const moduleDisclosure=t.getByText('教学模块与功能',{exact:true});
 await moduleDisclosure.waitFor();
 const moduleSettings=moduleDisclosure.locator('..');
 check(!await moduleSettings.evaluate(details=>details.open),'classroom module controls start collapsed');
 await moduleDisclosure.click();
 const classDiscussion=moduleSettings.getByRole('checkbox',{name:/^讨论/});
 await moduleSettings.getByRole('checkbox',{name:/^讨论.*学校已停用/}).waitFor();
 check(await t.getByRole('tab',{name:'自由讨论',exact:true}).count()===0,'school-disabled module hidden in classroom');
 await classDiscussion.uncheck();
 await moduleSettings.getByRole('status').filter({hasText:'功能设置已保存。'}).waitFor();
 await snap(t,'11-course-modules');
 await p.getByRole('checkbox',{name:/^讨论/}).check();
 await p.getByText('功能设置已保存。',{exact:true}).waitFor();
 const inboxRoute=st.url();
 await st.reload();
 await st.getByRole('heading',{name:'消息中心',exact:true}).waitFor();
 check(st.url()===inboxRoute&&new URL(st.url()).searchParams.get('view')==='notifications','student reload preserves the notification route');
 await st.locator('#workspace-navigation .nav:has(.site-nav-title)').click();
 await st.locator('.class-card').filter({hasText:className}).click();
 await tab(st,'课程与资料');
 check(await st.getByRole('tab',{name:'自由讨论',exact:true}).count()===0,'course-disabled module hidden after school reenables it');
 await classDiscussion.check();
 await moduleSettings.getByRole('status').filter({hasText:'功能设置已保存。'}).waitFor();
 await t.getByRole('tab',{name:'自由讨论',exact:true}).waitFor();
 await checkDiscussionPagination(t);
 await tab(t,'作业与考试');
 await t.getByRole('button',{name:'作答与安全模式',exact:true}).click();
 await t.getByRole('checkbox',{name:'选择全部已提交作答',exact:true}).check();
 await t.getByRole('button',{name:'重新评分所选作答',exact:true}).click();
 await t.getByText(/已重新评分 1 份作答/).waitFor();
 check(sql("SELECT grading_revision FROM attempts WHERE id='"+attemptId+"'")==='2','selected regrade increments grading revision');
 check(sql("SELECT score FROM attempts WHERE id='"+attemptId+"'")==='100','selected regrade recalculates objective score');
 await t.getByRole('button',{name:'重新评分全部作答',exact:true}).click();
 await t.getByText(/已重新评分 1 份作答/).waitFor();
 check(sql("SELECT grading_revision FROM attempts WHERE id='"+attemptId+"'")==='3','all-attempt regrade increments grading revision');
 await snap(t,'12-batch-regrade');
 await tab(p,'公告与邮件');
 const preferencesRoute='**/api/v1/admin/email-preferences';
 const unavailablePreferences=route=>route.fulfill({status:503,json:{error:'Service unavailable'}});
 await p.route(preferencesRoute,unavailablePreferences);
 await tab(p,'邮件通知类型');
 await p.getByRole('alert').filter({hasText:'Service unavailable'}).waitFor();
 await p.unroute(preferencesRoute,unavailablePreferences);
 await p.getByRole('button',{name:'重新加载',exact:true}).click();
 await p.getByRole('checkbox',{name:'成绩更新',exact:true}).uncheck();
 await p.getByText('邮件通知设置已保存。',{exact:true}).waitFor();
 await st.getByRole('button',{name:'个人资料',exact:true}).click();
 await st.getByRole('checkbox',{name:/^成绩更新.*学校已停用/}).uncheck();
 await st.getByText('邮件通知设置已保存。',{exact:true}).waitFor();
 check(!(await api('student','/me/email-preferences')).personal.grade,'personal preference persisted');
 await snap(st,'13-personal-mail-preferences');
 await p.getByRole('checkbox',{name:'成绩更新',exact:true}).check();
 await p.getByText('邮件通知设置已保存。',{exact:true}).waitFor();
 await checkDelegatedScheduling();
 await checkDelegatedConfiguration();
 for(const client of [admin,teacher,student]){check(client.errors.length===0,'no browser runtime errors: '+client.errors.join(';'));await client.context.close();}
 console.log('PLATFORM_MANAGEMENT_CHECKS:'+checks);
}
main().catch(error=>{console.error(error.stack||error);process.exitCode=1;}).finally(async()=>{
 try{
  sql("DELETE FROM jobs WHERE id IN ('"+jobIds.join("','")+"'); UPDATE scheduled_tasks SET enabled=true,interval_seconds=NULL,run_requested=false WHERE task_key='storage_snapshot'; UPDATE job_scheduling SET paused=false WHERE kind='document'");
  sql("DELETE FROM audit_log WHERE details->>'job_id'='"+taskId+"' OR details->>'asset_id'='"+fileId+"'; DELETE FROM jobs WHERE id='"+taskId+"'; DELETE FROM item_revisions WHERE item_id='"+fileItem+"'; DELETE FROM items WHERE id='"+fileItem+"'; DELETE FROM collections WHERE id='"+fileCollection+"'; DELETE FROM assets WHERE id='"+fileId+"';");
  sql("DELETE FROM managed_template_active WHERE (family,category,version) IN (SELECT family,category,version FROM managed_template_versions WHERE created_by='"+users.admin+"'); DELETE FROM managed_template_versions WHERE created_by='"+users.admin+"';");
  sql("DELETE FROM user_notifications WHERE user_id='"+users.student+"' AND event_key LIKE 'layout-"+suffix+"-%'; DELETE FROM members WHERE class_id='"+layoutClassId+"'; DELETE FROM classes WHERE id='"+layoutClassId+"'; DELETE FROM users WHERE username LIKE 'export-"+suffix+"-%'");
  sql("DELETE FROM ai_daily_quotas WHERE subject='"+users.student+"'; DELETE FROM ai_model_assignments WHERE provider_id IN (SELECT id FROM ai_model_providers WHERE name='"+providerName+"'); DELETE FROM ai_model_providers WHERE name='"+providerName+"'; DELETE FROM system_settings WHERE key IN ('smtp','features','email_preferences'); DELETE FROM sessions WHERE user_id IN ('"+roles.map(r=>users[r]).join("','")+"');");
 }catch(error){console.error(error);}
 await browser?.close();
});
