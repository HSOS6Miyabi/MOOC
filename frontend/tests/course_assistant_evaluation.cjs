'use strict';
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
const {chromium} = require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE || 'playwright');
const {createCapture} = require('./visual_capture.cjs');
const origin = process.env.SMARTCOURSE_UI_ORIGIN || 'http://localhost:5174';
const database = process.env.DATABASE_URL;
assert(database, 'DATABASE_URL required');
const roles = ['teacher','a','b','c','outsider'];
const names = {teacher:'陈老师',a:'学生甲',b:'学生乙',c:'学生丙',outsider:'班外成员'};
const users = Object.fromEntries(roles.map(r=>[r,randomUUID()]));
const tokens = Object.fromEntries(roles.map(r=>[r,randomUUID()]));
const classId = randomUUID(), collection = randomUUID(), item = randomUUID();
const className = 'Java 综合评价专项 '+classId.slice(0,8);
const classPath = '/classes/'+classId;
const lit = v=>"'"+String(v).replace(/'/g,"''")+"'";
const sql = s=>execFileSync('psql',[database,'-v','ON_ERROR_STOP=1','-Atq','-c',s],{encoding:'utf8'});
const capture = createCapture('course-assistant-evaluation');
const pages = {}, errors = [];
let browser, checks=0;
function check(value, message) { assert(value,message); checks++; console.log('[check] '+message); }
async function api(role, route, method='GET', body, expected=200) {
  const response = await fetch(origin+'/api/v1'+route,{method,headers:{cookie:'smartcourse_session='+tokens[role],origin,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const data=await response.json();
  assert.equal(response.status,expected,method+' '+route+' '+JSON.stringify(data));
  checks++;
  return data;
}
async function classroom(role) {
  const context = await browser.newContext({viewport:{width:1440,height:900}});
  await context.addCookies([{name:'smartcourse_session',value:tokens[role],url:origin,httpOnly:true,sameSite:'Lax'}]);
  const page=await context.newPage();
  page.setDefaultTimeout(20000);
  pages[role]=page;
  page.on('pageerror',error=>errors.push(role+': '+error.message));
  await page.goto(origin);
  await page.locator('.class-card').filter({hasText:className}).click();
  return page;
}
async function tab(page,name) {await page.getByRole('tab',{name,exact:true}).click();}
async function snap(page,name,width=1440,height=900,preview=false) {
  await page.setViewportSize({width,height});
  await page.evaluate(async()=>{await document.fonts.ready;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});
  await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth+1);
  check(await page.evaluate(()=>Array.from(document.querySelectorAll('dialog[open],[role="dialog"],.ai-window')).filter(e=>e.getBoundingClientRect().width>0).every(e=>{const r=e.getBoundingClientRect();return r.left>=-2&&r.top>=-2&&r.right<=innerWidth+2&&r.bottom<=innerHeight+2;})),name+' dialogs fit viewport');
  await capture(page,name);
  if(preview){
    const base64=(await page.screenshot({type:'jpeg',quality:48,animations:'disabled'})).toString('base64');
    for(let i=0;i<base64.length;i+=6000)console.log('VISION:'+name+':'+base64.slice(i,i+6000));
  }
}
async function checkCsv(page,expected) {
  const download=page.waitForEvent('download');
  await page.getByRole('button',{name:'导出 CSV',exact:true}).click();
  const path=await (await download).path();
  check(fs.readFileSync(path,'utf8').includes(expected),'CSV download contains '+expected);
}
async function send(page,question) {
  const region=page.locator('.ai-window[aria-label="问 AI"]');
  const input=region.getByLabel('向 AI 提问');
  await input.fill(question);
  const response=page.waitForResponse(r=>r.url().includes('/messages/stream')&&r.request().method()==='POST');
  await region.getByRole('button',{name:'发送问题'}).click();
  check((await response).ok(),'assistant response HTTP success');
  await region.locator('.ai-message.assistant p').last().waitFor();
  await page.waitForFunction(()=>!document.querySelector('.ai-window textarea[aria-label="向 AI 提问"]')?.disabled);
}
async function review(page,button,score,comment,photo) {
  await button.click();
  const dialog=page.getByRole('dialog');
  await dialog.getByLabel('知识与方法',{exact:true}).fill(String(score));
  await dialog.getByLabel('分析与表达',{exact:true}).fill(String(score));
  await dialog.getByLabel('评价意见').fill(comment);
  if(photo)await snap(page,photo,393,852,true);
  await dialog.getByRole('button',{name:'提交评价',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  await page.getByText('评价已保存。',{exact:true}).waitFor();
}
async function main(){
  sql('BEGIN; INSERT INTO users(id,username,display_name,platform_role) VALUES '+roles.map(r=>'('+[users[r],'eval-'+users[r].slice(0,12),names[r],r==='teacher'?'teacher':'student'].map(lit).join(',')+')').join(',')+'; INSERT INTO sessions(token,user_id,expires_at) VALUES '+roles.map(r=>'('+lit(tokens[r])+','+lit(users[r])+",now()+interval '1 day')").join(',')+'; INSERT INTO classes(id,owner_id,name) VALUES('+[classId,users.teacher,className].map(lit).join(',')+'); INSERT INTO members(class_id,user_id,role,status,joined_at) VALUES '+roles.filter(r=>r!=='outsider').map(r=>'('+[classId,users[r],r==='teacher'?'teacher':'student','active'].map(lit).join(',')+',now())').join(',')+'; INSERT INTO collections(id,owner_id,kind,name,published) VALUES('+[collection,users.teacher,'course','Java 学习资源'].map(lit).join(',')+',true); INSERT INTO class_collections(class_id,collection_id,linked_at) VALUES('+[classId,collection].map(lit).join(',')+',now()); INSERT INTO items(id,collection_id,title,kind,body_markdown,reading_seconds) VALUES('+[item,collection,'循环终止条件','content','Java 循环需要检查终止条件，避免无限循环。'].map(lit).join(',')+',1); COMMIT;');
  const assessment={title:'Java 综合评价作业',mode:'homework',published:true,config:{max_attempts:2,release_scores:false,closes_at:new Date(Date.now()+3600000).toISOString()},questions:[{id:'q1',type:'single',prompt:'Java 循环的关键条件？',options:[{id:'A',text:'终止条件'},{id:'B',text:'变量名'}],answer:'A',points:10},{id:'q2',type:'open',prompt:'解释循环检查思路',points:10}]};
  const aid=(await api('teacher',classPath+'/assessments','POST',assessment)).id;
  const assessmentPath='/assessments/'+aid, evaluationPath=assessmentPath+'/evaluation';
  const attempts={};
  for(const r of ['a','b','c']){
    const id=(await api(r,assessmentPath+'/start','POST',{})).attempt_id;
    attempts[r]=id;
    const attempt=await api(r,'/attempts/'+id);
    await api(r,'/attempts/'+id+'/submit','POST',{version:attempt.version,answers:{q1:r==='c'?'B':'A',q2:'先确定循环不变量，再检查退出条件。'}});
  }
  browser=await chromium.launch({headless:true});
  const teacher=await classroom('teacher');
  const usageRoute=url=>url.pathname==='/api/v1'+classPath+'/assistant-usage';
  const unavailableUsage=route=>route.fulfill({status:503,json:{error:'Service unavailable'}});
  await teacher.route(usageRoute,unavailableUsage);
  await tab(teacher,'AI 助教管理');
  await teacher.locator('.assistant-center').getByRole('alert').filter({hasText:'Service unavailable'}).waitFor();
  await teacher.unroute(usageRoute,unavailableUsage);
  await tab(teacher,'助教设置');
  await teacher.getByLabel('助教名称').waitFor();
  check(await teacher.getByLabel('助教名称').isEnabled(),'settings remain editable when usage request fails');
  await teacher.getByLabel('助教名称').fill('Java 学习助教');
  await teacher.getByLabel('欢迎语').fill('欢迎来到 Java 课程，有问题请告诉我。');
  await teacher.getByLabel('课程教学要求').fill('结合当前课程内容，先解释概念，再提供调试提示。');
  await teacher.getByRole('button',{name:'保存助教设置'}).click();
  await teacher.getByText('课程助教设置已保存。',{exact:true}).waitFor();
  await snap(teacher,'01-assistant-settings',1440,900,true);
  await teacher.getByLabel('助教名称').fill('未保存的名称');
  const assistantSettingsTab=teacher.getByRole('tab',{name:'助教设置',exact:true});
  teacher.once('dialog',d=>d.dismiss());
  await assistantSettingsTab.press('Home');
  check(await assistantSettingsTab.evaluate(e=>e===document.activeElement&&e.getAttribute('aria-selected')==='true'),'cancelled assistant tab navigation retains selection and focus');
  teacher.once('dialog',d=>d.dismiss());
  await tab(teacher,'多主体评价');
  check(await teacher.getByLabel('助教名称').inputValue()==='未保存的名称','assistant unsaved changes protected');
  await teacher.getByRole('button',{name:'取消修改'}).click();
  const settings=await api('teacher',classPath+'/assistant');
  check(settings.name==='Java 学习助教','class assistant configuration persisted');
  check(!('instructions' in await api('a',classPath+'/assistant')),'student cannot read teacher instructions');
  await api('a',classPath+'/assistant','PATCH',settings,403);
  await api('a',classPath+'/assistant-usage', 'GET',undefined,403);
  await api('outsider',classPath+'/assistant','GET',undefined,403);
  await api('teacher',classPath+'/assistant','PATCH',{...settings,enabled:false});
  check(!(await api('a',classPath+'/assistant')).available,'paused assistant unavailable to student');
  await api('a','/assistant/conversations','POST',{class_id:classId},400);
  await api('teacher',classPath+'/assistant','PATCH',settings);
  const a=await classroom('a');
  // Students enter the only visible course collection without first clicking its card.
  const allCollections=a.getByRole('button',{name:'← 全部集合',exact:true});
  await a.locator('.section-actions').filter({has:allCollections}).getByText('Java 学习资源',{exact:true}).waitFor();
  await a.getByRole('navigation',{name:'课程章节'}).getByRole('button',{name:/循环终止条件/}).click();
  await a.getByRole('button',{name:'问 AI',exact:true}).click();
  const region=a.locator('.ai-window[aria-label="问 AI"]');
  await region.getByText('Java 学习助教',{exact:true}).waitFor();
  await region.getByRole('button',{name:'附加报错或代码'}).click();
  await region.getByLabel('选中文本',{exact:true}).fill('循环需要检查终止条件');
  const effortButton=region.getByRole('button',{name:'思考强度',exact:true});
  await effortButton.click();
  const effortSlider=region.getByRole('slider',{name:'调节思考强度',exact:true});
  await effortSlider.waitFor();
  const initialEffort=await effortSlider.inputValue();
  await effortSlider.press('ArrowRight');
  check(await effortSlider.inputValue()!==initialEffort,'reasoning slider changes effort with the keyboard');
  await region.getByRole('button',{name:'高',exact:true}).click();
  check(await effortButton.getAttribute('aria-expanded')==='false','choosing an effort closes the selector');
  const assistantRequest=a.waitForRequest(request=>request.url().includes('/messages/stream')&&request.method()==='POST');
  await send(a,'Java 循环条件怎样理解？');
  check((await assistantRequest).postDataJSON().reasoning_effort==='high','selected reasoning effort is sent with the question');
  const reasoning=region.locator('details.ai-reasoning').last();
  await reasoning.waitFor();
  check(await reasoning.evaluate(el=>!el.open),'reasoning collapsed by default');
  check(!(await region.locator('.ai-message.assistant p').last().innerText()).includes('模型推理测试'),'reasoning excluded from answer');
  await reasoning.locator('summary').click();
  check(await reasoning.locator('pre').isVisible(),'reasoning can be expanded');
  check((await reasoning.locator('pre').innerText()).includes('模型推理测试'),'reasoning displayed separately');
  await reasoning.locator('summary').click();
  await region.getByText('已附带 1 项上下文',{exact:true}).waitFor();
  check((await region.locator('.ai-sources').innerText()).includes('循环终止条件'),'course reference displayed');
  await snap(a,'02-context-answer',1440,900,true);
  await send(a,'结合上一轮选中的文本，怎样检查循环？');
  const modelStats=await (await fetch('http://127.0.0.1:18315/__stats')).json();
  const prior=modelStats.lastGenerationMessages.filter(m=>m.role==='user').slice(0,-1);
  check(prior.some(m=>String(m.content).includes('循环需要检查终止条件')),'previous attachments included in follow-up model context');
  await region.getByLabel('向 AI 提问').fill('尚未发送的问题');
  a.once('dialog',d=>d.dismiss());
  await region.getByRole('button',{name:'开始新对话'}).click();
  check(await region.getByLabel('向 AI 提问').inputValue()==='尚未发送的问题','canceling a new conversation retains the unsent question');
  await region.getByLabel('向 AI 提问').clear();
  await region.getByRole('button',{name:'开始新对话'}).click();
  await send(a,'请直接给出循环题的完整答案');
  await region.getByRole('button',{name:'历史会话'}).click();
  await region.locator('.ai-history-select').filter({hasText:'Java 循环条件怎样理解'}).waitFor();
  await snap(a,'03-mobile-history',393,852,true);
  const stored=await api('a',classPath+'/assistant-conversations?item_id='+item);
  const restoreId=stored.items.find(row=>row.title.includes('Java 循环条件怎样理解')).id;
  const restorePath='**/api/v1/assistant/conversations/'+restoreId;
  let releaseRestore;
  const restoreGate=new Promise(resolve=>{releaseRestore=resolve;});
  await a.route(restorePath,async route=>{await restoreGate;await route.continue();},{times:1});
  try{
    const started=a.waitForRequest(restorePath);
    await region.locator('.ai-history-select').filter({hasText:'Java 循环条件怎样理解'}).click();
    await started;
    check(await region.getByRole('button',{name:'历史会话',exact:true}).isDisabled(),'history cannot be hidden while a conversation is opening');
    check(await region.getByRole('button',{name:'关闭 AI',exact:true}).isDisabled(),'assistant close is disabled during history operations');
    await a.keyboard.press('Escape');
    check(await region.locator('.ai-history').isVisible(),'Escape does not interrupt a pending history operation');
  }finally{releaseRestore();}
  await region.getByText('已附带 1 项上下文',{exact:true}).waitFor();
  await region.getByText('查看附加内容',{exact:true}).click();
  check(await region.getByText('循环需要检查终止条件',{exact:true}).isVisible(),'restored attachment text available');
  await snap(a,'04-mobile-restored',393,852,true);
  const history=await api('a',classPath+'/assistant-conversations?item_id='+item);
  check(history.items.length===2,'two scoped persistent conversations');
  check((await api('b',classPath+'/assistant-conversations?item_id='+item)).items.length===0,'private conversation list');
  await api('b','/assistant/conversations/'+history.items[0].id,'GET',undefined,404);
  await api('outsider',classPath+'/assistant-conversations?item_id='+item,'GET',undefined,403);
  await region.getByRole('button',{name:'关闭 AI'}).click();
  const dify={enabled:true,mode:'dataset',base_url:'http://127.0.0.1:18315/v1',dataset_id:'1849eff1-451e-4f43-b48f-b22f15f2987a',api_key:'fixture-course',inputs:{}};
  await api('teacher',classPath+'/dify','PATCH',dify);
  const datasetConversation=(await api('b','/assistant/conversations','POST',{class_id:classId,item_id:item})).id;
  const datasetAnswer=await api('b','/assistant/conversations/'+datasetConversation+'/messages','POST',{content:'请解释循环的终止条件。'});
  check(datasetAnswer.sources.some(source=>source.title==='Dify 教学讲义'),'Dify dataset citation');
  await api('teacher',classPath+'/dify','PATCH',{...dify,mode:'chat',dataset_id:null,inputs:{course:'Java'}});
  const chatConversation=(await api('c','/assistant/conversations','POST',{class_id:classId,assessment_id:aid})).id;
  const chatAnswer=await api('c','/assistant/conversations/'+chatConversation+'/messages','POST',{content:'请解释如何检查循环条件。'});
  check(chatAnswer.sources.some(source=>source.title==='Dify 应用讲义'),'Dify chat citation with assignment context');
  const usage=await api('teacher',classPath+'/assistant-usage?days=7');
  check(usage.questions===5&&usage.users===3&&usage.conversations===4&&usage.answered===4&&usage.refused===1&&usage.with_context===5&&usage.contexts.course===4&&usage.contexts.assessment===1&&usage.daily.length===7,'usage aggregation and response classification');
  check(!JSON.stringify(usage).includes('请直接给出循环题的完整答案')&&!JSON.stringify(usage).includes('循环需要检查终止条件'),'analytics do not disclose message text');
  await tab(teacher,'使用统计');
  await teacher.getByLabel('统计时段',{exact:true}).selectOption('7');
  await teacher.getByRole('button',{name:'刷新',exact:true}).click();
  await teacher.getByText('学生甲',{exact:true}).waitFor();
  await snap(teacher,'05-assistant-statistics',1440,900,true);
  await checkCsv(teacher,'学生甲');
  await snap(teacher,'06-mobile-statistics',393,852,true);
  await teacher.setViewportSize({width:1440,height:900});
  await tab(teacher,'多主体评价');
  await teacher.getByLabel('选择评价作业或实验').selectOption(aid);
  await teacher.getByLabel('评价标准（每行一项）').fill('知识与方法\n分析与表达');
  await teacher.getByLabel('教师评价（%）').fill('41');
  check(await teacher.getByRole('button',{name:'保存评价设置'}).isDisabled(),'invalid weight sum cannot be saved in UI');
  teacher.once('dialog',d=>d.dismiss());
  await tab(teacher,'AI 助教管理');
  check(await teacher.getByLabel('教师评价（%）').inputValue()==='41','evaluation unsaved changes protected');
  await teacher.getByLabel('教师评价（%）').fill('40');
  await teacher.getByRole('button',{name:'保存评价设置'}).click();
  await teacher.getByText('评价设置已保存。',{exact:true}).waitFor();
  await snap(teacher,'07-evaluation-settings',1440,900,true);
  let data=await api('teacher',evaluationPath);
  const policy=data.policy;
  await api('teacher',evaluationPath,'PATCH',{...policy,weights:{...policy.weights,teacher:41}},400);
  await api('a',evaluationPath,'PATCH',policy,403);
  await api('teacher',evaluationPath,'POST',{action:'open',version:policy.version},400);
  await api('teacher',assessmentPath,'PATCH',{...assessment,config:{...assessment.config,closes_at:new Date(Date.now()-1000).toISOString()}});
  teacher.once('dialog',d=>d.accept());
  await teacher.getByRole('button',{name:'开放评价',exact:true}).click();
  await teacher.getByText('评价已开放。',{exact:true}).waitFor();
  data=await api('teacher',evaluationPath);
  check(data.items.length===3&&data.items.every(i=>i.result.peer_expected===1),'balanced peer assignments');
  await api('teacher',evaluationPath,'POST',{action:'publish',version:data.policy.version},400);
  await api('teacher',assessmentPath,'PATCH',assessment,400);
  await api('outsider',evaluationPath,'GET',undefined,403);
  for(const r of ['a','b','c']){
    const student=pages[r]||await classroom(r);
    if(r==='a')await student.setViewportSize({width:393,height:852});
    await tab(student,'多主体评价');
    await student.getByLabel('选择评价作业或实验').selectOption(aid);
    const own=await api(r,evaluationPath);
    const self=own.items.find(i=>i.kind==='self'),peer=own.items.find(i=>i.kind==='peer');
    check(self.target_id===attempts[r]&&peer.target_id!==self.target_id&&!self.result,'self and peer assignment, unpublished score isolation');
    const forbidden=Object.values(attempts).find(id=>id!==self.target_id&&id!==peer.target_id);
    await api(r,evaluationPath+'/'+forbidden,'GET',undefined,403);
    check(own.items.every(i=>!('avatar_asset_id' in i)&&!('name' in i)&&!('user_id' in i)),'anonymous evaluation task responses omit student identity and avatar');
    const detail=await api(r,evaluationPath+'/'+peer.target_id);
    check(detail.kind==='peer'&&!('answer' in detail.submission.questions[0])&&!('user_id' in detail.submission)&&!('avatar_asset_id' in detail.submission)&&!('avatar_asset_id' in detail),'anonymous peer review, correct answer hidden');
    await api(r,evaluationPath+'/reviews','POST',{target_id:peer.target_id,scores:[101,70]},400);
    if(r==='a')await snap(student,'08-student-tasks',393,852);
    await review(student,student.getByRole('button',{name:'开始自评',exact:true}),80,'反思：需要进一步检查边界条件。');
    await review(student,student.getByRole('button',{name:'开始互评',exact:true}),70,'建议补充循环结束条件的例子。',r==='a'?'09-mobile-peer-review':undefined);
    check((await api(r,evaluationPath)).items.every(i=>i.completed),'student self and peer review saved');
  }
  await teacher.getByRole('button',{name:'刷新',exact:true}).click();
  for(const r of ['a','b','c'])await review(teacher,teacher.locator('.evaluation-student').filter({hasText:names[r]}).getByRole('button',{name:'填写教师评价'}),90,'教师建议：明确不变量并验证退出条件。');
  data=await api('teacher',evaluationPath);
  for(const r of ['a','b','c']){
    const result=data.items.find(i=>i.target_id===attempts[r]).result;
    check(result.final_score===(r==='c'?58:88)&&result.missing.length===0,'weighted result '+r);
  }
  teacher.once('dialog',d=>d.accept());
  await teacher.getByRole('button',{name:'公布综合成绩',exact:true}).click();
  await teacher.getByText('综合成绩已公布。',{exact:true}).waitFor();
  await teacher.locator('.evaluation-student-list').evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
  check(await teacher.locator('.evaluation-student-list').evaluate(el=>el.getBoundingClientRect().height<460),'compact desktop results list');
  await snap(teacher,'10-teacher-results',1440,900,true);
  await checkCsv(teacher,'"88"');
  await snap(teacher,'12-mobile-teacher-results',393,852,true);
  await a.getByRole('button',{name:'刷新',exact:true}).click();
  await a.getByText('我的综合成绩',{exact:true}).waitFor();
  await a.getByText('教师建议：明确不变量并验证退出条件。',{exact:true}).waitFor();
  await a.getByText('我的综合成绩',{exact:true}).evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
  check(await a.locator('.evaluation-total strong').evaluate(el=>{const r=el.getBoundingClientRect();return el.textContent==='88'&&r.top>=0&&r.bottom<=innerHeight;}),'mobile published comprehensive grade visible');
  await snap(a,'11-mobile-published-result',393,852,true);
  const result=(await api('a',evaluationPath)).items.find(i=>i.kind==='self').result;
  check(result.final_score===88,'published weighted score visible');
  await api('a',evaluationPath+'/reviews','POST',{target_id:attempts.a,scores:[100,100]},400);
  const original=await api('a',assessmentPath+'/attempts');
  const originalAttempt=original.items.find(i=>i.id===attempts.a);
  check(originalAttempt.evaluation_score===88&&originalAttempt.score==null,'comprehensive score independent from original grade');
  // Add a wrong-policy row only in this synthetic fixture. The primary key
  // allows it, but the roster must not see it or fail on two published rows.
  const other=(await api('teacher',classPath+'/assessments','POST',{...assessment,title:'Roster scope fixture'})).id;
  sql('BEGIN; INSERT INTO evaluation_policies(assessment_id,weights,rubric,peer_count,state) SELECT '+lit(other)+",weights,rubric,peer_count,'published' FROM evaluation_policies WHERE assessment_id="+lit(aid)+'; INSERT INTO evaluation_participants(assessment_id,attempt_id,user_id,submission,result) VALUES ('+[other,attempts.a,users.a,'{}','{"final_score":47}'].map(lit).join(',')+'); COMMIT;');
  const scoped=(await api('a',assessmentPath+'/attempts')).items;
  check(scoped.length===1&&scoped[0].id===attempts.a&&scoped[0].evaluation_score===88&&scoped[0].score==null,'published roster stays scoped to the own attempt and assessment');
  const managed=(await api('teacher',assessmentPath+'/attempts')).items;
  check(managed.length===3&&managed.find(i=>i.id===attempts.a).evaluation_score===88,'teacher roster excludes grades from another assessment policy');
  check(errors.length===0,'no browser JavaScript errors: '+errors.join('; '));
  console.log('COURSE_ASSISTANT_EVALUATION_PASSED '+checks+' checks');
}
main().catch(async e=>{
  console.error(e);
  for(const [name,page] of Object.entries(pages))try{console.error(name,(await page.locator('body').innerText()).slice(0,2400));await capture(page,'failure-'+name);}catch{}
  process.exitCode=1;
}).finally(async()=>{
  if(browser)await browser.close();
  const cls=lit(classId), ids=roles.map(r=>lit(users[r])).join(',');
  sql('BEGIN; DELETE FROM evaluation_policies WHERE assessment_id IN (SELECT id FROM assessments WHERE class_id='+cls+'); DELETE FROM ai_messages WHERE conversation_id IN (SELECT id FROM ai_conversations WHERE class_id='+cls+'); DELETE FROM ai_conversations WHERE class_id='+cls+'; DELETE FROM exam_events WHERE attempt_id IN (SELECT t.id FROM attempts t JOIN assessments a ON a.id=t.assessment_id WHERE a.class_id='+cls+'); DELETE FROM attempts WHERE assessment_id IN (SELECT id FROM assessments WHERE class_id='+cls+'); DELETE FROM assessments WHERE class_id='+cls+'; DELETE FROM progress WHERE class_id='+cls+'; DELETE FROM learning_events WHERE class_id='+cls+'; DELETE FROM audit_log WHERE class_id='+cls+'; DELETE FROM class_collections WHERE class_id='+cls+'; DELETE FROM items WHERE collection_id='+lit(collection)+'; DELETE FROM collections WHERE id='+lit(collection)+'; DELETE FROM members WHERE class_id='+cls+'; DELETE FROM classes WHERE id='+cls+'; DELETE FROM sessions WHERE user_id IN ('+ids+'); DELETE FROM users WHERE id IN ('+ids+'); COMMIT;');
});
