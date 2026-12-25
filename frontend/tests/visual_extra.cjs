'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createCapture} = require('./visual_capture.cjs');
const {chromium} = require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE || 'playwright');

async function main(){
 const config=JSON.parse(fs.readFileSync(process.env.SMARTCOURSE_UI_CONFIG,'utf8'));
 const flow=JSON.parse(fs.readFileSync(process.env.SMARTCOURSE_UI_RESULT,'utf8'));
 const names=flow.fixtureNames, ids=flow.ids;
 const desktop=createCapture('extra-desktop'),mobile=createCapture('extra-mobile');
 const browser=await chromium.launch({headless:true});
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-visual-'));
 const video=path.join(root,'教学示例.mp4');
 const results=[], failures=[], editorPerformance={};
 const check=(name,value)=>{assert.ok(value,name);results.push(name);};
 async function addCourseMarkdown(teacher){
  await teacher.getByRole('button',{name:'添加正文',exact:true}).click();
  const block=teacher.locator('.course-block-card[data-block-kind="markdown"]');
  const editor=block.locator('[aria-label="editable markdown"]');
  await editor.waitFor({state:'visible'});
  return editor;
 }
 async function rolePage(role){
  const context=await browser.newContext({viewport:{width:1440,height:900},permissions:['clipboard-read','clipboard-write']});
  if(role)await context.addCookies([{name:'smartcourse_session',value:config.users[role].session,url:config.origin,httpOnly:true,sameSite:'Lax'}]);
  await context.addInitScript(()=>performance.setResourceTimingBufferSize(5000));
  const page=await context.newPage();page.setDefaultTimeout(20000);
  await page.goto(config.origin);
  await page.locator(role?'.shell':'.login').waitFor();
  return page;
 }
 async function geometry(page,name){
  // Let responsive media queries, React updates and chart resizing complete.
  await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth+1,{},{timeout:5000});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const g=await page.evaluate(()=>({w:innerWidth,doc:document.documentElement.scrollWidth}));
  check(name+' has no page overflow',g.doc<=g.w+1);
 }
 async function inspectImage(page,name){
  const encoded=(await page.screenshot({type:'jpeg',quality:52,fullPage:false})).toString('base64');
  const parts=encoded.match(/.{1,6000}/g)||[];
  for(let i=0;i<parts.length;i++)console.log('MOOC_VISUAL '+name+' '+(i+1)+'/'+parts.length+' '+parts[i]);
 }
 async function snap(page,name,target){
  await page.setViewportSize({width:1440,height:900});
  if(target)await target.scrollIntoViewIfNeeded();
  await geometry(page,name+' desktop');await desktop(page,name);
  if(/^(24a|26[ac]|29[abc]|30[ab]|31[abc]|32[abc])-/.test(name))await inspectImage(page,name+'-desktop');
  await page.setViewportSize({width:390,height:720});
  if(target)await target.scrollIntoViewIfNeeded();
  await geometry(page,name+' mobile');await mobile(page,name);
  if(/^(24a|26[ac]|29[abc]|30[ab]|31[abc]|32[abc])-/.test(name))await inspectImage(page,name+'-mobile');
  await page.setViewportSize({width:1440,height:900});
 }
 async function sourceResources(page){
  return page.evaluate(()=>performance.getEntriesByType('resource').filter(entry=>/\/(?:DesktopCodeEditor|MobileCodeEditor)(?:[.-]|$)/.test(new URL(entry.name).pathname)).map(entry=>({name:new URL(entry.name).pathname,transferBytes:entry.transferSize,encodedBytes:entry.encodedBodySize,durationMs:Math.round(entry.duration)})));
 }
 async function waitSource(code){
  await code.scrollIntoViewIfNeeded();
  const engine=await code.getAttribute('data-code-editor-engine');
  const target=code.locator(engine==='codemirror'?'.cm-content':'.monaco-editor .view-lines');
  await target.waitFor({state:'visible',timeout:30000});
  return {engine,target};
 }
 async function addJunitSource(workspace,expectedName){
  await workspace.getByRole('button',{name:'添加 JUnit 文件',exact:true}).click();
  const dialog=workspace.getByRole('dialog',{name:'创建 Java 文件',exact:true});
  const name=dialog.getByRole('textbox',{name:'新文件名',exact:true});
  await name.waitFor({state:'visible'});
  assert.equal(await name.inputValue(),expectedName,'new JUnit file should have a stable suggested name');
  await dialog.getByRole('button',{name:'创建',exact:true}).click();
  await workspace.getByRole('button',{name:expectedName,exact:true}).waitFor();
 }
 async function focusSource(page,code){
  const {engine,target}=await waitSource(code);
  if(engine==='codemirror')await target.focus();
  else{await target.click();await code.locator('.monaco-editor textarea.inputarea').focus();}
 }
 async function fillSource(page,code,value){
  await page.evaluate(value=>navigator.clipboard.writeText(value),value);
  await focusSource(page,code);
  await page.keyboard.press('Control+A');
  const start=performance.now();
  await page.keyboard.press('Control+V');
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  return Math.round(performance.now()-start);
 }
 async function readSource(page,code){
  await focusSource(page,code);
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Control+C');
  return page.evaluate(()=>navigator.clipboard.readText());
 }
 async function saveQuestion(page){
  const response=page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname.endsWith('/questions'));
  await page.getByRole('button',{name:'保存到教学班题库'}).click();
  const result=await response;
  assert.ok(result.ok(),'Question API accepts Java source');
  return (await result.json()).spec;
 }
 async function hit(locator){
  await locator.waitFor({state:'visible'});
  await locator.evaluate(el=>el.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'}));
  await locator.click({trial:true,timeout:5000});
  return locator.evaluate(el=>{
   const r=el.getBoundingClientRect(),top=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
   const table=el.closest('.insight-table');
   return r.left>=0&&r.right<=innerWidth+1&&(!table||Math.abs(table.scrollLeft)<1)&&!!top&&el.contains(top);
  });
 }
 async function dialogCheck(page,name,action){
  await page.setViewportSize({width:360,height:480});
  const dialog=page.locator('dialog[open]');await dialog.waitFor();
  check(name+' stays within short mobile viewport',await dialog.evaluate(el=>{const r=el.getBoundingClientRect();return r.top>=0&&r.left>=0&&r.bottom<=innerHeight+1&&r.right<=innerWidth+1;}));
  check(name+' action is reachable',await hit(action));
  await mobile(page,name+'-short');
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'detached'});
  await page.setViewportSize({width:1440,height:900});
 }
 async function section(name,fn){try{await fn();}catch(error){failures.push(`${name}: ${error.stack||error}`);console.error(failures.at(-1));for(const context of browser.contexts()){for(const page of context.pages()){try{await desktop(page,`diagnostic-${name}-${browser.contexts().indexOf(context)}`);}catch{}}}}}
 async function openClass(page){
  await page.locator('.class-card').filter({hasText:names.className}).click();
  await page.getByRole('heading',{name:names.className,exact:true}).waitFor();
 }
 async function expectDefaultStudentCollection(page){
  // The only visible course collection auto-opens, even when a resource collection is also linked.
  const allCollections=page.getByRole('button',{name:'← 全部集合',exact:true});
  await page.locator('.section-actions').filter({has:allCollections}).getByText(names.collectionName,{exact:true}).waitFor();
 }
 async function tab(page,name){await page.getByRole('tab',{name,exact:true}).click();}
 try{
  await section('short-workspace-navigation',async()=>{
   const teacher=await rolePage('teacher');
   try{
    const toggle=teacher.getByRole('button',{name:'打开导航',exact:true});
    const sidebar=teacher.locator('.shell>aside');
    for(const size of [{width:1024,height:360},{width:320,height:360},{width:390,height:480}]){
     await teacher.setViewportSize(size);
     if(size.width<=760){
      await toggle.click();
      await teacher.waitForFunction(()=>document.querySelector('aside.mobile-open')?.getBoundingClientRect().left>=-1);
      await teacher.waitForFunction(()=>document.activeElement?.classList.contains('mobile-nav-close'));
      check('short mobile navigation makes background inert '+size.width,await teacher.locator('main.workspace').evaluate(el=>el.inert));
     }
     const account=sidebar.getByRole('button',{name:'账户菜单',exact:true});
     const actions=sidebar.getByRole('group',{name:'账户操作',exact:true});
     await account.click();
     const logout=actions.getByRole('button',{name:'退出登录',exact:true});
     check('short navigation logout is reachable '+size.width,await hit(logout));
     const navLayout=await sidebar.evaluate(el=>({client:el.clientWidth,scroll:el.scrollWidth,overflow:[...el.querySelectorAll('*')].map(child=>({tag:child.tagName,class:typeof child.className==='string'?child.className:'',right:Math.round(child.getBoundingClientRect().right-el.getBoundingClientRect().left)})).filter(child=>child.right>el.clientWidth+1).sort((a,b)=>b.right-a.right).slice(0,12)}));
     check('short navigation does not wrap horizontally '+size.width+(navLayout.scroll>navLayout.client+1?' '+JSON.stringify(navLayout):''),navLayout.scroll<=navLayout.client+1);
     if(size.width<=760){
      await mobile(teacher,'workspace-navigation-'+size.width+'-short');
      await logout.focus();await teacher.keyboard.press('Escape');
      await actions.waitFor({state:'hidden'});
      check('account menu restores focus '+size.width,await account.evaluate(el=>el===document.activeElement));
      await account.click();await logout.focus();await teacher.keyboard.press('Tab');
      check('navigation retains keyboard focus '+size.width,await sidebar.evaluate(el=>el.contains(document.activeElement)));
      await actions.waitFor({state:'hidden'});
      await teacher.keyboard.press('Escape');
      await teacher.waitForFunction(()=>!document.querySelector('aside.mobile-open')&&!document.querySelector('main.workspace').inert&&document.activeElement?.getAttribute('aria-label')==='打开导航');
      check('navigation restores focus '+size.width,await toggle.evaluate(el=>el===document.activeElement));
     }else{
      await desktop(teacher,'workspace-navigation-1024-short');
      await account.click();
     }
    }
    const initialOverflow=await teacher.evaluate(()=>document.body.style.overflow);
    await toggle.click();
    await teacher.waitForFunction(()=>document.body.style.overflow==='hidden');
    const mePath='**/api/v1/me';
    await teacher.route(mePath,async route=>{
     const response=await route.fetch();
     const me=await response.json();
     await route.fulfill({response,json:{...me,maintenance_mode:'blocked',maintenance_message:'维护测试'}});
    });
    await teacher.evaluate(()=>window.dispatchEvent(new Event('access-mode-changed')));
    await teacher.getByRole('heading',{name:'系统维护中',exact:true}).waitFor();
    await teacher.waitForFunction(overflow=>document.body.style.overflow===overflow,initialOverflow);
    check('maintenance transition releases mobile navigation scroll lock',await teacher.evaluate(overflow=>document.body.style.overflow===overflow,initialOverflow));
    await teacher.unroute(mePath);
    await teacher.getByRole('button',{name:'重新检查',exact:true}).click();
    await toggle.waitFor();
    check('workspace recovery keeps navigation closed and content interactive',await teacher.evaluate(()=>!document.querySelector('aside.mobile-open')&&!document.querySelector('main.workspace').inert));
    await toggle.click();
    await teacher.waitForFunction(()=>document.activeElement?.classList.contains('mobile-nav-close'));
    await teacher.keyboard.press('Escape');
    await teacher.waitForFunction(()=>!document.querySelector('aside.mobile-open')&&document.activeElement?.getAttribute('aria-label')==='打开导航');
   }finally{await teacher.context().close();}
  });
  await section('login',async()=>{
   const login=await rolePage(null);
   await login.goto(config.origin+'/login');
   await login.getByLabel('机构账号').waitFor();
   await snap(login,'01-login');
   await login.getByRole('tab',{name:'密码登录',exact:true}).click();
   await snap(login,'01b-local-account');
   await login.getByRole('tab',{name:'统一认证',exact:true}).click();
   await login.getByLabel('机构账号').fill('ci-ui-ldap-user');
   await login.getByLabel('密码',{exact:true}).fill('invalid-password');
   await login.getByRole('button',{name:'进入教学空间'}).click();
   await login.locator('.login .error').waitFor();
   await snap(login,'01c-login-error');
   await login.getByLabel('密码',{exact:true}).fill('test-password');
   const ldapResponse=login.waitForResponse(response=>
    response.request().method()==='POST'&&/^\/api\/v1\/auth\/ldap(?:\/[^/]+)?$/.test(new URL(response.url()).pathname));
   await login.getByRole('button',{name:'进入教学空间'}).click();
   assert.ok((await ldapResponse).ok(),'The LDAP sign-in request succeeds');
   // The workspace shell can commit before its lazy class directory renders.
   const directory=login.locator('.shell').getByRole('heading',{name:'我的教学班',exact:true});
   await directory.waitFor({state:'visible'});
   check('LDAP user signs in through the real login form',await directory.isVisible());
   await login.context().close();
  });
  await section('management-and-questions',async()=>{
  const teacher=await rolePage('teacher');
  await teacher.getByRole('button',{name:'创建教学班',exact:true}).click();
  const classDialog=teacher.locator('dialog');
  const createClass=classDialog.getByRole('button',{name:'创建教学班'});
  check('empty classroom name disables submission',await createClass.isDisabled());
  await classDialog.getByLabel('教学班名称').fill('界面检查教学班');
  check('an unsaved classroom warns before unloading',await teacher.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true}))));
  teacher.once('dialog',dialog=>dialog.dismiss());
  await teacher.keyboard.press('Escape');
  check('declining to discard keeps the classroom name',await classDialog.getByLabel('教学班名称').inputValue()==='界面检查教学班');
  teacher.once('dialog',dialog=>dialog.accept());
  await dialogCheck(teacher,'02-create-class',createClass);
  await openClass(teacher);
  await tab(teacher,'教学班设置');await teacher.getByRole('heading',{name:'教学班设置',exact:true}).waitFor();await snap(teacher,'03-class-settings');
  await tab(teacher,'自由讨论');await teacher.getByLabel('讨论内容').waitFor();await snap(teacher,'04-class-discussion');
  await tab(teacher,'成员与入班');await teacher.getByRole('button',{name:'复制链接'}).first().waitFor();
  await teacher.getByRole('button',{name:'复制链接'}).first().click();
  check('invitation copied to clipboard',await teacher.evaluate(async()=> (await navigator.clipboard.readText()).includes('/join/')));
  await snap(teacher,'05-invitations',teacher.getByRole('button',{name:'复制链接'}).first());
  await tab(teacher,'作业与考试');
  const bankUrl=config.origin+'/api/v1/classes/'+ids.classId+'/questions';
  const longId='java.util.concurrent.ConcurrentHashMap';
  const imported=await teacher.request.post(bankUrl,{headers:{origin:config.origin},data:{
   type:'single',prompt:'哪种集合可以安全地供多个线程同时读写？',points:1,answer:longId,
   options:[{id:longId,text:'并发散列表'},{id:'B',text:'动态数组'},{id:'C',text:'双向链表'}]
  }});
  assert.ok(imported.ok(),'Question bank accepts the imported choice identifiers');
  const bankId=(await imported.json()).id;
  try{
   await teacher.getByRole('button',{name:'创建作业、实验或考试'}).click();
   await teacher.evaluate(()=>Object.defineProperty(crypto,'randomUUID',{value:undefined,configurable:true}));
   try{await teacher.getByLabel('从题库添加').selectOption(bankId);}
   finally{await teacher.evaluate(()=>Reflect.deleteProperty(crypto,'randomUUID'));}
   const importedEditor=teacher.locator('.question-editor').last();
   const option=importedEditor.getByLabel('选项 '+longId,{exact:true});
   for(const width of [320,390]){
    await teacher.setViewportSize({width,height:720});
    await geometry(teacher,'Imported choice editor at '+width+'px');
    const bounds=await option.boundingBox();
    check('long choice identifier leaves room for editing at '+width+'px',bounds&&bounds.width>=100&&bounds.x+bounds.width<=width);
   }
   await importedEditor.getByText('B',{exact:true}).click();
   check('tapping the option identifier selects its answer',await importedEditor.getByLabel('B 正确答案').isChecked());
   await option.focus();await teacher.keyboard.press('Tab');
   check('keyboard reaches the option removal button',await option.locator('..').getByRole('button',{name:'移除',exact:true}).evaluate(button=>button===document.activeElement));
   await importedEditor.getByRole('button',{name:'移除题目'}).click();
  }finally{
   await teacher.request.delete(bankUrl+'/'+bankId,{headers:{origin:config.origin}});
   await teacher.setViewportSize({width:1440,height:900});
  }
  const question=teacher.locator('.question-editor').first();
  await question.getByLabel('题目',{exact:true}).fill('以下哪些属于 Java 基本类型？');
  await question.getByLabel('题型').selectOption('multiple');
  await question.getByLabel('选项 A',{exact:true}).fill('int');
  await question.getByLabel('选项 B',{exact:true}).fill('boolean');
  await question.getByLabel('B 正确答案').check();
  await question.locator('summary').filter({hasText:'题目标记'}).click();
  const topic=question.getByLabel('知识点（逗号分隔）');
  await topic.fill('Java');await topic.press('End');await topic.pressSequentially(', 类型');
  check('knowledge topics can be typed with separators',await topic.inputValue()==='Java, 类型');
  teacher.once('dialog',dialog=>dialog.dismiss());
  await tab(teacher,'课程知识库');
  check('declining navigation retains the assessment draft',await question.getByLabel('题目',{exact:true}).inputValue()==='以下哪些属于 Java 基本类型？');
  const uploadPath='**/api/v1/storage/uploads';
  let releaseUpload;
  const uploadGate=new Promise(resolve=>{releaseUpload=resolve;});
  await teacher.route(uploadPath,async route=>{await uploadGate;await route.abort();},{times:1});
  try{
   const uploadStarted=teacher.waitForRequest(req=>req.method()==='POST'&&new URL(req.url()).pathname==='/api/v1/storage/uploads');
   await question.locator('.question-attachment-editor input[type="file"]').setInputFiles({name:'attachment.txt',mimeType:'text/plain',buffer:Buffer.from('Attachment upload test')});
   await uploadStarted;
   check('assessment and question bank saves wait for attachment uploads',await teacher.locator('.editor-actions').getByRole('button',{name:'保存',exact:true}).isDisabled()&&await teacher.getByRole('button',{name:'保存到教学班题库'}).isDisabled());
   check('question removal is disabled during attachment upload',await question.getByRole('button',{name:'移除题目'}).isDisabled());
  }finally{releaseUpload();}
  const attachmentEditor=question.locator('.question-attachment-editor');
  const assessmentSave=teacher.locator('.editor-actions').getByRole('button',{name:'保存',exact:true});
  const bankSave=teacher.getByRole('button',{name:'保存到教学班题库'});
  await attachmentEditor.getByRole('alert').filter({hasText:'attachment.txt'}).waitFor();
  check('attachment failure leaves the question intact',await question.getByLabel('题目',{exact:true}).inputValue()==='以下哪些属于 Java 基本类型？');
  check('failed attachments block both saves until handled',await assessmentSave.isDisabled()&&await bankSave.isDisabled());
  await attachmentEditor.getByRole('button',{name:'继续上传剩余附件',exact:true}).click();
  await attachmentEditor.getByRole('button',{name:'移除附件 attachment.txt',exact:true}).waitFor();
  await teacher.waitForFunction(()=>!document.querySelector('.editor-actions button[type="submit"]')?.disabled);
  check('successful attachment retry restores both saves',await assessmentSave.isEnabled()&&await bankSave.isEnabled());
  await snap(teacher,'06-multiple-choice',question.getByLabel('选项 A',{exact:true}));
  const savedMultiple=await saveQuestion(teacher);
  assert.deepEqual(savedMultiple.attachments.map(({name})=>name),['attachment.txt'],'one retried attachment is persisted in the question bank');
  await teacher.getByLabel('从题库添加').locator('option').filter({hasText:'Java 基本类型'}).waitFor({state:'attached'});
  await snap(teacher,'07-question-bank',teacher.getByLabel('从题库添加'));
  await question.getByLabel('题型').selectOption('fill');
  await question.getByLabel('题目',{exact:true}).fill('填写循环语句的关键字。');
  await question.getByLabel('可接受答案（每行一个）').fill('for\nwhile');
  await snap(teacher,'08-fill-question',question.getByLabel('可接受答案（每行一个）'));
  check('ordinary teacher screens do not request either dedicated code editor module',(await sourceResources(teacher)).length===0);
  await question.getByLabel('题型').selectOption('java');
  await question.getByRole('tab',{name:'判题与用例',exact:true}).click();
  await question.getByLabel('判题方式').selectOption('junit');
  check('empty Java question does not instantiate or request a code editor',await question.locator('.shared-code-editor').count()===0&&(await sourceResources(teacher)).length===0);
  const testClasses=question.getByLabel('测试类名（每行一个）');
  await testClasses.fill('MainTest');
  await testClasses.press('End');
  await testClasses.press('Enter');
  await testClasses.pressSequentially('OtherTest');
  check('JUnit class names retain line breaks during keyboard entry',await testClasses.inputValue()==='MainTest\nOtherTest');
  check('a second test class gets its own weight',await question.getByLabel('OtherTest 权重',{exact:true}).isVisible());
  await testClasses.fill('MainTest');
  const entrypoint=question.getByLabel('入口类',{exact:true});
  await entrypoint.fill('');
  check('entrypoint can be cleared before entering a replacement',await entrypoint.inputValue()==='');
  await entrypoint.fill('Main');
  const opened=performance.now();
  const junit=question.locator('[data-source-kind="junit"]');
  await addJunitSource(junit,'MainTest.java');
  const source=junit.locator('.shared-code-editor');
  await waitSource(source);
  editorPerformance.desktopFirstEditorMs=Math.round(performance.now()-opened);
  editorPerformance.desktopResources=await sourceResources(teacher);
  check('desktop loads Monaco without requesting the mobile editor module',editorPerformance.desktopResources.some(entry=>entry.name.includes('DesktopCodeEditor'))&&!editorPerformance.desktopResources.some(entry=>entry.name.includes('MobileCodeEditor')));
  const junitSource='import org.junit.jupiter.api.Test;\nimport static org.junit.jupiter.api.Assertions.*;\npublic class MainTest {\n'+Array.from({length:1200},(_,i)=>'    // Performance verification line '+(i+1)).join('\n')+'\n    @Test void example() { assertEquals(2, 1 + 1); }\n}';
  editorPerformance.sourceCharacters=junitSource.length;
  editorPerformance.desktopLongSourcePasteMs=await fillSource(teacher,source,junitSource);
  check('desktop accepts the full long Java source through a clipboard paste',await readSource(teacher,source)===junitSource);
  check('desktop long source is accepted and stored by the question API',(await saveQuestion(teacher)).junit[0].content===junitSource);
  const switches=performance.now();
  for(let i=2;i<=12;i++)await addJunitSource(junit,`MainTest${i}.java`);
  await waitSource(source);
  editorPerformance.addElevenFilesMs=Math.round(performance.now()-switches);
  check('twelve Java files share one editor instance',await junit.locator('.code-tabs>div').count()===12&&await question.locator('.monaco-editor').count()===1&&await question.locator('.shared-code-editor').count()===1);
  const javaTabs=junit.locator('.code-tabs');
  const settleJavaTabs=()=>teacher.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const buttonInsideStrip=button=>button.evaluate(el=>{
   const strip=el.closest('.code-tabs'),outer=strip.getBoundingClientRect(),r=el.getBoundingClientRect(),left=outer.left+strip.clientLeft;
   return r.width>0&&r.left>=left-1&&r.right<=left+strip.clientWidth+1;
  });
  const focusRetained=button=>button.evaluate(el=>document.activeElement===el);
  const activeJavaTab=()=>javaTabs.locator('button[aria-pressed=true]');
  const controlsFit=()=>activeJavaTab().evaluate(button=>{
   const group=button.parentElement,b=group.getBoundingClientRect(),controls=Array.from(group.querySelectorAll(':scope>button'),item=>item.getBoundingClientRect());
   return controls.length>=2&&controls.every((r,i)=>r.width>0&&r.left>=b.left-1&&r.right<=b.right+1&&(i===0||r.left>=controls[i-1].right-1));
  });
  for(const width of [360,1440]){
   await teacher.setViewportSize({width,height:width===360?720:900});
   await geometry(teacher,'Java file tabs at '+width+'px');
   if(width===360){
    const rename=junit.getByRole('button',{name:'重命名 MainTest12.java',exact:true});
    const remove=junit.getByRole('button',{name:'移除MainTest12.java',exact:true});
    // A deliberately narrow strip cannot contain the entire selected group.
    // Put each operation in focus without browser-assisted page scrolling;
    // the focus and horizontal visibility must survive both viewport changes.
    for(const [label,button] of [['rename',rename],['remove',remove]]){
     const priorY=await teacher.evaluate(()=>window.scrollY);
     await button.evaluate(el=>el.focus({preventScroll:true}));await settleJavaTabs();
     check(label+' keyboard focus retains page position at 360px',await focusRetained(button)&&(await teacher.evaluate(()=>window.scrollY))===priorY);
     check(label+' keyboard focus is visible at 360px',await buttonInsideStrip(button));
     for(const resized of [390,360]){
      await teacher.setViewportSize({width:resized,height:720});
      await geometry(teacher,label+' focused Java tabs at '+resized+'px');
      check(label+' remains the focused visible operation after resize to '+resized+'px',await focusRetained(button)&&await buttonInsideStrip(button));
      check(label+' focus resizing does not change the active Java file',await junit.locator('.code-tabs button[aria-pressed=true] span').textContent()==='MainTest12.java');
     }
    }
    teacher.once('dialog',dialog=>dialog.accept());
    await teacher.keyboard.press('Enter');
    check('removing the active Java file selects its neighbor',await junit.locator('.code-tabs button[aria-pressed=true] span').textContent()==='MainTest11.java');
    await settleJavaTabs();
    check('keyboard removal reveals the neighbor primary file button',await buttonInsideStrip(activeJavaTab())&&await controlsFit());
    const undo=junit.getByRole('button',{name:'撤销移除',exact:true});
    await undo.evaluate(el=>el.focus({preventScroll:true}));await teacher.keyboard.press('Enter');
    check('undo restores the active Java file',await junit.locator('.code-tabs button[aria-pressed=true] span').textContent()==='MainTest12.java');
    await settleJavaTabs();
    check('keyboard undo reveals the restored primary file button',await buttonInsideStrip(activeJavaTab())&&await controlsFit());
   }else{
    check('growing Java workspace to 1440px retains the restored active file',await junit.locator('.code-tabs button[aria-pressed=true] span').textContent()==='MainTest12.java');
    check('growing Java workspace reveals the active button and intact controls',await buttonInsideStrip(activeJavaTab())&&await controlsFit());
   }
   check('the active Java file is visible at '+width+'px',await junit.locator('.code-tabs').evaluate(strip=>{
    const selected=strip.querySelector('[aria-pressed=true]').getBoundingClientRect(),bounds=strip.getBoundingClientRect();
    return selected.left>=bounds.left-1&&selected.right<=bounds.right+1;
   }));
  }
  const switchStart=performance.now();
  await junit.getByRole('button',{name:'MainTest.java',exact:true}).click();
  await waitSource(source);
  editorPerformance.desktopFileSwitchMs=Math.round(performance.now()-switchStart);
  check('switching files restores the complete original Java source',await readSource(teacher,source)===junitSource);
  const twelve=await saveQuestion(teacher);
  check('all twelve source files are stored by the question API',twelve.junit.length===12&&twelve.junit[0].content===junitSource&&twelve.junit[11].name==='MainTest12.java');
  await teacher.setViewportSize({width:390,height:844});
  await source.locator('.cm-content').waitFor({state:'visible',timeout:30000});
  const mobileSource='import org.junit.jupiter.api.Test;\nimport static org.junit.jupiter.api.Assertions.*;\npublic class MainTest { @Test void example() { assertEquals(4, 2 + 2); } }';
  check('mobile opens the complete long Java source',await readSource(teacher,source)===junitSource);
  editorPerformance.mobileSourceEditMs=await fillSource(teacher,source,mobileSource);
  check('mobile uses one editable CodeMirror instance',await question.locator('.cm-content').count()===1&&await question.locator('.monaco-editor').count()===0&&await readSource(teacher,source)===mobileSource);
  editorPerformance.mobileResources=await sourceResources(teacher);
  check('mobile module is requested only after switching to mobile',editorPerformance.mobileResources.some(entry=>entry.name.includes('MobileCodeEditor')));
  await teacher.setViewportSize({width:1440,height:900});
  await source.locator('.monaco-editor .view-lines').waitFor({state:'visible',timeout:30000});
  check('desktop and mobile edits share the same complete source state',await readSource(teacher,source)===mobileSource);
  const saved=await saveQuestion(teacher);
  check('all twelve source files including mobile edits are saved through the real question API',saved.junit.length===12&&saved.junit[0].content===mobileSource&&saved.junit[11].name==='MainTest12.java');
  await snap(teacher,'09-junit-editor',source);
  teacher.once('dialog',dialog=>dialog.accept());
  await teacher.locator('.editor-actions').getByRole('button',{name:'取消'}).click();
  await teacher.context().close();
  });
  await section('analysis-reports',async()=>{
  const teacher=await rolePage('teacher');await openClass(teacher);await tab(teacher,'作业与考试');
  await teacher.locator('.panel').filter({hasText:names.homeworkName}).getByRole('button',{name:'作答与安全模式'}).click();
  await teacher.getByRole('button',{name:'返回全部作业与考试'}).click();
  const delayedPattern='**/api/v1/assessments/*/attempts';
  let releaseAttempt,seenAttempt;
  const delayedAttempt=new Promise(resolve=>{releaseAttempt=resolve;});
  const attemptSeen=new Promise(resolve=>{seenAttempt=resolve;});
  const delayAttempt=async route=>{
   seenAttempt();
   await delayedAttempt;
   await route.continue().catch(()=>{});
  };
  await teacher.route(delayedPattern,delayAttempt,{times:1});
  await teacher.locator('.panel').filter({hasText:names.homeworkName}).getByRole('button',{name:'作答与安全模式'}).click();
  await attemptSeen;
  check('pending assessment does not show stale attempt rows',await teacher.getByRole('button',{name:'查看作答'}).count()===0);
  await teacher.getByRole('button',{name:'返回全部作业与考试'}).click();
  releaseAttempt();
  await teacher.locator('.panel').filter({hasText:names.homeworkName}).getByRole('button',{name:'作答与安全模式'}).click();
  const similarity=teacher.getByRole('button',{name:'后台检查相似度'});
  await similarity.click();
  await teacher.getByText(/分析 \d+ 份有效代码/).waitFor({timeout:60000});
  await snap(teacher,'10-similarity-report',teacher.getByText(/分析 \d+ 份有效代码/));
  await teacher.getByRole('button',{name:'查看作答'}).first().click();
  const qualityRoute=url=>url.pathname.endsWith('/quality')&&url.searchParams.has('question_id');
  const failQualityRead=route=>route.fulfill({status:503,json:{error:'审阅状态暂时不可用'}});
  await teacher.route(qualityRoute,failQualityRead);
  await teacher.getByRole('button',{name:'代码质量审阅'}).click();
  const quality=teacher.locator('.quality-review');
  await quality.getByRole('alert').filter({hasText:'审阅状态暂时不可用'}).waitFor();
  check('quality review cannot submit before its history is loaded',await quality.getByRole('button',{name:'提交后台审阅'}).isDisabled());
  await teacher.unroute(qualityRoute,failQualityRead);
  await quality.getByRole('button',{name:'重新读取审阅状态'}).click();
  await quality.getByLabel('审阅轮次').waitFor();
  await teacher.waitForFunction(()=>!document.querySelector('.quality-review select')?.disabled);
  await quality.getByLabel('代码正确性满分').fill('44');
  check('invalid review dimension total disables submission',await quality.getByRole('button',{name:'提交后台审阅'}).isDisabled());
  await quality.getByLabel('代码正确性满分').fill('45');
  await quality.getByRole('button',{name:'提交后台审阅'}).click();
  await quality.locator('.review-report').first().waitFor({timeout:60000});
  await quality.locator('.review-report summary').first().click();
  await snap(teacher,'11-quality-report',quality.locator('.review-report summary').first());
  await teacher.context().close();
  });
  await section('video',async()=>{
  const teacher=await rolePage('teacher'),student=await rolePage('student');
  await teacher.getByRole('button',{name:'共享内容库'}).click();
  await teacher.getByRole('button',{name:'创建集合',exact:true}).click();
  const collectionDialog=teacher.locator('dialog');
  const createCollection=collectionDialog.getByRole('button',{name:'创建集合'});
  check('empty collection name disables submission',await createCollection.isDisabled());
  await collectionDialog.getByLabel('名称',{exact:true}).fill('界面检查集合');
  await dialogCheck(teacher,'12-create-collection',createCollection);
  await teacher.locator('.class-card').filter({hasText:names.collectionName}).click();
  await teacher.getByRole('button',{name:'集合设置',exact:true}).click();
  await teacher.getByRole('button',{name:'添加协作教师'}).waitFor();
  await snap(teacher,'13-collaborators',teacher.getByRole('button',{name:'添加协作教师'}));
  await teacher.getByRole('button',{name:'集合设置',exact:true}).click();
  await teacher.getByRole('button',{name:'添加内容'}).click();
  await teacher.getByLabel('标题',{exact:true}).fill('Java 基础：视频课程');
  await teacher.getByRole('button',{name:'添加视频',exact:true}).click();
  const videoBlock=teacher.locator('.course-block-card[data-block-kind="video"]');
  await videoBlock.getByRole('button',{name:'选择视频文件',exact:true}).click();
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-y','-f','lavfi','-i','testsrc2=size=320x180:rate=24','-f','lavfi','-i','sine=frequency=440:sample_rate=44100','-t','3','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',video]);
  const upload=videoBlock.locator('.video-upload');
  const videoInput=upload.getByLabel('视频文件');
  await videoInput.setInputFiles({name:'unsupported.mkv',mimeType:'video/x-matroska',buffer:Buffer.from('invalid source')});
  await upload.getByText('请选择 MP4、WebM 或 MOV 格式的视频文件。',{exact:true}).waitFor();
  check('unsupported source video cannot start an upload',await upload.getByRole('button',{name:'重试视频处理',exact:true}).isDisabled());
  await videoInput.setInputFiles(video);
  check('selecting a supported video clears the previous error',await upload.getByText('请选择 MP4、WebM 或 MOV 格式的视频文件。',{exact:true}).count()===0);
  await upload.locator('select[aria-label="编码器"] option[value="libvpx-vp9"]').waitFor({state:'attached',timeout:60000});
  const availableEncoders=await upload.getByLabel('编码器').locator('option').evaluateAll(options=>options.map(option=>option.value));
  const defaultEncoder=['hevc_nvenc','libx265','libvpx-vp9','libx264','h264_nvenc'].find(encoder=>availableEncoders.includes(encoder));
  check('server encoding defaults to the preferred available encoder',await upload.getByLabel('编码器').inputValue()===defaultEncoder);
  await upload.getByLabel('编码器').selectOption('libvpx-vp9');
  const crfInput=upload.getByLabel('CRF 质量参数');
  await crfInput.fill('64');
  check('invalid encoding parameters disable trial and upload',await upload.getByRole('button',{name:'试编码前 10 秒'}).isDisabled()&&await upload.getByRole('button',{name:'上传视频',exact:true}).isDisabled());
  await crfInput.fill('24');
  await snap(teacher,'14-server-encoding',crfInput);
  const mockJobId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const mockEncodePath='**/assets/*/encode',mockJobPath='**/jobs/'+mockJobId,mockCancelPath=mockJobPath+'/cancel';
  const mockEventsPath=mockJobPath+'/events';
  const mockEncode=route=>route.fulfill({status:200,json:{job_id:mockJobId,asset_id:mockJobId}});
  let releaseCancel,releaseEvents,cancelRequests=0,jobReads=0;
  const heldCancel=new Promise(resolve=>{releaseCancel=resolve;});
  const heldEvents=new Promise(resolve=>{releaseEvents=resolve;});
  // Hold an SSE connection open while the user cancels the running operation.
  const mockEvents=async route=>{await heldEvents;await route.abort().catch(()=>{});};
  const mockJob=route=>{jobReads++;return route.fulfill({status:200,json:{status:'running',progress:0.25}});};
  const mockCancel=async route=>{cancelRequests++;await heldCancel;await route.fulfill({status:200,json:{status:'cancelled'}});};
  await teacher.route(mockEncodePath,mockEncode);await teacher.route(mockJobPath,mockJob);await teacher.route(mockEventsPath,mockEvents);await teacher.route(mockCancelPath,mockCancel);
  try{
   const runningJob=teacher.waitForRequest(r=>r.method()==='GET'&&new URL(r.url()).pathname.endsWith('/jobs/'+mockJobId+'/events'));
   await upload.getByRole('button',{name:'试编码前 10 秒'}).click();
   await runningJob;
   const startedCancel=teacher.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname.endsWith('/jobs/'+mockJobId+'/cancel'));
   await upload.getByRole('button',{name:'取消',exact:true}).click();
   await startedCancel;
   await upload.getByText('操作已取消',{exact:true}).waitFor();
   await upload.getByRole('button',{name:'取消',exact:true}).click();
   check('trial cancellation keeps controls disabled until the server cancellation returns',await upload.getByRole('button',{name:'试编码前 10 秒'}).isDisabled()&&await videoInput.isDisabled());
   releaseCancel();
   await upload.getByRole('button',{name:'取消',exact:true}).waitFor({state:'hidden'});
   check('repeated cancel clicks send one server cancellation',cancelRequests===1&&!(await upload.getByRole('button',{name:'试编码前 10 秒'}).isDisabled()));
   check('cancelling the event stream never starts job polling',jobReads===0);
  }finally{
   releaseCancel();releaseEvents();
   await teacher.unroute(mockEncodePath,mockEncode);await teacher.unroute(mockJobPath,mockJob);await teacher.unroute(mockEventsPath,mockEvents);await teacher.unroute(mockCancelPath,mockCancel);
  }
  await upload.getByRole('button',{name:'试编码前 10 秒'}).click();
  await upload.getByText('试编码画面对照',{exact:true}).waitFor({timeout:120000});
  await snap(teacher,'14b-server-trial',upload.locator('.trial-comparison'));
  check('server VP9 trial is complete',await upload.getByText(/实际参数：服务器 · WebM \/ VP9/).isVisible());
  await upload.getByLabel('编码位置').selectOption('browser');
  await upload.getByLabel('保存当前参数').fill('教学视频 VP9');
  await teacher.evaluate(()=>{
   const original=Storage.prototype.setItem;
   window.restoreVideoTemplateStorage=()=>{Storage.prototype.setItem=original;};
   Storage.prototype.setItem=function(key,value){
    if(key==='smartcourse-video-encoding-templates')throw new DOMException('Storage disabled','SecurityError');
    return original.call(this,key,value);
   };
  });
  try{
   await upload.getByRole('button',{name:'保存参数模板'}).click();
   await upload.getByText('无法保存参数模板，请检查浏览器本地存储权限或可用空间。',{exact:true}).waitFor();
   check('blocked template storage preserves the entered name',await upload.getByLabel('保存当前参数').inputValue()==='教学视频 VP9');
  }finally{await teacher.evaluate(()=>{window.restoreVideoTemplateStorage?.();delete window.restoreVideoTemplateStorage;});}
  await upload.getByRole('button',{name:'保存参数模板'}).click();
  check('template save recovers once local storage is available',await upload.getByLabel('参数模板').locator('option[value="教学视频 VP9"]').count()===1&&await upload.getByText('无法保存参数模板，请检查浏览器本地存储权限或可用空间。',{exact:true}).count()===0);
  await snap(teacher,'15-browser-encoding',upload.getByRole('button',{name:'试编码前 10 秒'}));
  await upload.getByRole('button',{name:'试编码前 10 秒'}).click();
  await upload.getByText('试编码画面对照',{exact:true}).waitFor({timeout:120000});
  await upload.locator('.trial-comparison video').first().evaluate(async v=>{v.muted=true;await v.play();v.pause();});
  check('browser VP9 trial is complete',await upload.getByText(/实际参数：浏览器 · WebM \/ VP9/).isVisible());
  await snap(teacher,'16-trial-comparison',upload.locator('.trial-comparison'));
  await upload.getByLabel('优化视频编码').uncheck();
  await upload.getByRole('button',{name:'上传视频',exact:true}).click();
  await videoBlock.locator('.course-block-asset').getByRole('status').filter({hasText:/视频文件：.*已就绪/}).waitFor({timeout:120000});
  await videoBlock.getByText('字幕（可选）',{exact:true}).click();
  await videoBlock.getByLabel('上传 WebVTT 字幕',{exact:true}).setInputFiles({name:'lesson.vtt',mimeType:'text/vtt',buffer:Buffer.from('WEBVTT\n\n00:00:00.000 --> 00:00:02.500\nJava 视频教学示例\n')});
  await videoBlock.locator('.course-block-asset').getByRole('status').filter({hasText:/字幕：.*已就绪/}).waitFor();
  const courseConditions=teacher.locator('.course-author-page .course-author-conditions');
  await courseConditions.locator('summary').click();
  const viewingRatio=courseConditions.getByRole('spinbutton',{name:'完成观看比例（%）',exact:true});
  check('video completion uses percentage',await viewingRatio.inputValue()==='90'&&await viewingRatio.isEditable());
  await viewingRatio.fill('85');
  check('a single uploaded video allows changing the completion percentage',await viewingRatio.inputValue()==='85');
  await viewingRatio.fill('90');
  await (await addCourseMarkdown(teacher)).fill('Java 视频课程，包含播放、倍速和字幕。');
  const readingSeconds=courseConditions.getByRole('spinbutton',{name:'最低阅读秒数',exact:true});
  check('mixed video and prose uses reading and confirmation, not a hidden viewing requirement',
   await readingSeconds.isVisible()&&await viewingRatio.count()===0&&
   await courseConditions.getByText('按有效阅读时长计，学生需要点击“确认完成”。仅单个上传视频可用观看比例。',{exact:true}).isVisible());
  await snap(teacher,'17-video-course-save',teacher.getByRole('button',{name:'保存内容'}));
  const saved=teacher.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/v1/collections/'+ids.collectionId+'/items');
  await teacher.getByRole('button',{name:'保存内容'}).click();
  const savedVideo=await saved;
  const savedVideoBlocks=savedVideo.request().postDataJSON().blocks;
  check('video course saves',savedVideo.ok()&&savedVideoBlocks.some(block=>block.kind==='video'&&block.asset_id&&block.subtitle_asset_id)&&
   savedVideoBlocks.some(block=>block.kind==='markdown'&&block.markdown.includes('Java 视频课程')));
  await openClass(student);
  await expectDefaultStudentCollection(student);
  await student.getByRole('navigation',{name:'课程章节',exact:true}).getByRole('button').filter({has:student.getByText('Java 基础：视频课程',{exact:true})}).click();
  const studentVideoBlock=student.locator('[data-course-block="video"]');
  const player=studentVideoBlock.locator('video.course-video');
  await player.waitFor();await player.evaluate(async v=>{v.muted=true;await v.play();});
  await studentVideoBlock.getByLabel('播放速度',{exact:true}).selectOption('1.5');
  check('playback rate is applied',await player.evaluate(v=>v.playbackRate===1.5));
  await snap(student,'18-video-learning',player);
  const originalVideoUrl=await player.getAttribute('src');
  let releaseCompatibility,releaseCompatibilityEvents,observeCompatibilityStream,compatibilityPosts=0,compatibilityReads=0,compatibilityStreams=0;
  const holdCompatibility=new Promise(resolve=>{releaseCompatibility=resolve;});
  const holdCompatibilityEvents=new Promise(resolve=>{releaseCompatibilityEvents=resolve;});
  const observedCompatibilityStream=new Promise(resolve=>{observeCompatibilityStream=resolve;});
  const originalAsset=new URL(originalVideoUrl,config.origin);
  const proxyAsset=new URL(originalAsset);
  proxyAsset.searchParams.set('proxy','1');
  const isProxyAsset=url=>url.href===proxyAsset.href;
  const compatibilityPath=url=>url.href===originalAsset.origin+originalAsset.pathname+'/compatibility';
  const compatibilityEventsPath=url=>url.href===originalAsset.origin+originalAsset.pathname+'/compatibility/events';
  // Only the exact proxy retry should fail decoding; the original and ready source stay healthy.
  const brokenProxy=route=>route.fulfill({status:200,contentType:'video/mp4',body:'Invalid video bytes in the proxy retry fixture.'});
  const compatibilityRoute=async route=>{
   if(route.request().method()==='POST'){
    compatibilityPosts++;
    if(compatibilityPosts===1){
     await holdCompatibility;
     await route.fulfill({status:200,json:{status:'processing'}});
    }else await route.fulfill({status:200,json:{status:'ready',url:originalVideoUrl}});
   }else{
    compatibilityReads++;
    await route.fulfill({status:200,json:{status:'missing'}});
   }
  };
  const compatibilityEvents=async route=>{
   compatibilityStreams++;
   observeCompatibilityStream();
   await holdCompatibilityEvents;
   await route.fulfill({status:200,contentType:'text/event-stream',headers:{'Cache-Control':'no-store'},
    body:'event: job\ndata: '+JSON.stringify({status:'cancelled',compatibility:{status:'missing'}})+'\n\n'}).catch(()=>{});
  };
  async function captureCompatibility(name,target){
   await snap(student,name,target);
   await inspectImage(student,name+'-desktop');
   await student.setViewportSize({width:390,height:720});
   await target.scrollIntoViewIfNeeded();
   await inspectImage(student,name+'-mobile');
   await student.setViewportSize({width:1440,height:900});
  }
  await student.route(compatibilityPath,compatibilityRoute);
  await student.route(compatibilityEventsPath,compatibilityEvents);
  await student.route(isProxyAsset,brokenProxy);
  try{
   const badProxyResponse=student.waitForResponse(r=>isProxyAsset(new URL(r.url()))&&r.ok());
   await player.evaluate(v=>{v.pause();v.dispatchEvent(new Event('error'));});
   await student.waitForFunction(href=>document.querySelector('[data-course-block="video"] video.course-video')?.src===href,proxyAsset.href);
   // preload=none: ask the real decoder to read the failed retry.
   await player.evaluate(v=>{void v.play().catch(()=>{});});
   await badProxyResponse;
   const generate=studentVideoBlock.getByRole('button',{name:'生成兼容版本',exact:true});
   await generate.waitFor({state:'visible'});
   await Promise.all([
    student.waitForRequest(r=>r.method()==='POST'&&compatibilityPath(new URL(r.url()))),
    generate.click()
   ]);
   const creating=student.getByRole('button',{name:'正在创建兼容任务…',exact:true});
   await creating.waitFor();
   check('compatibility request creation prevents duplicate requests',await creating.isDisabled()&&await creating.getAttribute('aria-busy')==='true');
   await captureCompatibility('18a-compatibility-creating',creating);
   check('compatibility does not subscribe before the creation response',compatibilityStreams===0&&compatibilityReads===0&&compatibilityPosts===1);
   const compatibilitySubscribed=student.waitForRequest(r=>r.method()==='GET'&&compatibilityEventsPath(new URL(r.url())));
   releaseCompatibility();
   await compatibilitySubscribed;
   await Promise.race([observedCompatibilityStream,student.waitForTimeout(5000).then(()=>{throw new Error('Compatibility event stream did not reach its fixture');})]);
   await studentVideoBlock.getByRole('button',{name:'正在生成兼容版本…',exact:true}).waitFor();
   check('compatibility processing subscribes without a status GET',compatibilityStreams===1&&compatibilityReads===0);
   releaseCompatibilityEvents();
   const retry=student.getByRole('button',{name:'重新生成兼容版本',exact:true});
   await retry.waitFor();
   check('missing compatibility task exits the processing state',await retry.isEnabled()&&await studentVideoBlock.getByRole('alert').filter({hasText:'兼容视频任务已停止，请重新生成。'}).isVisible());
   await captureCompatibility('18b-compatibility-retry',retry);
   const completedCompatibility=student.waitForResponse(r=>r.request().method()==='POST'&&compatibilityPath(new URL(r.url()))&&r.ok());
   await retry.click();
   await completedCompatibility;
   await student.waitForFunction(src=>document.querySelector('[data-course-block="video"] video.course-video')?.getAttribute('src')===src,originalVideoUrl);
   check('retry switches to the ready compatible video',compatibilityPosts===2&&await player.getAttribute('src')===originalVideoUrl);
   check('compatibility error is cleared on recovery',await studentVideoBlock.getByRole('alert').filter({hasText:'兼容视频任务已停止，请重新生成。'}).count()===0);
   check('compatibility terminal event and ready retry never fall back to status GET',compatibilityStreams===1&&compatibilityReads===0);
  }finally{
   releaseCompatibility();releaseCompatibilityEvents();
   await student.unroute(isProxyAsset,brokenProxy);
   await student.unroute(compatibilityEventsPath,compatibilityEvents);
   await student.unroute(compatibilityPath,compatibilityRoute);
  }
  await teacher.context().close();await student.context().close();
  });
  await section('office-previews',async()=>{
   const teacher=await rolePage('teacher'),student=await rolePage('student');
   await teacher.getByRole('button',{name:'共享内容库'}).click();
   await teacher.locator('.class-card').filter({hasText:names.collectionName}).click();
   const docs=[['docx','文档讲义'],['pptx','课堂演示'],['xlsx','实验工作表']];
   let spreadsheetMetadataUrl,spreadsheetAssetId;
   for(const [ext,title] of docs){
    await teacher.getByRole('button',{name:'添加内容'}).click();
    await teacher.getByLabel('标题',{exact:true}).fill(title);
    await teacher.getByRole('button',{name:'添加文档',exact:true}).click();
    const documentBlock=teacher.locator('.course-block-card[data-block-kind="document"]');
    await documentBlock.getByLabel('上传文档',{exact:true}).setInputFiles(path.join(process.env.SMARTCOURSE_OFFICE_FIXTURES,`sample.${ext}`));
    await documentBlock.locator('.course-block-asset').getByRole('status').filter({hasText:'已就绪'}).waitFor({timeout:120000});
    await (await addCourseMarkdown(teacher)).fill('课程资料在线预览。');
    const saved=teacher.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/v1/collections/'+ids.collectionId+'/items');
    await teacher.getByRole('button',{name:'保存内容'}).click();
    const savedItem=await saved;
    check(ext+' course saves',savedItem.ok());
    if(ext==='xlsx'){
     const {asset_id}=savedItem.request().postDataJSON().blocks.find(block=>block.kind==='document')??{};
     assert.ok(asset_id,'Spreadsheet course has an asset ID');
     spreadsheetAssetId=asset_id;
     spreadsheetMetadataUrl=new URL('/api/v1/assets/'+asset_id+'/metadata',config.origin).href;
    }
   }
   await openClass(student);await expectDefaultStudentCollection(student);
   for(const [ext,title] of docs){
    if(ext==='xlsx')await student.route(spreadsheetMetadataUrl,route=>route.fulfill({
     json:{id:spreadsheetAssetId,state:'processing',preview_ready:false,metadata:{worksheet_previews:[]}}
    }));
    const processingResponse=ext==='xlsx'?student.waitForResponse(spreadsheetMetadataUrl):null;
    await student.getByRole('navigation',{name:'课程章节',exact:true}).getByRole('button').filter({has:student.getByText(title,{exact:true})}).click();
    const studentDocBlock=student.locator('[data-course-block="document"]');
    if(processingResponse){
     await processingResponse;
     const refresh=studentDocBlock.getByRole('button',{name:'刷新状态',exact:true,disabled:false});
     await refresh.waitFor();
     check('initial spreadsheet metadata is processing',await studentDocBlock.getByText('正在准备文档预览。',{exact:true}).isVisible());
     await student.unroute(spreadsheetMetadataUrl);
     await refresh.click();
     await student.locator('.worksheet-preview .table-scroll').waitFor();
     check('first worksheet is selected automatically after refresh',await student.locator('.worksheet-preview .table-scroll').count()===1);
    }
    const canvas=studentDocBlock.locator('.pdf-viewer canvas').first();await canvas.waitFor({timeout:30000});
    await snap(student,'21-'+ext+'-preview',canvas);
    if(ext==='xlsx'){
     await student.getByRole('button',{name:'实验数据',exact:true}).click();
     const sheet=student.getByLabel('实验数据工作表预览',{exact:true});
     check('second worksheet is rendered',await sheet.getByText('实验数据工作表',{exact:true}).isVisible());
     await snap(student,'22-xlsx-second-sheet',sheet);
    }
   }
   await teacher.context().close();await student.context().close();
  });
  await section('personal-statistics-and-ai',async()=>{
  const student=await rolePage('student');await openClass(student);
  await tab(student,'学习与成绩统计');await student.locator('canvas').first().waitFor();await snap(student,'19-personal-statistics');
  await student.setViewportSize({width:390,height:720});const filters=student.getByRole('button',{name:/筛选条件/});await student.waitForFunction(()=>document.querySelector('.filter-toggle')?.getAttribute('aria-expanded')==='false');check('statistics filters collapse on mobile',await filters.getAttribute('aria-expanded')==='false');await filters.click();await mobile(student,'19b-statistics-filters');await filters.click();await student.setViewportSize({width:1440,height:900});
  await student.getByRole('button',{name:'问 AI'}).click();
  await student.getByRole('button',{name:'附加报错或代码'}).click();
  const aiCode=student.locator('.ai-code-context .shared-code-editor');
  await aiCode.scrollIntoViewIfNeeded();
  const aiEngine=await aiCode.getAttribute('data-code-editor-engine');
  if(aiEngine==='codemirror')await aiCode.locator('.cm-content').fill('public class Main { public static void main(String[] args) {} }');
  else{await fillSource(student,aiCode,'public class Main { public static void main(String[] args) {} }');}
  await student.getByLabel('向 AI 提问').fill('如何理解 main 方法？');
  await student.setViewportSize({width:360,height:480});
  check('AI composer send action remains reachable on short viewport',await hit(student.getByRole('button',{name:'发送问题'})));
  await mobile(student,'20-ai-context-short');
  await student.setViewportSize({width:1440,height:900});
  await snap(student,'20-ai-context',student.getByLabel('向 AI 提问'));
  await student.context().close();
  });
  await section('assessment-statistics-filters',async()=>{
   const teacher=await rolePage('teacher');await openClass(teacher);await tab(teacher,'学习与成绩统计');
   const overviewResponse=teacher.waitForResponse(response=>{
    const url=new URL(response.url());return url.pathname.endsWith('/assessment-statistics')&&url.searchParams.get('view')==='overview';
   });
   await tab(teacher,'作业、实验与考试统计');
   const overview=await overviewResponse;
   assert.ok(overview.ok(),'assessment statistics overview loads');
   const overviewPayload=await overview.json();
   check('assessment statistics offers the generated homework and exam',overviewPayload.assessment_choices.some(a=>a.id===ids.homeworkId)&&overviewPayload.assessment_choices.some(a=>a.id===ids.examId));
   const selector=teacher.getByLabel('作业、实验或考试',{exact:true});
   await selector.locator('option[value="'+ids.homeworkId+'"]').waitFor({state:'attached'});
   await teacher.locator('canvas').first().waitFor();
   const allOptions=await selector.locator('option').count();
   await selector.selectOption(ids.homeworkId);
   await teacher.waitForFunction(name=>{const panel=[...document.querySelectorAll('.panel')].find(el=>el.textContent.includes('活动汇总'));return panel?.querySelectorAll('tbody tr').length===1&&panel.textContent.includes(name);},names.homeworkName);
   check('assessment filter preserves other assessment choices',await selector.locator('option').count()===allOptions);
   await selector.selectOption(ids.examId);
   await teacher.waitForFunction(name=>{const panel=[...document.querySelectorAll('.panel')].find(el=>el.textContent.includes('活动汇总'));return panel?.querySelectorAll('tbody tr').length===1&&panel.textContent.includes(name);},names.examName);
   await teacher.getByLabel('姓名或学号',{exact:true}).fill('no-match-for-statistics-871');
   await teacher.getByText('当前筛选条件下暂无作答记录。',{exact:true}).waitFor();
   check('student search empties filtered attempt details',await teacher.getByRole('button',{name:'导出 CSV',exact:true}).isDisabled());
   await teacher.getByLabel('姓名或学号',{exact:true}).fill(config.users.student.studentNo);
   await teacher.getByRole('button',{name:'导出 CSV',exact:true}).waitFor();
   await teacher.waitForFunction(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent==='导出 CSV');return b&&!b.disabled;});
   await snap(teacher,'32a-assessment-statistics',teacher.getByRole('heading',{name:'作答与评分情况'}));
   const attemptTable=teacher.getByRole('table',{name:'作答明细',exact:true});
   const attemptRow=attemptTable.locator('tbody tr').first();
   await attemptRow.waitFor();
   check('desktop statistics retains tabular rows',await attemptRow.evaluate(row=>getComputedStyle(row).display==='table-row'));
   await snap(teacher,'32b-assessment-attempts',attemptRow);
   await teacher.setViewportSize({width:390,height:720});
   await teacher.waitForFunction(()=>[...document.querySelectorAll('.statistics-records tbody tr')].every(row=>getComputedStyle(row).display==='grid'));
   for(const width of [390,360]){
    await teacher.setViewportSize({width,height:720});
    await geometry(teacher,'statistics record cards '+width);
    const statisticsTabs=teacher.getByRole('tablist').filter({has:teacher.getByRole('tab',{name:'综合成绩册',exact:true})});
    check('statistics tabs form balanced two-column rows at '+width,await statisticsTabs.evaluate(el=>{
     const tabs=Array.from(el.querySelectorAll('button')),rects=tabs.map(tab=>tab.getBoundingClientRect());
     return tabs.length===5&&getComputedStyle(el).gridTemplateColumns.split(' ').length===2&&Math.abs(rects[0].top-rects[1].top)<=1&&Math.abs(rects[2].top-rects[3].top)<=1&&Math.abs(rects[0].left-rects[2].left)<=1&&Math.abs(rects[1].left-rects[3].left)<=1&&Math.abs(rects[4].left-rects[0].left)<=1&&Math.abs(rects[4].right-rects[1].right)<=1;
    }));
    const cards=await teacher.locator('.statistics-records').evaluateAll(wrappers=>wrappers.map(wrapper=>({name:wrapper.querySelector('table').getAttribute('aria-label'),fits:wrapper.scrollWidth<=wrapper.clientWidth+1,rows:[...wrapper.querySelectorAll('tbody tr')].map(row=>({cells:row.cells.length,grid:getComputedStyle(row).display==='grid',labels:[...row.cells].every(cell=>{const label=cell.querySelector('.statistics-cell-label');return label?.textContent===cell.dataset.label&&label.getAttribute('aria-hidden')==='true'&&getComputedStyle(label).display!=='none';}),fits:[...row.cells].every(cell=>{const c=cell.getBoundingClientRect(),r=row.getBoundingClientRect();return c.left>=r.left-1&&c.right<=r.right+1&&cell.scrollWidth<=cell.clientWidth+1;})}))})));
    check('statistics records display all fields without horizontal scrolling at '+width,cards.length===3&&cards.every(card=>card.fits&&card.rows.length>0&&card.rows.every(row=>row.grid&&row.labels&&row.fits)));
    check('mobile attempt cards keep the full student identity readable at '+width,await attemptRow.locator('td[data-label="学生"]').evaluate(cell=>{
     const row=cell.closest('tr'),style=getComputedStyle(row),bounds=row.getBoundingClientRect(),rect=cell.getBoundingClientRect();
     const available=bounds.width-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)-parseFloat(style.borderLeftWidth)-parseFloat(style.borderRightWidth);
     const identity=cell.querySelectorAll('.identity-name,.identity-account');
     return identity.length===2&&rect.width>=available-2&&[...identity].every(el=>getComputedStyle(el).whiteSpace==='normal'&&el.scrollWidth<=el.clientWidth+1);
    }));
   }
   await teacher.setViewportSize({width:390,height:720});
   check('mobile statistics preserves accessible activity cell names',await attemptTable.getByRole('cell',{name:names.examName,exact:true}).count()>0);
   await attemptRow.scrollIntoViewIfNeeded();
   await mobile(teacher,'32d-assessment-record-card');await inspectImage(teacher,'32d-assessment-record-card-mobile');
   const filterButton=teacher.getByRole('button',{name:/筛选条件/});
   await teacher.waitForFunction(()=>document.querySelector('.filter-toggle')?.getAttribute('aria-expanded')==='false');
   await filterButton.click();await selector.scrollIntoViewIfNeeded();await geometry(teacher,'assessment filters mobile');
   check('assessment selector spans the mobile filter form',await selector.evaluate(el=>{const field=el.closest('label').getBoundingClientRect(),form=el.closest('.form-grid').getBoundingClientRect();return field.width>=form.width-2;}));
   await mobile(teacher,'32c-assessment-filters');await inspectImage(teacher,'32c-assessment-filters-mobile');
   await teacher.setViewportSize({width:1440,height:900});
   const download=teacher.waitForEvent('download');
   await teacher.getByRole('button',{name:'导出 CSV',exact:true}).click();
   check('filtered exam export produces a CSV',(await download).suggestedFilename()==='作答统计.csv');
   await teacher.context().close();
  });
  await section('learning-insight-intervention',async()=>{
   const teacher=await rolePage('teacher'),student=await rolePage('student');
   await openClass(teacher);
   await tab(teacher,'教学班设置');
   await teacher.locator('summary').filter({hasText:'课程助教配置'}).click();
   await teacher.getByRole('heading',{name:'Dify 智能知识库与助教'}).waitFor();
   await teacher.getByLabel('启用 Dify',{exact:true}).check();
   await teacher.getByLabel('API 地址',{exact:true}).selectOption('http://127.0.0.1:18315/v1');
   await teacher.getByLabel('接入方式').selectOption('dataset');
   await teacher.getByLabel('知识库 UUID').fill('1849eff1-451e-4f43-b48f-b22f15f2987a');
   await teacher.getByLabel('API Key').fill('fixture-dataset');
   check('unsaved Dify settings cannot be tested',await teacher.getByRole('button',{name:'测试已保存配置'}).isDisabled());
   await teacher.getByRole('button',{name:'保存 Dify 配置'}).click();
   await teacher.getByText('Dify 配置已保存。',{exact:true}).waitFor();
   check('Dify credential field is cleared after saving',await teacher.getByLabel('API Key').inputValue()==='');
   await teacher.getByRole('button',{name:'测试已保存配置'}).click();
   await teacher.getByText('连接成功，检索到 1 个分段。',{exact:true}).waitFor();
   check('Dify retrieval result rendered',await teacher.getByText('Dify 教学讲义',{exact:true}).isVisible());
   await snap(teacher,'23-dify-settings',teacher.getByRole('button',{name:'测试已保存配置'}));
   await teacher.getByLabel('接入方式').selectOption('chat');
   check('Dify application input is shown for chat mode',await teacher.getByLabel('对话应用固定输入（JSON）').isVisible());
   await teacher.getByLabel('对话应用固定输入（JSON）').fill('{"course":"Java"}');
   await teacher.getByLabel('API Key').fill('fixture-chat');
   await teacher.getByRole('button',{name:'保存 Dify 配置'}).click();
   await teacher.getByText('Dify 配置已保存。',{exact:true}).waitFor();
   await teacher.getByRole('button',{name:'测试已保存配置'}).click();
   await teacher.getByText('先检查循环的终止条件。',{exact:true}).waitFor();
   await snap(teacher,'23b-dify-chat',teacher.getByRole('button',{name:'测试已保存配置'}));
   await openClass(student);await tab(student,'自由讨论');
   await student.getByRole('button',{name:'问 AI'}).click();
   await student.getByLabel('向 AI 提问').fill('循环如何判断终止条件？');
   await student.getByRole('button',{name:'发送问题'}).click();
   await student.locator('.ai-message.assistant').getByText('Dify 应用讲义',{exact:true}).last().waitFor();
   await student.locator('.ai-message.assistant').getByText('先检查循环的终止条件。',{exact:true}).last().waitFor({state:'visible'});
   check('student receives Dify chat answer and citations',await student.locator('.ai-message.assistant').getByText('先检查循环的终止条件。',{exact:true}).last().isVisible());
   await snap(student,'23c-dify-assistant',student.locator('.ai-window'));
   await student.getByRole('button',{name:'关闭 AI'}).click();
   await teacher.getByLabel('启用 Dify',{exact:true}).uncheck();
   await teacher.getByLabel('清除已有密钥（须停用）').check();
   await teacher.getByRole('button',{name:'保存 Dify 配置'}).click();
   await teacher.getByText('Dify 配置已保存。',{exact:true}).waitFor();
   const failOverview=route=>route.fulfill({status:503,json:{error:'学情数据暂时不可用'}});
   const failRules=route=>route.fulfill({status:503,json:{error:'预警规则暂时不可用'}});
   await teacher.route('**/insights',failOverview);
   await teacher.route('**/insights/rules',failRules);
   await tab(teacher,'智慧学情');
   await teacher.getByText('学情数据暂时不可用',{exact:true}).waitFor();
   check('failed initial insight request has a retry action and no false loading state',await teacher.getByRole('button',{name:'重新加载'}).isEnabled()&&await teacher.getByText('暂时无法读取学情数据。',{exact:true}).isVisible()&&await teacher.getByText('正在读取学情数据…',{exact:true}).count()===0);
   await teacher.unroute('**/insights',failOverview);
   await snap(teacher,'24a-insight-load-failed');
   await teacher.getByRole('button',{name:'重新加载'}).click();
   await teacher.getByRole('heading',{name:'班级学情报告'}).waitFor();
   await teacher.route('**/insights',route=>route.fulfill({status:503,json:{error:'学情刷新暂时失败'}}),{times:1});
   await teacher.getByRole('button',{name:'刷新学情',exact:true}).click();
   await teacher.getByText('学情刷新暂时失败',{exact:true}).waitFor();
   check('temporary refresh failure keeps the last successful report',await teacher.getByRole('heading',{name:'班级学情报告'}).isVisible()&&await teacher.getByText('当前显示上次成功读取的数据。',{exact:true}).isVisible());
   await teacher.getByRole('button',{name:'刷新学情',exact:true}).click();
   await teacher.getByText('当前显示上次成功读取的数据。',{exact:true}).waitFor({state:'hidden'});
   await teacher.getByRole('button',{name:'刷新学情',exact:true}).waitFor();
   check('successful refresh removes the previous refresh error',await teacher.getByText('学情刷新暂时失败',{exact:true}).count()===0);
   await snap(teacher,'24-learning-insights');
   await teacher.setViewportSize({width:390,height:720});
   const profileAction=teacher.getByRole('button',{name:'查看画像'}).first();
   check('mobile profile action is reachable without horizontal scrolling',await hit(profileAction));
   check('mobile classroom navigation shows its selected tab',await teacher.getByRole('tab',{name:'智慧学情',exact:true}).evaluate(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth;}));
   await profileAction.click();
   await teacher.getByRole('button',{name:'生成 AI 教学建议'}).click();
   await teacher.getByRole('heading',{name:'AI 教学建议',exact:true}).waitFor();
   await snap(teacher,'24b-learning-advice',teacher.getByRole('heading',{name:'AI 教学建议',exact:true}));
   await tab(teacher,'课程与教师画像');
   await teacher.getByRole('heading',{name:'教师教学活动画像'}).waitFor();
   await snap(teacher,'25-course-teacher-profiles');
   await tab(teacher,'预警规则');
   await teacher.getByText('预警规则暂时不可用',{exact:true}).waitFor();
   check('failed rule request provides an independent retry action',await teacher.getByRole('button',{name:'重新读取预警规则'}).isEnabled()&&await teacher.getByText('正在读取规则…',{exact:true}).count()===0);
   await teacher.unroute('**/insights/rules',failRules);
   await snap(teacher,'26a-insight-rules-load-failed');
   await teacher.getByRole('button',{name:'重新读取预警规则'}).click();
   const ruleEnabled=teacher.getByLabel('启用自动学情预警');
   await ruleEnabled.waitFor();
   const initialRuleEnabled=await ruleEnabled.isChecked();
   await ruleEnabled.setChecked(!initialRuleEnabled);
   teacher.once('dialog',dialog=>dialog.dismiss());
   await tab(teacher,'课程知识库');
   check('declining navigation retains the unsaved insight rule',await ruleEnabled.isVisible()&&await ruleEnabled.isChecked()!==initialRuleEnabled);
   await teacher.getByRole('button',{name:'取消修改',exact:true}).click();
   check('canceling rule changes restores the persisted value',await ruleEnabled.isChecked()===initialRuleEnabled&&await teacher.getByRole('button',{name:'保存预警规则'}).isDisabled());
   await ruleEnabled.check();
   await teacher.getByLabel('新成员及课程宽限期（天）').fill('0');
   await teacher.getByLabel('最低课程完成率（%）').fill('100');
   await teacher.getByLabel('未活动预警（天）').fill('0');
   await teacher.getByLabel('最低得分率（%）').fill('0');
   await teacher.getByLabel('缺交次数预警').fill('0');
   await teacher.getByLabel('最低知识点得分率（%）').fill('0');
   await teacher.getByRole('button',{name:'保存预警规则'}).click();
   await teacher.getByText('预警规则已保存。',{exact:true}).waitFor();
   await snap(teacher,'26-insight-rules');
   await tab(teacher,'学情分析');
   await teacher.getByRole('row').filter({hasText:config.users.student.displayName}).getByRole('button',{name:'查看画像'}).click();
   const advicePath='**/insights/advice';
   const adviceButton=teacher.getByRole('button',{name:'生成 AI 教学建议',exact:true});
   await teacher.route(advicePath,route=>route.abort('failed'),{times:1});
   await adviceButton.click();
   const adviceError=teacher.locator('.insight-detail-anchor').getByRole('alert').filter({hasText:'无法连接服务器，请检查网络连接后重试。'});
   await adviceError.waitFor();
   check('advice network failure is visible beside the action and can be retried',await adviceButton.isEnabled());
   await snap(teacher,'26a-advice-error',adviceError);
   let releaseAdvice;
   const gate=new Promise(resolve=>{releaseAdvice=resolve;});
   const holdAdvice=async route=>{await gate;await route.continue();};
   await teacher.route(advicePath,holdAdvice);
   let actualAdvice;
   try{
    const adviceResponse=teacher.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname.endsWith('/insights/advice'));
    await adviceButton.click();
    const pendingButton=teacher.getByRole('button',{name:'正在生成教学建议…',exact:true});
    await pendingButton.waitFor();
    check('advice generation shows a disabled busy action and an accessible status',await pendingButton.isDisabled()&&await pendingButton.getAttribute('aria-busy')==='true'&&await teacher.locator('.insight-advice-action').getByRole('status').filter({hasText:'正在根据当前学情指标生成辅导措施。'}).isVisible());
    await snap(teacher,'26c-advice-pending',teacher.locator('.insight-advice-action'));
    releaseAdvice();
    actualAdvice=await (await adviceResponse).json();
   }finally{
    releaseAdvice();
    await teacher.unroute(advicePath,holdAdvice);
   }
   check('grounded advice returns completion risk at configured threshold',actualAdvice.source==='model'&&actualAdvice.items.some(i=>i.kind==='completion'&&i.threshold===100));
   const adviceCard=teacher.locator('.insight-advice-item[data-risk-kind="completion"]');
   await adviceCard.waitFor();
   check('completed advice restores the action and shows the metric observation time',await adviceButton.isEnabled()&&await adviceButton.getAttribute('aria-busy')==='false'&&await teacher.locator('.insight-advice-meta time').getAttribute('datetime')===actualAdvice.observed_at&&await teacher.locator('.insight-advice-meta').getByText('统计时间：',{exact:false}).isVisible()&&await adviceError.count()===0);
   check('rendered advice includes actual value, threshold and follow-up',await adviceCard.getByText('100.0%',{exact:true}).isVisible()&&await adviceCard.getByText('复查项目：',{exact:true}).isVisible());
   await snap(teacher,'26b-grounded-advice',adviceCard);
   for(const width of [1440,390]){
    await teacher.setViewportSize({width,height:width===1440?900:720});
    if(width===390){
     check('closed mobile navigation is hidden immediately after viewport resize',await teacher.locator('aside').evaluate(e=>getComputedStyle(e).visibility==='hidden'&&getComputedStyle(e).pointerEvents==='none'));
     await teacher.getByRole('button',{name:'打开导航',exact:true}).click();
     await teacher.waitForFunction(()=>document.querySelector('aside.mobile-open')?.getBoundingClientRect().left>=-1);
     check('mobile navigation opens on request',await teacher.locator('aside').isVisible());
     await teacher.setViewportSize({width:1440,height:900});
     await teacher.waitForFunction(()=>!document.querySelector('aside.mobile-open'));
     await teacher.setViewportSize({width:390,height:720});
     check('desktop to mobile resize resets the navigation drawer',await teacher.locator('aside').evaluate(e=>getComputedStyle(e).visibility==='hidden'));
    }
    await adviceCard.scrollIntoViewIfNeeded();
    await geometry(teacher,'grounded advice '+width);
    await inspectImage(teacher,'grounded-advice-'+width);
   }
   await teacher.setViewportSize({width:1440,height:900});
   await tab(teacher,'预警与干预');
   await teacher.getByRole('button',{name:'立即扫描'}).click();
   await teacher.getByText(/扫描完成，新增/).waitFor();
   const alert=teacher.getByRole('row').filter({hasText:config.users.student.displayName}).filter({hasText:'课程完成率偏低'}).first();
   await teacher.setViewportSize({width:390,height:720});
   check('mobile alert action is reachable without horizontal scrolling',await hit(alert.getByRole('button',{name:'查看与处理'})));
   await alert.getByRole('button',{name:'查看与处理'}).click();
   await teacher.getByRole('heading',{name:'预警详情：课程完成率偏低'}).waitFor();
   check('mobile intervention detail does not require horizontal scrolling',await teacher.getByRole('region',{name:'干预前后指标'}).evaluate(e=>e.scrollWidth<=e.clientWidth+1));
   await teacher.getByLabel('处理方式').selectOption('start');
   await teacher.getByLabel('教师处理记录').fill('核对学习进度，安排复习。');
   await teacher.getByLabel('发送给学生的通知（可选）').fill('请复习未完成的课程并反馈学习进度。');
   teacher.once('dialog',dialog=>dialog.dismiss());
   await teacher.getByRole('button',{name:'关闭详情'}).click();
   check('declining to close an intervention preserves the draft',await teacher.getByLabel('教师处理记录').inputValue()==='核对学习进度，安排复习。'&&await teacher.getByLabel('发送给学生的通知（可选）').inputValue()==='请复习未完成的课程并反馈学习进度。');
   let releaseIntervention;
   const interventionGate=new Promise(resolve=>{releaseIntervention=resolve;});
   await teacher.route('**/insights/alerts/*',async route=>{
    await interventionGate;
    await route.continue();
   },{times:1});
   try{
    await teacher.getByRole('button',{name:'保存干预记录'}).click();
    await teacher.waitForFunction(()=>[...document.querySelectorAll('button')].some(button=>button.textContent==='关闭详情'&&button.disabled));
    check('intervention form cannot be edited or dismissed while saving',
     await teacher.getByLabel('处理方式').isDisabled()&&await teacher.getByLabel('教师处理记录').isDisabled()&&
     await teacher.getByLabel('发送给学生的通知（可选）').isDisabled()&&await teacher.getByRole('button',{name:'关闭详情'}).isDisabled());
    await tab(teacher,'课程知识库');
    check('intervention save protects the active workspace',await teacher.getByRole('heading',{name:'预警详情：课程完成率偏低'}).isVisible());
   }finally{releaseIntervention();}
   await teacher.getByText('干预记录已保存。',{exact:true}).waitFor();
   await snap(teacher,'27-alert-intervention',teacher.getByRole('heading',{name:'预警详情：课程完成率偏低'}));
   await tab(student,'智慧学情');
   await student.getByText('请复习未完成的课程并反馈学习进度。',{exact:true}).waitFor();
   await student.setViewportSize({width:390,height:720});
   check('student notice acknowledgment button is reachable',await hit(student.getByRole('button',{name:'确认阅读'})));
   await student.getByRole('button',{name:'确认阅读'}).click();
   await student.getByText('已确认',{exact:true}).waitFor();
   check('teacher-only intervention note is not exposed',await student.getByText('核对学习进度，安排复习。',{exact:true}).count()===0);
   await snap(student,'28-student-learning-notice');
   await teacher.getByRole('button',{name:'关闭详情'}).click();
   await alert.getByRole('button',{name:'查看与处理'}).click();
   await teacher.getByLabel('处理方式').selectOption('resolve');
   await teacher.getByLabel('教师处理记录').fill('已核实学生的学习安排。');
   await teacher.getByRole('button',{name:'保存干预记录'}).click();
   await teacher.getByText('干预记录已保存。',{exact:true}).waitFor();
   check('intervention resolution recorded',await teacher.getByText(/确认解决 ·/).isVisible());
   await teacher.context().close();await student.context().close();
  });
  await section('assistant-history-knowledge',async()=>{
   const teacher=await rolePage('teacher'),student=await rolePage('student');
   const question='循环复习：如何检查终止条件？',answer='检查循环条件和变量变化，确认循环能够结束。';
   await openClass(teacher);await tab(teacher,'课程知识库');
   await teacher.getByRole('button',{name:'添加问答'}).click();
   await teacher.getByLabel('高频问题',{exact:true}).fill(question);
   await teacher.getByLabel('参考答案',{exact:true}).fill(answer);
   await teacher.getByLabel('问答关键词').fill('循环 终止条件');
   teacher.once('dialog',dialog=>dialog.dismiss());
   await teacher.getByRole('button',{name:'批量导入'}).click();
   check('declining a FAQ editor replacement retains the draft',await teacher.getByLabel('高频问题',{exact:true}).inputValue()===question);
   teacher.once('dialog',dialog=>dialog.dismiss());
   await teacher.getByRole('tab',{name:'资料检索',exact:true}).click();
   check('declining a knowledge tab change retains the selected tab and draft',await teacher.getByRole('tab',{name:'高频问答',exact:true}).getAttribute('aria-selected')==='true'&&await teacher.getByLabel('高频问题',{exact:true}).inputValue()===question);
   await snap(teacher,'29a-faq-editor',teacher.getByRole('button',{name:'保存问答'}));
   await teacher.getByRole('button',{name:'保存问答'}).click();
   await teacher.getByText('问答草稿已保存。',{exact:true}).waitFor();
   const faqCard=teacher.locator('.knowledge-card').filter({hasText:question});
   await faqCard.getByText('草稿',{exact:true}).waitFor();
   await openClass(student);await tab(student,'课程知识库');
   await student.getByText('教师尚未发布高频问答。',{exact:true}).waitFor();
   check('draft FAQ hidden from student',await student.getByText(question,{exact:true}).count()===0);
   await faqCard.getByRole('button',{name:'发布',exact:true}).click();
   await faqCard.getByText('已发布',{exact:true}).waitFor();
   await snap(teacher,'29b-faq-published',faqCard);
   await tab(student,'资料清单');await tab(student,'高频问答');
   await student.getByText(question,{exact:true}).waitFor();
   check('student reads published reference answer',await student.getByText(answer,{exact:true}).isVisible());
   await snap(student,'29c-student-faq');
   await teacher.getByRole('button',{name:'批量导入'}).click();
   await teacher.getByLabel('问答 JSON').fill(JSON.stringify([{question:'辅助问答草稿',answer:'待教师审核'}]));
   await snap(teacher,'29d-faq-import',teacher.getByRole('button',{name:'导入草稿'}));
   await teacher.getByRole('button',{name:'导入草稿'}).click();
   await teacher.getByText('已导入 1 条问答草稿，请审核后发布。',{exact:true}).waitFor();
   await tab(teacher,'资料清单');
   await teacher.getByLabel('搜索资料清单').fill(names.lessonName);
   await teacher.getByRole('button',{name:'搜索',exact:true}).click();
   const material=teacher.locator('.knowledge-material').filter({hasText:names.lessonName});
   await material.getByRole('button',{name:'停用检索'}).click();
   await material.getByText('已停用检索',{exact:true}).waitFor();
   await snap(teacher,'30a-knowledge-inventory',material);
   await material.getByRole('button',{name:'启用检索'}).click();
   await material.getByText('已纳入检索',{exact:true}).waitFor();
   await tab(teacher,'Dify 连接');
   await teacher.getByLabel('启用 Dify',{exact:true}).check();
   await teacher.getByLabel('API 地址',{exact:true}).selectOption('http://127.0.0.1:18315/v1');
   await teacher.getByLabel('接入方式').selectOption('dataset');
   await teacher.getByLabel('知识库 UUID').fill('1849eff1-451e-4f43-b48f-b22f15f2987a');
   await teacher.getByLabel('API Key').fill('fixture-dataset');
   await teacher.getByRole('button',{name:'保存 Dify 配置'}).click();
   await teacher.getByText('Dify 配置已保存。',{exact:true}).waitFor();
   await tab(student,'资料检索');
   await student.getByLabel('资料检索词').fill('循环终止条件');
   await student.getByRole('button',{name:'检索资料'}).click();
   await student.getByText('Dify 教学讲义',{exact:true}).waitFor();
   const faqHit=student.locator('.knowledge-card').filter({hasText:question});
   await faqHit.getByRole('button',{name:'查看完整问答'}).waitFor();
   await snap(student,'30b-knowledge-search',faqHit);
   await faqHit.getByRole('button',{name:'查看完整问答'}).click();
   await student.getByText(answer,{exact:true}).waitFor();
   await tab(student,'资料检索');
   await student.getByLabel('资料检索词').fill(names.lessonName);
   await student.getByRole('button',{name:'检索资料'}).click();
   const lessonHit=student.locator('.knowledge-card').filter({hasText:names.lessonName});
   await lessonHit.getByRole('button',{name:'查看原资料'}).click();
   await student.locator('.course-list button.selected').getByText(names.lessonName,{exact:true}).waitFor();
   check('knowledge result opens the actual course',await student.locator('.course-list button.selected').getByText(names.lessonName,{exact:true}).isVisible());
   await tab(student,'自由讨论');
   await student.getByRole('button',{name:'问 AI',exact:true}).click();
   await student.getByRole('button',{name:'开始新对话',exact:true}).click();
   const prompt='请解释循环复习中的终止条件';
   await student.getByLabel('向 AI 提问').fill(prompt);
   await student.getByRole('button',{name:'发送问题'}).click();
   await student.locator('.ai-message.assistant .ai-sources').getByText(question,{exact:true}).waitFor();
   await student.getByRole('button',{name:'历史会话',exact:true}).click();
   const history=student.locator('.ai-history-card').filter({hasText:prompt});
   await history.waitFor();
   await snap(student,'31a-assistant-history',history);
   await history.getByRole('button',{name:'重命名会话 '+prompt,exact:true}).click();
   await student.getByLabel('会话名称').fill('我的循环复习记录');
   await snap(student,'31b-assistant-rename',student.getByRole('button',{name:'保存名称'}));
   await student.getByRole('button',{name:'保存名称'}).click();
   await student.getByLabel('搜索历史会话').fill('我的循环复习记录');
   await student.getByRole('button',{name:'检索历史会话'}).click();
   const renamed=student.locator('.ai-history-card').filter({hasText:'我的循环复习记录'});
   await renamed.waitFor();
   await renamed.locator('.ai-history-select').click();
   await student.locator('.ai-message.user').getByText(prompt,{exact:true}).waitFor();
   await snap(student,'31c-assistant-resumed',student.locator('.ai-window'));
   const savedClassRoute=student.url();
   await student.reload();
   await student.getByRole('heading',{name:names.className,exact:true}).waitFor();
   check('reloading preserves the classroom location',student.url()===savedClassRoute);
   await tab(student,'自由讨论');
   await student.getByRole('button',{name:'问 AI',exact:true}).waitFor();
   await student.getByRole('button',{name:'问 AI',exact:true}).click();
   await student.getByRole('button',{name:'历史会话',exact:true}).click();
   const persisted=student.locator('.ai-history-card').filter({hasText:'我的循环复习记录'});
   await persisted.waitFor();
   student.once('dialog',dialog=>dialog.accept());
   await persisted.getByRole('button',{name:'删除会话 我的循环复习记录',exact:true}).click();
   await persisted.waitFor({state:'detached'});
   check('history deletion removes the renamed conversation',await persisted.count()===0);
   await snap(student,'31d-assistant-history-deleted');
   await teacher.getByLabel('启用 Dify',{exact:true}).uncheck();
   await teacher.getByLabel('清除已有密钥（须停用）').check();
   await teacher.getByRole('button',{name:'保存 Dify 配置'}).click();
   await teacher.getByText('Dify 配置已保存。',{exact:true}).waitFor();
   await teacher.context().close();await student.context().close();
  });
  console.log(JSON.stringify({passed:failures.length===0,checks:results.length,results,editorPerformance,failures},null,2));
  assert.equal(failures.length,0,'All visual audit sections must pass');
 }finally{await browser.close();fs.rmSync(root,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error.stack||String(error));process.exitCode=1;});
