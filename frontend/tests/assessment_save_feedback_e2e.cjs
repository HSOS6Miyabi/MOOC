'use strict';
// Place as frontend/tests/assessment_save_feedback_e2e.cjs in isolated patched checkout.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const config={duration_minutes:null,max_attempts:100,shuffle_questions:false,shuffle_options:false,single_session:false,
 disable_copy_paste:false,require_fullscreen:false,restrict_browser:false,release_scores:false,allow_late:false,late_until:null,instructions:''};
const question={id:'one',type:'single',prompt:'合成题目',points:1,options:[{id:'A',text:'是'},{id:'B',text:'否'}],answer:'A',attachments:[]};
const assessment={id:'paper',title:'合成考核',mode:'homework',published:false,can_manage:true,revision:1,config,questions:[question],attempt_count:0,question_count:1};
const list='/api/v1/classes/class-1/assessments',item='/api/v1/assessments/paper',message='合成错误：请检查所填内容';
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-save-feedback-'));
 const server=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,plugins:[react()],
  optimizeDeps:{entries:['tests/assessment_trial_mock.html']},server:{host:'127.0.0.1',port:0,hmr:false}});
 let browser;
 try{
  await server.listen();
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  for(const width of [1440,390,320]){
   const context=await browser.newContext({viewport:{width,height:820},isMobile:width<500,hasTouch:width<500});
   try{
    const page=await context.newPage();page.setDefaultTimeout(12000);
    const posts=[];let rejectRead=false;let saved=structuredClone(assessment);const panics=[];
    page.on('pageerror',err=>panics.push(err.message));
    await page.route('**/api/v1/**',route=>{
     const req=route.request(),method=req.method(),pathname=new URL(req.url()).pathname;
     if(method==='GET'&&pathname===list)return route.fulfill({json:{items:[saved],judge_runtimes:[]}});
     if(method==='GET'&&pathname==='/api/v1/classes/class-1/questions')return route.fulfill({json:{items:[],judge_runtimes:[]}});
     if(method==='GET'&&pathname==='/api/v1/classes/class-1')return route.fulfill({json:{id:'class-1',upload_max_mib:20}});
     if(method==='GET'&&pathname===item)return rejectRead?route.fulfill({status:400,json:{error:'合成读取错误'}}):route.fulfill({json:saved});
     if(method==='PATCH'&&pathname===item){
      posts.push(req.postDataJSON());
      if(posts.length===1)return route.fulfill({status:400,json:{error:message}});
      saved={...saved,...posts.at(-1)};return route.fulfill({json:saved});
     }
     return route.fulfill({status:404,json:{error:'Unexpected synthetic route'}});
    });
    await page.goto('http://127.0.0.1:'+server.httpServer.address().port+'/tests/assessment_trial_mock.html');
    const edit=page.getByRole('button',{name:'编辑',exact:true}),save=page.getByRole('button',{name:'保存',exact:true});
    await edit.click();
    const draft=page.getByRole('textbox',{name:'标题',exact:true});await draft.fill('保留草稿 '+width);
    await save.click();
    const alert=page.locator('.editor-actions').getByRole('alert');await alert.waitFor();
    assert.equal(await alert.textContent(),message);
    assert.equal(await save.getAttribute('aria-describedby'),await alert.getAttribute('id'));
    assert.equal(await page.getByRole('region',{name:'操作错误'}).getByText(message,{exact:true}).count(),0);
    assert.equal(await draft.inputValue(),'保留草稿 '+width);
    const errRect=await alert.boundingBox(),saveRect=await save.boundingBox();
    assert(errRect&&saveRect&&errRect.y+errRect.height<=saveRect.y,'save error occupies its own row');
    assert(await save.evaluate(button=>{
     const rect=button.getBoundingClientRect();
     return button.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2));
    }),'save must receive a real pointer click without dismissing anything');
    await save.click();await edit.waitFor();
    assert.equal(posts.length,2);assert.deepEqual(posts[0],posts[1]);assert.equal(await alert.count(),0);
    rejectRead=true;await edit.click();
    await page.getByRole('alert').filter({hasText:'合成读取错误'}).waitFor();
    assert.equal(await alert.count(),0,'a read error still uses the preexisting error flow');
    assert.deepEqual(panics,[]);
    console.log('PASS scoped save retry and existing load error '+width);
   }finally{await context.close();}
  }
 }finally{if(browser)await browser.close();await server.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
