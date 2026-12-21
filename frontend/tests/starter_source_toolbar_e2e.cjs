'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
let origin=process.env.SMARTCOURSE_UI_ORIGIN;
const output=path.join(process.env.SMARTCOURSE_VISUAL_DIR||'.local/ui-visual','starter-source-toolbar');
const languages=[['java','.java'],['kotlin','.kt'],['python','.py']];
async function main(){
 fs.mkdirSync(output,{recursive:true});
 let vite;
 if(!origin){
  const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
  vite=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir:path.join(output,'vite-cache'),plugins:[react()],
   optimizeDeps:{entries:['tests/starter_source_toolbar_mock.html']},server:{host:'127.0.0.1',port:0,hmr:false}});
  await vite.listen();origin='http://127.0.0.1:'+vite.httpServer.address().port;
 }
 const browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
 const receipts=[];
 try{for(const width of [320,390,1440])for(const theme of ['light','dark'])for(const [language,extension] of languages){
  const ctx=await browser.newContext({viewport:{width,height:900},colorScheme:theme});
  const page=await ctx.newPage(),errors=[],unexpected=[],mutations=[];
  page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message));
  await ctx.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==origin){unexpected.push(url.protocol);return route.abort()}if(url.pathname.startsWith('/api/')){if(req.method()!=='GET')mutations.push(req.method());return route.fulfill({json:{},status:404})}return route.continue()});
  const state=()=>page.evaluate(()=>window.starterQa);
  try{
   await page.goto(`${origin}/tests/starter_source_toolbar_mock.html?language=${language}&theme=${theme}`);
   await page.getByRole('tab',{name:'学生代码与样例',exact:true}).click();
   const source=page.locator('[data-source-kind="starter_files"]');await source.waitFor({state:'visible'});
   const add=source.getByRole('button',{name:'添加初始源码',exact:true}),collapse=source.getByRole('button',{name:'收起代码编辑器',exact:true});
   const collapsed=source.locator('.java-starter-collapsed');
   const shot=async label=>{if(language==='java')await source.screenshot({path:path.join(output,`${width}-${theme}-${label}.png`),animations:'disabled'})};
   async function measure(n){
    await collapsed.waitFor({state:'visible'});assert.equal(await source.locator('.java-files-toolbar').count(),1);assert.equal(await add.isVisible(),true);
    const r=await collapsed.evaluate(el=>{const bounds=e=>{const b=e.getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:b.height,right:b.right}};const add=el.querySelector('.java-new-file'),edit=el.querySelector('.java-starter-edit');return {toolbar:bounds(el),add:bounds(add),edit:edit?bounds(edit):null,addText:getComputedStyle(add.querySelector('span')).display,scroll:document.documentElement.scrollWidth,viewport:document.documentElement.clientWidth}});
    assert(r.add.height>=44&&r.add.width>=44&&r.addText!=='none',r);assert(r.scroll<=r.viewport+1,r);assert(r.add.x>=r.toolbar.x-1&&r.add.right<=r.toolbar.right+1,r);
    if(n){assert(r.edit&&r.edit.height>=44&&r.edit.width>=44&&r.edit.right<=r.toolbar.right+1,r);if(width===1440||r.add.width+r.edit.width+8<=r.toolbar.width-1)assert(Math.abs(r.add.y-r.edit.y)<=2,r);assert.equal(await source.getByRole('button',{name:`编辑源码（${n} 个文件）`,exact:true}).count(),1)}
    else {assert(!r.edit);assert.equal(await collapsed.getByText('0 个文件',{exact:true}).count(),1)}
    return r;
   }
   const empty=await measure(0);await shot('empty');const before=await state();assert.deepEqual(before.value.starter_files,[]);
   // Ordinary canceled add: does not change the question, and the original add transition opens its editor.
   await add.focus();await add.press('Enter');let dialog=source.getByRole('dialog',{name:/创建.*文件/});await dialog.waitFor();await dialog.getByRole('button',{name:'取消',exact:true}).click();assert.deepEqual((await state()).value,before.value);assert.equal((await state()).changes,before.changes);
   await add.click();dialog=source.getByRole('dialog',{name:/创建.*文件/});await dialog.waitFor();const defaultName=await dialog.getByRole('textbox').inputValue();assert(defaultName.endsWith(extension),defaultName);await dialog.getByRole('button',{name:'创建',exact:true}).click();await page.waitForFunction(()=>window.starterQa.value.starter_files.length===1);await collapse.click();const one=await measure(1);await shot('one');const first=(await state()).value.starter_files[0];
   // Explicit edit and close do not mutate source or trigger saving/network requests.
   const beforeOpen=await state();await source.getByRole('button',{name:'编辑源码（1 个文件）',exact:true}).click();await collapse.waitFor();await collapse.click();assert.deepEqual(await state(),beforeOpen);
   await add.click();dialog=source.getByRole('dialog',{name:/创建.*文件/});await dialog.waitFor();await dialog.getByRole('textbox').fill('Helper'+extension);await dialog.getByRole('button',{name:'创建',exact:true}).click();await page.waitForFunction(()=>window.starterQa.value.starter_files.length===2);await collapse.click();const multi=await measure(2);await shot('multiple');
   await source.getByRole('button',{name:'编辑源码（2 个文件）',exact:true}).click();await collapse.waitFor();await source.getByRole('button',{name:'Helper'+extension,exact:true}).click();const rename=source.getByRole('button',{name:'重命名 Helper'+extension,exact:true});await rename.click();dialog=source.getByRole('dialog',{name:/重命名.*文件/});await dialog.getByRole('textbox').fill('Renamed'+extension);await dialog.getByRole('button',{name:'取消',exact:true}).click();assert.equal((await state()).value.starter_files[1].name,'Helper'+extension);
   await rename.click();dialog=source.getByRole('dialog',{name:/重命名.*文件/});await dialog.getByRole('textbox').fill('Renamed'+extension);await dialog.getByRole('button',{name:'保存',exact:true}).click();await page.waitForFunction(ext=>window.starterQa.value.starter_files[1].name==='Renamed'+ext,extension);await collapse.click();await measure(2);
   const after=await state();assert.deepEqual(after.value.starter_files[0],first);assert.deepEqual({...after.value,starter_files:[]},{...before.value,starter_files:[]});assert.deepEqual(mutations,[]);assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
   receipts.push({width,theme,language,empty,one,multi,changes:after.changes-before.changes});console.log('PASS',width,theme,language);
  }finally{await ctx.close()}
 }}finally{await browser.close();if(vite)await vite.close()}
 fs.writeFileSync(path.join(output,'receipt.json'),JSON.stringify(receipts,null,2));console.log(`Verified ${receipts.length} teacher starter toolbar cases`);
}
main().catch(e=>{console.error(e);process.exitCode=1});