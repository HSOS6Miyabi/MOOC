'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {fixturePlugin}=require('./code_editor_viewport_e2e.cjs');
const root=path.resolve(__dirname,'..');
const screenshots=process.env.SC_JVM_ANSWER_ARTIFACTS;
const offeredJvmLanguages=['java','kotlin'];
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function expectEventually(read,message){for(let n=0;n<160;n++){const value=await read();if(value)return value;await delay(75);}throw new Error(message);}
async function starter(browser,base,width,language,{capability=true,reader=false,restricted=false,existing=false}={}){
 const touch=width<768;
 const ctx=await browser.newContext({viewport:{width,height:touch?844:900},isMobile:touch,hasTouch:touch});
 const page=await ctx.newPage(),id='jvm-answer-'+language,requests=[],errors=[],editorFrames=[];
 let answers=existing?{one:{...(existing==='default'?{}:{language:'kotlin'}),files:[{name:'Solution.java',content:'class Solution {}'},{name:'X.kt',content:'class X'}]}}:{};
 let version=1,runs=0,status='working';
 const main=language==='java'?'Solution.java':language==='kotlin'?'Solution.kt':'solution.py';
 page.on('pageerror',e=>errors.push(e.message));
 const documents=new Map([[main,{rev:0,text:'// only this synthetic source'}]]);
 await page.routeWebSocket(url=>url.pathname.startsWith('/editor-ws/'),route=>route.onMessage(raw=>{
  const m=JSON.parse(raw.toString());editorFrames.push(m);
  const send=data=>route.send(JSON.stringify(data));
  if(!m.op){send({type:'ready',role:reader?'reader':'writer'});return;}
  if(m.name&&!m.name.endsWith(language==='java'?'.java':language==='kotlin'?'.kt':'.py')){route.close({code:1008});return;}
  const doc=documents.get(m.name)||{rev:0,text:null};
  if(m.op==='read')send({type:'state',name:m.name,rev:doc.rev,text:doc.text});
  else if(m.op==='update'){
   documents.set(m.name,{rev:doc.rev+1,text:m.text});send({type:'ack',name:m.name,rev:doc.rev+1});
  }else if(m.id)send({type:'result',id:m.id,data:null});
 }));

 await page.route('**/api/v1/**',r=>{
  const req=r.request(),url=new URL(req.url()),method=req.method(),suffix=url.pathname.split('/api/v1/')[1];
  if(suffix===`attempts/${id}/import-code`&&method==='POST'){
   requests.push({suffix,method,body:req.postData()});
   return r.fulfill({json:{files:[{name:'Imported.java',content:'class Imported {}'},{name:'Imports.kt',content:'class Imports'}]}});
  }
  if(method==='PUT'||method==='POST'||method==='PATCH'){
   const data=req.postDataJSON();requests.push({suffix,method,data});
   if(suffix===`attempts/${id}/answers`){answers=data.answers||{};return r.fulfill({json:{answers,version:++version}});}
   if(suffix===`attempts/${id}/run`)return r.fulfill({json:{job_id:'synthetic-job-'+(++runs),status:'queued'}});
   if(suffix===`attempts/${id}/submit`){answers=data.answers||{};status='submitted';return r.fulfill({json:{status}});}
  }
  if(method==='GET'&&/\/jobs\/synthetic-job-\d+\/events$/.test(suffix)){
   return r.fulfill({contentType:'text/event-stream',body:'event: job\ndata: '+JSON.stringify({status:'completed',result:{status:'completed',stdout:'fixture result '+runs}})+'\n\n'});
  }
  if(method==='GET')return r.fulfill({json:{
   id,version,title:'JVM 作答语言验收',mode:'exam',status,can_manage:false,editor_gateway_enabled:true,
   deadline:new Date(Date.now()+3600000).toISOString(),config:{single_session:false,require_fullscreen:false,restrict_browser:false,disable_copy_paste:restricted},
   questions:[{id:'one',type:'java',language,points:10,prompt:'本地合成作答',entrypoint:language==='python'?main:'Solution',
    starter_files:[{name:main,content:'// only this synthetic source'}],
    ...(capability?{jvm_answer_languages:offeredJvmLanguages}:{})}],answers
  }});
  return r.fulfill({json:{}});
 });
 const navigate=()=>page.goto(base+'/tests/code_editor_mock.html?attempt=1&realId='+id);
 const workspace=page.locator('.java-file-workspace');
 const name=workspace.getByRole('textbox',{name:'新文件名'});
 const add=async(file,expect)=>{
  await workspace.getByRole('button',{name:'新建',exact:true}).click();await name.fill(file);
  await workspace.getByRole('button',{name:'创建',exact:true}).click();
  if(expect)await workspace.getByRole('button',{name:file,exact:true}).waitFor();
  else{assert(await workspace.getByRole('dialog').getByRole('alert').isVisible());await workspace.getByRole('button',{name:'取消'}).click();}
 };
 return {ctx,page,workspace,requests,errors,editorFrames,main,add,navigate,id};
}
const teacherTrialFixture={
 name:'jvm-answer-trial-source',enforce:'pre',
 transform(source,id){
  if(!id.replaceAll('\\','/').endsWith('/tests/java_run_layout_mock.tsx'))return;
  return source.replace("entrypoint:'Main',judge_mode:mode,samples","entrypoint:'Main',judge_mode:mode,samples,language:'java',jvm_answer_languages:['java','kotlin']");
 }
};
async function teacherTrial(browser,base){
 const ctx=await browser.newContext({viewport:{width:1440,height:900}});
 const page=await ctx.newPage(),posts=[];
 try{
  await page.route('**/api/v1/**',async route=>{
   const request=route.request(),url=new URL(request.url()).pathname;
   if(request.method()==='POST'&&url.endsWith('/trial')){
    posts.push(request.postDataJSON());return route.fulfill({json:{job_id:'mixed-jvm-trial'}});
   }
   if(url.endsWith('/jobs/mixed-jvm-trial/events'))return route.fulfill({
    contentType:'text/event-stream',body:'event: job\ndata: {"status":"completed","result":{"status":"completed","verdict":"accepted","score":10,"max_score":10,"details":{"started":2,"passed":2}}}\n\n'
   });
   return route.fulfill({status:404,json:{}});
  });
  await page.goto(base+'/tests/java_run_layout_mock.html?mode=junit');
  const workspace=page.locator('.java-file-workspace');
  const selector=workspace.getByRole('combobox',{name:'作答语言',exact:true});
  await selector.waitFor();await selector.selectOption('kotlin');
  await workspace.getByRole('button',{name:'新建',exact:true}).click();
  await workspace.getByLabel('新文件名',{exact:true}).fill('Teacher.kt');
  await workspace.getByRole('button',{name:'创建',exact:true}).click();
  await workspace.getByRole('button',{name:'Teacher.kt',exact:true}).waitFor();
  await workspace.getByRole('button',{name:'运行 JUnit 测试',exact:true}).click();
  await page.getByText(/10 \/ 10 分/).waitFor();
  assert.equal(posts.length,1);
  assert.equal(posts[0].run_question,'q1');assert.equal(posts[0].answers.q1.language,'kotlin');
  assert.deepEqual(posts[0].answers.q1.files.map(f=>f.name),['Main.java','Teacher.kt']);
  assert(!Object.hasOwn(posts[0].answers.q1,'entrypoint'));
  console.log('PASS true browser teacher trial carries explicit Kotlin JUnit answer without entrypoint override (mock judge)');
 }finally{await ctx.close();}
}
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-jvm-answer-vite-'));
 const vite=await createServer({configFile:false,root,cacheDir,plugins:[fixturePlugin,teacherTrialFixture,react()],optimizeDeps:{entries:['tests/code_editor_mock.html']},server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[root,fs.realpathSync(path.join(root,'node_modules'))]}}});
 let browser;
 try{
  await vite.listen();browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
  const base='http://127.0.0.1:'+vite.httpServer.address().port;
  if(process.env.SC_JVM_TEST_BASELINE==='1'){
   const a=await starter(browser,base,1440,'java');
   try{
    await a.navigate();await a.workspace.getByRole('button',{name:'Solution.java',exact:true}).waitFor();
    await a.add('X.kt',false);
    if(screenshots)await a.page.screenshot({path:path.join(screenshots,'red-java-kt-blocked.png')});
    console.log('REPRO actual Chromium: Java task retains Solution.java but rejects X.kt before it reaches any backend.');
   }finally{await a.ctx.close();}
  }else{
   for(const [language,width] of [['java',1440],['kotlin',390]]){
    const a=await starter(browser,base,width,language);
    try{
     const alt=language==='java'?'kotlin':'java',alternateFile=alt==='kotlin'?'X.kt':'X.java';
     await a.navigate();
     const selector=a.workspace.getByRole('combobox',{name:'作答语言',exact:true});
     const assertLanguage=async(value)=>assert.equal(await selector.inputValue(),value);
     const run=()=>a.workspace.getByRole('button',{name:'运行代码',exact:true}).click();
     const payloads=(kind)=>a.requests.filter(r=>r.suffix===`attempts/${a.id}/${kind}`).map(r=>r.data);
     await selector.waitFor();await assertLanguage(language);
     await a.add('../Escape.'+(alt==='java'?'java':'kt'),false);
     await a.add('Wrong.py',false);
     await a.add(alternateFile,true);
     await a.workspace.locator(`.shared-code-editor[data-code-language="${alt}"]`).waitFor();
     await assertLanguage(language);
     assert.equal(a.editorFrames.some(m=>m.name===alternateFile),false,'legacy analysis should not receive an unsupported document');
     await run();
     await a.page.getByText('fixture result 1',{exact:true}).waitFor();
     let data=payloads('run').at(-1);
     assert(!Object.hasOwn(data,'language'),'old default should omit the override');
     assert.deepEqual(data.files.map(f=>f.name),[a.main,alternateFile]);
     await selector.selectOption(alt);await assertLanguage(alt);
     await a.workspace.getByRole('button',{name:a.main,exact:true}).click();
     await a.workspace.locator(`.shared-code-editor[data-code-language="${language}"]`).waitFor();
     await assertLanguage(alt);
     await run();
     await a.page.getByText('fixture result 2',{exact:true}).waitFor();
     data=payloads('run').at(-1);
     assert.equal(data.language,alt);assert.deepEqual(data.files.map(f=>f.name),[a.main,alternateFile]);
     await a.page.getByRole('button',{name:'保存答案',exact:true}).click();
     await expectEventually(()=>payloads('answers').at(-1)?.answers?.one?.language===alt,'draft did not retain explicit language');
     await a.navigate();await selector.waitFor();await assertLanguage(alt);
     await a.workspace.getByRole('button',{name:alternateFile,exact:true}).waitFor();
     const importTrigger=a.workspace.getByRole('button',{name:'导入 .java / .kt / ZIP',exact:true});
     const chooserPromise=a.page.waitForEvent('filechooser');await importTrigger.click();
     const chooser=await chooserPromise;
     assert.equal(await chooser.element().getAttribute('accept'),'.java,.kt,.zip');
     a.page.once('dialog',dialog=>dialog.accept());
     await chooser.setFiles([{name:'Imported.java',mimeType:'text/plain',buffer:Buffer.from('class Imported {}')},{name:'Imports.kt',mimeType:'text/plain',buffer:Buffer.from('class Imports')}]);
     await a.workspace.getByRole('button',{name:'Imports.kt',exact:true}).waitFor();
     assert(a.requests.find(r=>r.suffix.endsWith('/import-code')&&r.body.includes('filename="Imported.java"')&&r.body.includes('filename="Imports.kt"')));
     await assertLanguage(alt);
     if(screenshots)await a.page.screenshot({path:path.join(screenshots,`jvm-${language}-${width}.png`)});
     await a.page.getByRole('button',{name:'提交作答',exact:true}).click();
     await a.page.getByRole('button',{name:'确认提交',exact:true}).click();
     const submission=await expectEventually(()=>payloads('submit').at(-1),'no final submission');
     assert.equal(submission.answers.one.language,alt);
     assert.deepEqual(submission.answers.one.files.map(f=>f.name),['Imported.java','Imports.kt']);
     assert.deepEqual(a.errors,[]);
     console.log('PASS mixed JVM workspace, unchanged default, explicit run/save/reload/import/submit, original analysis isolation',language,alt,width);
    }finally{await a.ctx.close();}
   }
   for(const [language,opts] of [['python',{}],['java',{capability:false}],['java',{reader:true}],['java',{restricted:true}],['java',{capability:false,existing:true}],['java',{capability:false,existing:'default'}]]){
    const a=await starter(browser,base,390,language,opts);
    try{
     await a.navigate();await a.workspace.getByRole('button',{name:a.main,exact:true}).waitFor();
     if(opts.reader){
      await a.page.getByText('该实验正在另一标签页编辑。本页只读。',{exact:false}).waitFor();
      assert.equal(await a.workspace.getByRole('combobox',{name:'作答语言'}).count(),0);
      assert.equal(await a.workspace.getByRole('button',{name:'新建',exact:true}).count(),0);
     }else if(opts.existing){
      await a.workspace.getByText(opts.existing==='default'?'作答语言：Java':'作答语言：Kotlin',{exact:true}).waitFor();
      await a.workspace.getByRole('button',{name:'X.kt',exact:true}).click();
      await a.workspace.locator('.shared-code-editor[data-code-language="kotlin"]').waitFor();
      await a.workspace.getByText(/当前环境暂不支持.*无法试运行/).waitFor();
      assert.equal(await a.workspace.getByRole('combobox',{name:'作答语言'}).count(),0);
      assert.equal(await a.workspace.getByRole('button',{name:'新建',exact:true}).count(),0);
      assert(await a.page.locator('.java-primary-run').isDisabled());
      assert(!a.requests.some(r=>r.suffix.endsWith('/run')||r.suffix.endsWith('/answers')),'capability loss should not silently edit a saved answer');
      await a.page.getByRole('button',{name:'提交作答',exact:true}).click();
      await a.page.getByRole('button',{name:'确认提交',exact:true}).click();
      const submission=await expectEventually(()=>a.requests.find(r=>r.suffix.endsWith('/submit'))?.data,'lost-capability submit payload');
      assert.equal(submission.answers.one.language,opts.existing==='default'?undefined:'kotlin');
      assert.deepEqual(submission.answers.one.files.map(f=>f.name),['Solution.java','X.kt']);
     }else if(opts.restricted){
      await a.workspace.getByRole('combobox',{name:'作答语言'}).waitFor();
      assert.equal(await a.workspace.getByRole('button',{name:'导入 .java / .kt / ZIP'}).count(),0);
     }else{
      assert.equal(await a.workspace.getByRole('combobox',{name:'作答语言'}).count(),0);
      await a.add(language==='python'?'No.java':'No.kt',false);
     }
     console.log('PASS capability, other language and exam/reader negative',language,JSON.stringify(opts));
    }finally{await a.ctx.close();}
   }
   await teacherTrial(browser,base);
  }
 }finally{await browser?.close();await vite.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
