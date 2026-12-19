'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

async function fitAndFocus(page,width,toolbar,add,full){
 await add.evaluate(el=>el.scrollIntoView({block:'nearest',inline:'nearest'}));
 const sizes=await Promise.all([toolbar.boundingBox(),add.boundingBox(),full.boundingBox()]);
 assert(sizes.every(Boolean));
 if(width<500)for(const [index,b] of sizes.entries()){
  assert(b.x>=0&&b.x+b.width<=width+1,JSON.stringify(b));
  if(index>0)assert(b.width>=44&&b.height>=44,'Touch control is less than 44×44: '+JSON.stringify(b));
 }
 const geometry=await page.evaluate(()=>{
  const tabs=document.querySelector('.java-files-toolbar>.code-tabs');
  return {document:document.documentElement.scrollWidth,width:window.innerWidth,tabs:tabs.clientWidth,
   fullTabs:tabs.scrollWidth,scrollable:['auto','scroll'].includes(getComputedStyle(tabs).overflowX)};
 });
 assert(geometry.document<=geometry.width+1,JSON.stringify(geometry));
 if(width<500)assert(geometry.tabs>0&&geometry.fullTabs>geometry.tabs&&geometry.scrollable,JSON.stringify(geometry));
}

async function main(){
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-compact-toolbar-vite-'));
 const artifacts=path.resolve(process.env.SMARTCOURSE_EDITOR_ARTIFACT_DIR||cacheDir);
 fs.mkdirSync(artifacts,{recursive:true});
 const vite=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,plugins:[react()],
  optimizeDeps:{entries:['tests/code_editor_mock.html']},server:{host:'127.0.0.1',port:0,hmr:false}});
 let browser;
 try{
  await vite.listen();
  const base='http://127.0.0.1:'+vite.httpServer.address().port;
  browser=await chromium.launch({headless:true,...(process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE?
                                               {executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE}:{})});
  for(const width of [320,390,1440]){
   const mobile=width<500,page=await browser.newPage({viewport:{width,height:mobile?750:800},hasTouch:mobile,isMobile:mobile});
   const errors=[];page.on('pageerror',e=>errors.push(e.message));
   try{
    await page.route('**/api/v1/**',route=>route.fulfill({json:{
     id:'mock-attempt',title:'Compact toolbar regression',mode:'lab',status:'working',can_manage:false,
     deadline:new Date(Date.now()+3600000).toISOString(),config:{single_session:false,require_fullscreen:false},
     questions:[{id:'q1',type:'java',points:10,prompt:'Source file toolbar',entrypoint:'Main',judge_mode:'stdio',
      starter_files:[{name:'Main.java',content:'public class Main {}'},
       {name:'IntentionallyLongSupportFilenameForHorizontalNavigation.java',content:'class Support {}'}],
      samples:[{input:'4',expected:'8'}]}],answers:{}
    }}));
    await page.goto(base+'/tests/code_editor_mock.html?attempt=1');
    const workspace=page.locator('.java-file-workspace').first();
    const toolbar=workspace.locator('.java-files-toolbar');
    const add=toolbar.getByRole('button',{name:'新建',exact:true});
    const full=toolbar.getByRole('button',{name:'全屏编辑',exact:true});
    const mainRun=page.locator('.java-primary-run');
    const innerRun=toolbar.getByRole('button',{name:'运行代码',exact:true});
    const sampleRun=page.getByRole('button',{name:'运行样例',exact:true});
    await full.waitFor();
    assert.equal(await add.getAttribute('title'),'新建');
    assert.equal(await full.getAttribute('title'),'全屏编辑');
    assert.equal(await full.getAttribute('aria-pressed'),'false');
    await fitAndFocus(page,width,toolbar,add,full);
    for(const button of [add,full,innerRun]){
     assert.equal(await button.locator('.java-toolbar-button-text').isVisible(),!mobile);
     assert(await button.locator('svg').isVisible());
     const bounds=await button.boundingBox();assert(bounds.width>=44&&bounds.height>=44);
    }
    assert.equal(await mainRun.locator('.java-run-label').isVisible(),!mobile);
    assert.equal(await mainRun.locator('.java-run-short-label').isVisible(),mobile);
    assert.equal((await sampleRun.innerText()).trim(),'运行样例');
    if(width===320){
     await toolbar.scrollIntoViewIfNeeded();
     await page.screenshot({path:path.join(artifacts,'smartcourse-mobile-toolbar-320.png'),animations:'disabled'});
    }
    await toolbar.getByRole('button',{name:'Main.java',exact:true}).focus();
    let reachedAdd=false;
    for(let n=0;n<12;n++){
     await page.keyboard.press('Tab');
     if(await add.evaluate(b=>b===document.activeElement)){reachedAdd=true;break;}
    }
    assert(reachedAdd,'Tab reaches new file, including horizontally scrollable tab strips');
    await page.keyboard.press('Enter');
    const field=workspace.getByLabel('新文件名',{exact:true});
    await field.waitFor();
    await page.keyboard.press('Escape');
    await field.waitFor({state:'hidden'});
    assert(await add.evaluate(b=>b===document.activeElement));
    await page.keyboard.press('Tab');
    assert(await innerRun.evaluate(b=>b===document.activeElement),'the first fixed action is run');
    await page.keyboard.press('Tab');
    assert(await full.evaluate(b=>b===document.activeElement),'next Tab reaches full-screen button');
    await page.keyboard.press('Enter');
    const close=toolbar.getByRole('button',{name:'退出全屏',exact:true});
    await close.waitFor();
    assert.equal(await close.getAttribute('title'),'退出全屏');
    assert.equal(await close.getAttribute('aria-pressed'),'true');
    assert.equal(await close.locator('.java-toolbar-button-text').isVisible(),!mobile);
    await fitAndFocus(page,width,toolbar,add,close);
    if(width===390)await page.screenshot({path:path.join(artifacts,'smartcourse-mobile-toolbar-390-fullscreen.png'),animations:'disabled'});
    if(mobile)await close.tap();else await close.click();
    await full.waitFor();
    if(mobile){
     await add.tap();
     await field.waitFor();
     await workspace.getByRole('button',{name:'取消',exact:true}).tap();
     await field.waitFor({state:'hidden'});
    }
    assert.deepEqual(errors,[]);
    console.log('PASS toolbar',width,'primary/sample labels, focus and click');
   }finally{await page.close();}
  }
  console.log('PASS responsive file toolbar on mobile and desktop; artifacts: '+artifacts);
 }finally{if(browser)await browser.close();await vite.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1});
