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
 if(width<500){
  const row=await toolbar.evaluate(el=>{
   const rect=el.getBoundingClientRect();
   const children=[...el.children].filter(child=>getComputedStyle(child).display!=='none').map(child=>{
    const r=child.getBoundingClientRect();return {className:child.className,top:r.top,bottom:r.bottom,width:r.width};
   });
   return {left:rect.left,right:rect.right,width:rect.width,height:rect.height,children};
  });
  assert(row.left>=0&&row.right<=width+1&&row.width<=width&&row.height<=56,JSON.stringify(row));
  const centers=row.children.map(child=>(child.top+child.bottom)/2);
  assert(centers.length>=2&&Math.max(...centers)-Math.min(...centers)<=1,JSON.stringify(row));
 }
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
    const initialSource='public class Main {}';
    await page.routeWebSocket('**/editor-ws/**',socket=>socket.onMessage(payload=>{
     const message=JSON.parse(payload.toString());
     if(!message.op){socket.send(JSON.stringify({type:'ready',role:'writer',capabilities:{diagnostics:true}}));return;}
     if(message.op==='read')socket.send(JSON.stringify({type:'state',name:message.name,rev:1,text:initialSource}));
     else if(message.op==='diagnostics')socket.send(JSON.stringify({type:'result',id:message.id,rev:message.rev,data:[]}));
     else if(message.op==='update')socket.send(JSON.stringify({type:'ack',name:message.name,rev:2}));
     else if(message.id)socket.send(JSON.stringify({type:'result',id:message.id,rev:message.rev,data:null}));
    }));
    await page.route('**/api/v1/**',route=>route.fulfill({json:{
     id:'mock-attempt',title:'Compact toolbar regression',mode:'lab',status:'working',can_manage:false,
     editor_gateway_enabled:true,
     deadline:new Date(Date.now()+3600000).toISOString(),config:{single_session:false,require_fullscreen:false},
     questions:[{id:'q1',type:'java',points:10,prompt:'Source file toolbar',entrypoint:'Main',judge_mode:'stdio',
      starter_files:[{name:'Main.java',content:initialSource},
       {name:'IntentionallyLongSupportFilenameForHorizontalNavigation.java',content:'class Support {}'}],
      samples:[{input:'4',expected:'8'}]}],answers:{}
    }}));
    await page.goto(base+'/tests/code_editor_mock.html?attempt=1');
    const workspace=page.locator('.java-file-workspace').first();
    const toolbar=workspace.locator('.java-files-toolbar');
    const actionSurface=toolbar.locator('.java-toolbar-actions');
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
    await page.waitForFunction(()=>document.querySelector('.java-static-diagnostics-toggle')?.getAttribute('aria-label')==='错误（0）');
    const ordered=actionSurface.locator('button:visible:enabled');
    const actions=await ordered.evaluateAll(buttons=>buttons.map(button=>({
     element:button.className,
     name:button.getAttribute('aria-label')||button.getAttribute('title')||button.innerText.trim()
    })));
    assert(actions[0]?.element.includes('java-toolbar-run'),JSON.stringify(actions));
    assert(actions.some(action=>action.element.includes('code-history-button')&&action.name==='代码历史'),JSON.stringify(actions));
    assert(actions.some(action=>action.element.includes('java-static-diagnostics-toggle')&&/^错误(?:（\d+）)?$/.test(action.name)),JSON.stringify(actions));
    assert(actions.some(action=>action.element.includes('editor-preferences-trigger')&&action.name==='编辑器设置'),JSON.stringify(actions));
    assert(actions.at(-1)?.element.includes('java-focus-toggle')&&actions.at(-1).name==='全屏编辑',JSON.stringify(actions));
    if(mobile){
     const layout=await actionSurface.evaluate(el=>{
      const secondary=el.querySelector('.java-secondary-tools'),style=getComputedStyle(secondary),rect=el.getBoundingClientRect();
      return {left:rect.left,right:rect.right,width:rect.width,scrollWidth:document.documentElement.scrollWidth,
       viewportWidth:innerWidth,secondaryClientWidth:secondary.clientWidth,secondaryScrollWidth:secondary.scrollWidth,
       secondaryOverflowX:style.overflowX};
     });
     assert(layout.left>=0&&layout.right<=width+1&&layout.scrollWidth<=layout.viewportWidth+1,JSON.stringify(layout));
     assert(layout.secondaryClientWidth>0&&layout.secondaryScrollWidth>=layout.secondaryClientWidth&&
      ['auto','scroll'].includes(layout.secondaryOverflowX),JSON.stringify(layout));
     const touchTargets=await ordered.evaluateAll(buttons=>buttons.map(button=>{
      const r=button.getBoundingClientRect();return {name:button.getAttribute('aria-label')||button.title||button.innerText.trim(),width:r.width,height:r.height};
     }));
     for(const target of touchTargets)assert(target.width>=44&&target.height>=44,JSON.stringify({layout,target}));
    }
    const reset=toolbar.getByRole('button',{name:'重置代码',exact:true});
    if(await reset.count())assert(await reset.isDisabled(),'disabled reset stays out of the Tab sequence');
    await page.keyboard.press('Tab');
    assert(await ordered.nth(0).evaluate(b=>b===document.activeElement),'the first toolbar action is run');
    for(let index=1;index<actions.length;index++){
     await page.keyboard.press('Tab');
     const current=await ordered.nth(index).evaluate(button=>({focused:button===document.activeElement,
      name:button.getAttribute('aria-label')||button.getAttribute('title')||button.innerText.trim()}));
     assert(current.focused,JSON.stringify({index,actions,current}));
     assert.equal(current.name,actions[index].name);
    }
    assert(await full.evaluate(b=>b===document.activeElement),'Tab reaches full-screen after every enabled secondary action');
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
