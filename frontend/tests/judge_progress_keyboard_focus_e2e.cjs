'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {judgeProgressFixture}=require('./judge_progress_overlay_scenarios.cjs');
const root=path.resolve(__dirname,'..'),red=process.env.SC_PROG_FOCUS_BASELINE==='1';
const hasFocus=loc=>loc.evaluate(e=>document.activeElement===e);
async function verify(browser,origin,w,mode){
 const context=await browser.newContext({viewport:{width:w,height:760},isMobile:w<500,hasTouch:w<500,serviceWorkers:'block'});
 const page=await context.newPage();page.setDefaultTimeout(10000);
 const job='progress-run-'+w+'-'+(mode==='app'?1:2),id='overlay-'+w;
 let runCalls=0,reads=0,otherWrites=0;
 try{
  await page.route('**/*',r=>{
   const req=r.request(),u=new URL(req.url()),p=u.pathname;
   if(u.origin!==origin)return r.abort();
   if(!p.startsWith('/api/'))return r.continue();
   if(p.endsWith('/jobs/'+job+'/events'))return r.continue();
   if(p.endsWith('/jobs/'+job)){reads++;return r.fulfill({status:503,json:{}});}
   if(p.endsWith('/run')&&req.method()==='POST'){runCalls++;return r.fulfill({json:{job_id:job,status:'queued'}});}
   if(p.endsWith('/events')||p.endsWith('/grade-events'))return r.fulfill({status:204});
   if(req.method()!=='GET'){otherWrites++;return r.abort();}
   return r.fulfill({json:{id,title:'合成判题进度',mode:'lab',status:'working',deadline:new Date(Date.now()+1e6).toISOString(),
    config:{single_session:false,require_fullscreen:false},questions:[{id:'q1',type:'java',points:10,prompt:'合成题目',
    judge_mode:'stdio',entrypoint:'Main',starter_files:[{name:'Main.java',content:'class Main {}'}]}],answers:{}}});
  });
  await page.goto(origin+'/tests/code_editor_mock.html?attempt=1&realId='+id);
  const text=page.locator(w<500?'.cm-content':'textarea.inputarea');
  await text.waitFor({state:'attached'});
  if(mode==='app'){
   await page.getByRole('button',{name:'全屏编辑',exact:true}).click();
   await page.locator('.java-editor-focus-mode').waitFor();
  }else{
   await page.evaluate(()=>{
    const trigger=document.createElement('button');trigger.textContent='合成系统全屏';
    trigger.style.cssText='position:fixed;top:0;left:0;z-index:1002';
    trigger.onclick=()=>{void document.querySelector('.java-answer').requestFullscreen();trigger.remove();};
    document.body.append(trigger);
   });
   await page.getByRole('button',{name:'合成系统全屏',exact:true}).click();
   await page.waitForFunction(()=>document.fullscreenElement?.classList.contains('java-answer'));
  }
  await page.locator('.java-toolbar-run').click();
  const toast=page.locator('.judge-progress-toast[data-phase="queued"]');
  await toast.waitFor();
  const close=toast.getByRole('button',{name:'关闭判题进度',exact:true});
  assert(await close.evaluate(button=>{
   const box=button.getBoundingClientRect(),t=button.closest('section').getBoundingClientRect();
   return box.width>=44&&box.height>=44&&t.left>=0&&t.right<=innerWidth&&t.bottom<=innerHeight&&
    document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)?.closest('button')===button;
  }));
  if(mode==='app')assert(await toast.evaluate(el=>el.parentElement.classList.contains('java-editor-focus-mode')));
  else assert(await toast.evaluate(el=>document.fullscreenElement.contains(el)));
  await text.focus();assert(await hasFocus(text));
  await close.focus();assert(await hasFocus(close));
  await page.keyboard.press('Enter');await toast.waitFor({state:'hidden'});
  assert.equal(await hasFocus(text),!red,'keyboard dismissal should restore the prior focused editor control');
  if(red)assert(await page.evaluate(()=>document.activeElement===document.body));
  if(mode==='app')assert.equal(await page.locator('.java-editor-focus-mode').count(),1);
  else assert(await page.evaluate(()=>document.fullscreenElement?.classList.contains('java-answer')));
  assert.equal(runCalls,1);assert.equal(reads,0);assert.equal(otherWrites,0);
  console.log(JSON.stringify({w,mode,visiblyClosable:true,restored:!red,fullscreenUnaffected:true,syntheticRun:runCalls,jobReads:reads,otherWrites}));
 }finally{await context.close();}
}
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const mock=judgeProgressFixture(),cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-progress-keyboard-vite-'));
 const vite=await createServer({configFile:false,root,cacheDir,plugins:[mock.plugin,react()],optimizeDeps:{entries:['tests/code_editor_mock.html']},
 server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[root,fs.realpathSync(path.join(root,'node_modules'))]}}});
 let browser;
 try{
  await vite.listen();
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
  const base='http://127.0.0.1:'+vite.httpServer.address().port;
  for(const width of [320,390,1440])for(const mode of ['app','native'])await verify(browser,base,width,mode);
 }finally{await browser?.close();await vite.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
