'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createHash}=require('node:crypto');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const name='课程 数据.txt';
const bytes=Buffer.from('运行资料\r\n行2\n最后一行无换行');
const sha=createHash('sha256').update(bytes).digest('hex');
const manifest={id:'00000000-0000-4000-8000-000000000801',name,media_type:'text/plain',size:bytes.length,sha256:sha,visibility:'public'};
const program={id:'program',type:'java',prompt:'读取公开资料（仅文件验证，不执行代码）',points:10,topics:[],difficulty:'medium',attachments:[],language:'java',judge_mode:'stdin',jdk_target:21,entrypoint:'Main',time_limit_ms:3000,memory_limit_mb:512,exact_output:false,starter_files:[],dependencies:[],runtime_files:[],samples:[],tests:[{input:'HIDDEN_IN',expected:'HIDDEN_OUT',weight:1}]};
const uploadPath='/api/v1/classes/class-1/question-data',assessmentPath='/api/v1/assessments/assessment-1';
const teacherPath=uploadPath+'/'+manifest.id,studentPath='/api/v1/attempts/mock-attempt/questions/program/data/'+manifest.id;
const collect=async req=>{const chunks=[];for await(const chunk of req)chunks.push(chunk);return Buffer.concat(chunks);};
const json=(res,code,data)=>{res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(data));};
const raw=(res,data)=>{res.writeHead(200,{'content-type':'application/octet-stream','content-disposition':'attachment','cache-control':'no-store'});res.end(data);};
const fixtureUploads=[],executions=[];
const execution=(method,p)=>method!=='GET'&&/(\/runs?(?:\/|$)|\/trial(?:\/|$)|\/submit(?:\/|$)|\/jobs(?:\/|$))/.test(p);

(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const root=path.resolve(__dirname,'..'),deps=fs.realpathSync(path.join(root,'node_modules'));
 let assessment={id:'assessment-1',title:'隔离普通运行资料验收',mode:'lab',published:true,can_manage:true,revision:1,config:{},questions:[program]};
 let stored,firstReached,release,successfulUploads=0;
 const held=new Promise(resolve=>{firstReached=resolve;}), gate=new Promise(resolve=>{release=resolve;});
 const plugin={name:'runtime-data-local-http',configureServer(vite){vite.middlewares.use((req,res,next)=>{
  const p=new URL(req.url,'http://127.0.0.1').pathname, method=req.method;
  if(!p.startsWith('/api/v1/'))return next();
  const role=(req.headers.cookie||'').match(/(?:^|;\s*)test_role=(teacher|student|outsider)/)?.[1];
  void (async()=>{
   if(execution(method,p)){executions.push(p);return json(res,403,{error:'Fixture never executes code'});}
   if(method==='POST'&&p===uploadPath){
    if(role!=='teacher')return json(res,403,{error:'Only the teacher manages files'});
    const body=JSON.parse((await collect(req)).toString('utf8')),file=Buffer.from(body.base64,'base64');
    assert.equal(body.name,name);assert.deepEqual(file,bytes);fixtureUploads.push(file);
    if(!stored)stored=file;
    if(fixtureUploads.length===1){
     firstReached();await gate;
     return json(res,503,{error:'合成连接故障，请重试'});
    }
    successfulUploads++;
    return json(res,200,manifest);
   }
   if(method==='GET'&&p===teacherPath)return role==='teacher'&&stored?raw(res,stored):json(res,403,{error:'Teacher route'});
   if(method==='GET'&&p===studentPath){
    const attached=assessment.questions[0].runtime_files?.some(x=>x.id===manifest.id);
    return role==='student'&&attached&&stored?raw(res,stored):json(res,403,{error:'Own attempt only'});
   }
   if(method==='GET'&&p==='/api/v1/me')return json(res,200,{upload_max_mib:20,user:{id:role+'-1',platform_role:role}});
   if(method==='GET'&&p==='/api/v1/classes/class-1')return json(res,200,{id:'class-1',upload_max_mib:20});
   if(method==='GET'&&p==='/api/v1/classes/class-1/assessments')return json(res,200,{items:[{...assessment,attempt_count:0,question_count:1}],judge_runtimes:['java:21']});
   if(method==='GET'&&p==='/api/v1/classes/class-1/questions')return json(res,200,{items:[],judge_runtimes:['java:21']});
   if(p===assessmentPath&&role==='teacher'){
    if(method==='PATCH'){
     const body=JSON.parse((await collect(req)).toString('utf8'));
     assert.deepEqual(body.questions[0].runtime_files,[manifest]);
     assessment={...assessment,...body,revision:assessment.revision+1};return json(res,200,assessment);
    }
    return json(res,200,assessment);
   }
   if(method==='GET'&&p==='/api/v1/attempts/mock-attempt'&&role==='student'){
    const {tests,...publicQuestion}=assessment.questions[0];
    return json(res,200,{id:'mock-attempt',title:'普通实验',mode:'lab',status:'working',can_manage:false,deadline:new Date(Date.now()+3600000).toISOString(),version:1,questions:[publicQuestion],config:{single_session:false,require_fullscreen:false},answers:{}});
   }
   return json(res,404,{error:'Unmatched fixture endpoint'});
  })().catch(error=>json(res,500,{error:String(error)}));
 });}};
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-runtime-txt-vite-'));
 const vite=await createServer({configFile:false,root,cacheDir,plugins:[react(),plugin],optimizeDeps:{entries:['tests/assessment_trial_mock.html','tests/code_editor_mock.html']},server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[root,deps]}}});
 let browser;
 try{
  await vite.listen();
  const origin='http://127.0.0.1:'+vite.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  const context=async role=>{
   const ctx=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
   await ctx.addCookies([{name:'test_role',value:role,url:origin,httpOnly:true}]);
   return ctx;
  };
  const openTeacher=async ctx=>{
   const page=await ctx.newPage();page.setDefaultTimeout(10000);
   await page.goto(origin+'/tests/assessment_trial_mock.html');
   await page.getByRole('button',{name:'编辑',exact:true}).click();
   await page.getByRole('tab',{name:'学生代码与样例',exact:true}).click();
   return page;
  };
  const teacher=await context('teacher'),page=await openTeacher(teacher);
  const region=page.getByRole('region',{name:'程序运行资料'});
  const picker=region.getByRole('button',{name:'添加 TXT / 图片',exact:true});
  const [native]=await Promise.all([page.waitForEvent('filechooser'),picker.click()]);
  assert.equal(await native.element().getAttribute('accept'),'.txt,.png,.jpg,.jpeg,.gif,.webp,.bmp');
  await native.setFiles({name,mimeType:'text/plain',buffer:bytes});
  await Promise.race([held,new Promise((_,reject)=>setTimeout(()=>reject(Error('teacher upload never reached fixture HTTP')),8000))]);
  await region.getByRole('status').filter({hasText:'正在保存原文件 '+name}).waitFor();
  assert(await page.getByRole('button',{name:'保存',exact:true}).isDisabled());
  release();
  await region.getByRole('alert').filter({hasText:'合成连接故障，请重试'}).waitFor();
  await region.getByRole('status').filter({hasText:'未完成'}).waitFor();
  const retry=region.getByRole('button',{name:'重试未完成的运行资料',exact:true});
  assert.equal(await retry.count(),1,'failed TXT must offer an explicit retry without reselecting the file');
  const retryTarget=await retry.boundingBox();assert(retryTarget&&retryTarget.width>=44&&retryTarget.height>=44);
  await retry.click();
  const attached=region.getByRole('link',{name,exact:true});await attached.waitFor();
  assert.equal(await retry.count(),0);
  assert.equal(fixtureUploads.length,2);assert.equal(successfulUploads,1);
  const href=await attached.getAttribute('href');assert.equal(href,teacherPath);
  const preview=await teacher.request.get(origin+href);assert(preview.ok());assert.deepEqual(await preview.body(),bytes);
  const [saved]=await Promise.all([page.waitForResponse(r=>r.request().method()==='PATCH'&&new URL(r.url()).pathname===assessmentPath),page.getByRole('button',{name:'保存',exact:true}).click()]);
  assert(saved.ok());assert.deepEqual(saved.request().postDataJSON().questions[0].runtime_files,[manifest]);
  await teacher.close();
  const reopened=await context('teacher'),draft=await openTeacher(reopened);
  await draft.getByRole('region',{name:'程序运行资料'}).getByRole('link',{name,exact:true}).waitFor();
  await reopened.close();

  const student=await context('student'),viewer=await student.newPage();
  viewer.setDefaultTimeout(12000);
  await viewer.goto(origin+'/tests/code_editor_mock.html?attempt=1');
  const publicLink=viewer.getByRole('region',{name:'程序运行资料'}).getByRole('link',{name:name+' ('+bytes.length+' B)',exact:true});
  assert.equal(await publicLink.getAttribute('href'),studentPath);
  const download=await student.request.get(origin+studentPath);assert(download.ok());assert.deepEqual(await download.body(),bytes);
  assert.equal((await student.request.get(origin+teacherPath)).status(),403);
  assert.equal((await student.request.post(origin+uploadPath,{data:{name,base64:bytes.toString('base64')}})).status(),403);
  const outsider=await context('outsider');
  assert.equal((await outsider.request.get(origin+studentPath)).status(),403);
  await outsider.close();await student.close();
  assert.deepEqual(executions,[]);
  console.log(JSON.stringify({scope:'real components + loopback HTTP role fixture (no actual app DB or ACL)',browser:browser.version(),bytes:bytes.length,sha256:sha,nativeChooser:true,busyThenFailureThenExplicitRetry:true,successfulUploads,savedAndTeacherReopened:true,studentOwnReadPlusTeacherAndOutsiderDenied:true,executions:executions.length}));
 }finally{release();await browser?.close();await vite.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
