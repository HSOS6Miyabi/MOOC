'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const frontend=path.resolve(__dirname,'..');
const load=name=>import(pathToFileURL(require.resolve(name,{paths:[frontend]})).href);
const historyButton=page=>page.getByRole('button',{name:'代码历史',exact:true});
const historyDialog=page=>page.getByRole('dialog',{name:'代码历史',exact:true});
const tabs=page=>page.getByRole('group',{name:'Java 文件',exact:true});
const tab=(page,name)=>tabs(page).getByRole('button',{name,exact:true});
const resetButton=page=>page.getByRole('button',{name:'重置代码',exact:true});
const requireText=(target,text)=>target.getByText(text,{exact:true}).waitFor();
async function checkpoint(page){
 await page.waitForFunction(()=>Object.keys(localStorage).some(k=>k.startsWith('smartcourse-code-history:v1:')));
}
async function typeCode(page,text){
 const group=page.getByRole('group',{name:'合成源代码',exact:true});
 await group.scrollIntoViewIfNeeded();
 const surface=group.locator('.cm-content,.monaco-editor textarea.inputarea,.monaco-editor .native-edit-context').first();
 await surface.waitFor();
 await surface.focus();
 await page.keyboard.insertText(text);
}
async function main(){
 const {createServer}=await load('vite');
 const {default:react}=await load('@vitejs/plugin-react');
 const app=await createServer({configFile:false,root:frontend,plugins:[react()],server:{host:'127.0.0.1',port:0,strictPort:true,hmr:false}});
 let browser;
 try{
  await app.listen();
  const address=app.httpServer.address(),origin='http://127.0.0.1:'+address.port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  for(const width of [1440,390,320]){
   const ctx=await browser.newContext({viewport:{width,height:900},hasTouch:width<768,serviceWorkers:'block'});
   await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
   const page=await ctx.newPage(),fixture=origin+'/tests/code_history_mock.html';
   await page.goto(fixture);
   await tab(page,'Helper.java').click();
   await typeCode(page,'/* synthetic protected marker */');
   await checkpoint(page);
   await page.getByRole('button',{name:'重命名 Helper.java',exact:true}).click();
   await page.getByRole('textbox',{name:'文件名',exact:true}).fill('Renamed.java');
   await page.getByRole('button',{name:'保存',exact:true}).click();
   await tab(page,'Renamed.java').waitFor();
   page.once('dialog',confirm=>confirm.accept());
   await tabs(page).getByRole('button',{name:'移除Main.java',exact:true}).click();
   await tab(page,'Main.java').waitFor({state:'hidden'});
   await resetButton(page).click();
   const reset=page.getByRole('dialog',{name:'重置代码',exact:true});
   await reset.getByRole('button',{name:'确认重置',exact:true}).click();
   await tab(page,'Main.java').waitFor();await tab(page,'Helper.java').waitFor();
   await historyButton(page).click();
   const list=historyDialog(page);
   await list.getByRole('button',{name:/重置之前/}).click();
   await requireText(list,'Renamed.java');
   await list.getByRole('button',{name:'还原此版本',exact:true}).click();
   await tab(page,'Renamed.java').waitFor();
   assert.equal(await tab(page,'Main.java').count(),0);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   await page.evaluate(()=>{
    const put=Storage.prototype.setItem;
    window.restoreSyntheticHistoryStorage=()=>{Storage.prototype.setItem=put;};
    Storage.prototype.setItem=function(key,value){
     if(key.startsWith('smartcourse-code-history:v1:'))throw new DOMException('synthetic quota','QuotaExceededError');
     return put.call(this,key,value);
    };
   });
   try{
    await resetButton(page).click();
    await reset.getByRole('button',{name:'确认重置',exact:true}).click();
    await reset.getByRole('alert').filter({hasText:'当前代码没有改变'}).waitFor();
    assert.equal(await tab(page,'Renamed.java').count(),1);
    assert.equal(await tab(page,'Main.java').count(),0);
    await reset.getByRole('button',{name:'取消',exact:true}).click();
   }finally{await page.evaluate(()=>window.restoreSyntheticHistoryStorage());}

   // Same scope in a second real tab sees browser-local versions without mutating its current buffer.
   const second=await ctx.newPage();
   await second.goto(fixture);
   await historyButton(second).click();await historyDialog(second).getByRole('button',{name:/重置之前/}).waitFor();
   await second.reload();await historyButton(second).click();await historyDialog(second).getByRole('button',{name:/重置之前/}).waitFor();
   await second.close();
   for(const search of ['?account=fixture-b','?activity=assignment-b']){
    const other=await ctx.newPage();
    await other.goto(fixture+search);
    await historyButton(other).click();
    await historyDialog(other).getByText('还没有可用的历史版本。编辑后稍等，系统会自动保存快照。',{exact:true}).waitFor();
    await other.close();
   }
   await page.getByRole('button',{name:'切换只读',exact:true}).click();
   assert.equal(await historyButton(page).count(),0);
   const exam=await ctx.newPage();
   await exam.goto(fixture+'?exam&activity=fixture-protected');
   await typeCode(exam,'/* confidential fixture */');
   await resetButton(exam).click();
   await exam.getByRole('dialog',{name:'重置代码',exact:true}).getByRole('button',{name:'确认重置',exact:true}).click();
   await historyButton(exam).click();
   const protectedHistory=historyDialog(exam);
   await protectedHistory.getByRole('button',{name:/重置之前/}).click();
   assert.equal(await protectedHistory.locator('pre').count(),0);
   assert.equal(await exam.evaluate(()=>Object.keys(localStorage).some(key=>key.includes('fixture-protected'))),false);
   await ctx.close();
   console.log('Code-history browser scenario passed '+width+'px');
  }
 }finally{if(browser)await browser.close();await app.close();}
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
