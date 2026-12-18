'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

async function main(){
 const {createServer}=await import('vite');
 const {default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-assessment-trial-'));
 const vite=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,
  plugins:[react()],optimizeDeps:{entries:['tests/assessment_trial_mock.html']},
  server:{host:'127.0.0.1',port:5201,strictPort:true,hmr:false}});
 let browser;
 let assessment={id:'assessment-1',title:'测试作业',mode:'homework',published:true,can_manage:true,revision:1,
  config:{instructions:'**初始作业说明**',max_attempts:100,release_scores:true},
  questions:[{id:'q1',type:'single',prompt:'选择正确答案',description:'**初始题目说明**',points:1,
   options:[{id:'A',text:'正确选项'},{id:'B',text:'其他选项'}],answer:'A',attachments:[],topics:[],difficulty:'medium'}]};
 const requests=[],errors=[],trials=[];
 try{
  await vite.listen();browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(30000);page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/v1/**',async route=>{
   const req=route.request(),p=new URL(req.url()).pathname,method=req.method();
   requests.push(method+' '+p);
   const json=value=>route.fulfill({json:value});
   if(method==='GET'&&p==='/api/v1/classes/class-1/assessments')return json({items:[{
    id:assessment.id,title:assessment.title,mode:assessment.mode,published:true,config:assessment.config,question_count:1,attempt_count:0
   }]});
   if(method==='GET'&&p==='/api/v1/assessments/assessment-1')return json(assessment);
   if(method==='PATCH'&&p==='/api/v1/assessments/assessment-1'){assessment={...assessment,...req.postDataJSON(),can_manage:true};return json(assessment);}
   if(method==='GET'&&p==='/api/v1/classes/class-1/questions')return json({items:[]});
   if(method==='GET'&&p==='/api/v1/classes/class-1')return json({id:'class-1',upload_max_mib:20});
   if(method==='POST'&&p==='/api/v1/assessments/assessment-1/trial'){
    trials.push(req.postDataJSON());return json({grading:{q1:{score:1,status:'graded'}},score:1});
   }
   errors.push('Unexpected API '+method+' '+p);return route.fulfill({status:404,json:{error:'Unexpected request'}});
  });
  await page.goto('http://127.0.0.1:5201/tests/assessment_trial_mock.html');
  await page.getByRole('button',{name:'编辑',exact:true}).click();
  async function editDescription(label,initial,markdown,rendered){
   const group=page.getByRole('group',{name:label,exact:true});
   await group.locator('.mdxeditor-rich-text-editor [contenteditable="true"]').waitFor();
   assert.equal(await group.locator('.mdxeditor-rich-text-editor strong').textContent(),initial);
   await group.getByLabel('Source mode',{exact:true}).click();
   const source=group.locator('.cm-content');
   await source.click();await source.press('ControlOrMeta+A');await page.keyboard.insertText(markdown);
   await group.getByLabel('Rich text',{exact:true}).click();
   assert.equal(await group.locator('.mdxeditor-rich-text-editor strong').textContent(),rendered);
   await group.getByRole('button',{name:'预览',exact:true}).click();
   assert.equal(await group.locator('.markdown-preview strong').textContent(),rendered);
   await group.getByRole('button',{name:'编辑',exact:true}).click();
  }
  await page.getByText('给学生的作答说明（可选）',{exact:true}).click();
  await editDescription('说明','初始作业说明','**修改后的作业说明**','修改后的作业说明');
  await editDescription('题目说明','初始题目说明','**修改后的题目说明**','修改后的题目说明');
  await page.getByRole('button',{name:'保存',exact:true}).click();
  await page.getByRole('button',{name:'教师试答',exact:true}).waitFor();
  assert(assessment.config.instructions.includes('**修改后的作业说明**'));
  assert(assessment.questions[0].description.includes('**修改后的题目说明**'));
  await page.getByRole('button',{name:'教师试答',exact:true}).click();
  await page.getByText('修改后的作业说明',{exact:true}).waitFor();
  await page.getByText('修改后的题目说明',{exact:true}).waitFor();
  await page.getByRole('radio',{name:/正确选项/}).check();
  await page.getByRole('button',{name:'提交作答',exact:true}).click();
  const confirmation=page.getByRole('dialog',{name:'提交本次作答'});
  await confirmation.getByRole('button',{name:'确认提交',exact:true}).click();
  await page.getByText(/自动评分合计：\s*1/).waitFor();
  assert.equal(trials.length,1);
  assert.deepEqual(trials[0].answers,{q1:'A'});
  await page.getByRole('button',{name:'返回列表',exact:true}).click();
  await page.getByRole('button',{name:'教师试答',exact:true}).waitFor();
  assert(!requests.some(item=>/\/attempts(?:\/|\?|$)|\/start(?:\?|$)|\/submit(?:\?|$)/.test(item)),
   'Teacher trials do not create or modify formal attempts');
  assert.deepEqual(errors,[]);
  console.log('PASS Markdown assessment editing, teacher trial submission and return without formal attempts');
 }finally{if(browser)await browser.close();await vite.close();}
}
main().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
