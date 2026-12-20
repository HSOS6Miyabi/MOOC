'use strict';
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const variants={
 java:{file:'Main.java',entry:'Solution',prefix:'A',first:'ArrayList',
  source:'public class Solution {\n    public int twoSum(int[] nums, int target) {\n        int n = nums.length;\n        \n        return n;\n    }\n}\n'},
 kotlin:{file:'Main.kt',entry:'MainKt',prefix:'pri',first:'print',
  source:'fun main() {\n    val n = 1\n\n    \n    println(n)\n}\n'},
 python:{file:'main.py',entry:'main.py',prefix:'pri',first:'print',
  source:'def solve():\n    n = 1\n\n    \n    return n\n\nsolve()\n'},
};
const frozen='f4f7e63561947d5b86002140d12d60cd1a717fae';
const root=path.resolve(__dirname,'..');
const before=process.env.SMARTCOURSE_EDITOR_BASELINE==='1';
const baselineFiles=new Set(['src/components/CodeEditor.tsx','src/components/DesktopCodeEditor.tsx']);
const portable=p=>p.replaceAll('\\','/');
const fixturePlugin={
 name:'editor-viewport-fixture',enforce:'pre',
 load(id){
  if(!before)return;
  const p=portable(path.relative(root,id));
  if(baselineFiles.has(p))return execFileSync('git',['-C',root,'show',frozen+':frontend/'+p],{encoding:'utf8'});
 },
 transform(source,id){
  if(portable(path.relative(root,id))==='tests/code_editor_mock.tsx')
   return source+`
window.__setTestMonacoTheme=async theme=>(await import('monaco-editor/esm/vs/editor/editor.api')).editor.setTheme(theme);
window.__testEditorText=async mobile=>mobile?
 (await import('@codemirror/view')).EditorView.findFromDOM(document.querySelector('.cm-editor')).state.doc.toString():
 (await import('monaco-editor/esm/vs/editor/editor.api')).editor.getModels()[0].getValue();
`;
 }
};
const tailCode='public class Solution {\n    public int twoSum(int[] nums, int target) {\n'+
 Array.from({length:38},(_,i)=>'        int n'+i+' = '+i+';\n').join('')+'        \n    }\n}\n';

async function actualAttempt(page,base,variant,source,theme,scroll,mobile,editorGateway=false){
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/api/v1/**',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({
  id:'viewport-attempt',title:'Editor viewport test',mode:'exam',status:'working',can_manage:false,editor_gateway_enabled:editorGateway,
  deadline:new Date(Date.now()+3600000).toISOString(),config:{single_session:false,require_fullscreen:false,restrict_browser:false,disable_copy_paste:false},
  questions:[{id:'q1',type:'java',language:variant.file.endsWith('.kt')?'kotlin':variant.file.endsWith('.py')?'python':'java',
  points:10,prompt:'Local editor regression fixture',entrypoint:variant.entry,starter_files:[{name:variant.file,content:source}]}],answers:{}
 })}));
 await page.goto(base+'/tests/code_editor_mock.html?attempt=1');
 const editor=page.locator(mobile?'.cm-editor':'.desktop-code-editor').first();
 const input=editor.locator(mobile?'.cm-content':'textarea.inputarea');
 await input.waitFor({state:'attached'});
 if(variant.file==='Main.java')await page.locator('.java-file-workspace .notice').filter({hasText:'Solution.java'}).waitFor();
 if(theme==='dark'&&!mobile){
  await page.evaluate(()=>window.__setTestMonacoTheme('vs-dark'));
  await editor.locator('.monaco-editor.vs-dark').waitFor();
 }
 if(scroll){
  await page.evaluate(y=>window.scrollTo(0,y),scroll);
  await page.waitForFunction(()=>window.scrollY>0);
 }
 return {editor,input,errors};
}
async function goToEntry(page,input,tail=false){
 await input.focus();
 await page.keyboard.press(tail?'Control+End':'Control+Home');
 for(let i=0;i<3;i++)await page.keyboard.press(tail?'ArrowUp':'ArrowDown');
 await page.keyboard.press('End');
}
async function popup(page,prefix,mobile){
 await page.keyboard.type(prefix);
 const list=page.locator(mobile?'.cm-tooltip-autocomplete':'.suggest-widget.visible').first();
 await list.waitFor({state:'visible',timeout:12000});
 const rows=list.locator(mobile?'li[role=option]':'.monaco-list-row');
 await rows.first().waitFor();
 return {list,rows};
}
async function geometry(page,mobile){
 return page.evaluate(mobile=>{
  const widget=document.querySelector(mobile?'.cm-tooltip-autocomplete':'.suggest-widget.visible');
  const editor=document.querySelector(mobile?'.cm-editor':'.desktop-code-editor');
  const notice=[...document.querySelectorAll('.java-file-workspace .notice')].find(el=>el.textContent.includes('Solution.java'));
  const rect=el=>{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,b:r.bottom,w:r.width,h:r.height};};
  const list=widget.querySelectorAll(mobile?'li[role=option]':'.monaco-list-row');
  const rows=[...list].slice(0,4).map(el=>{
    const r=el.getBoundingClientRect(),x=r.left+Math.min(38,r.width/2);
    const inside=y=>{const hit=document.elementFromPoint(x,y);return !!hit&&el.contains(hit);};
    return {label:el.getAttribute('aria-label')||el.textContent,selected:el.classList.contains('focused')||el.getAttribute('aria-selected')==='true',
      top:r.top,bottom:r.bottom,hit:[inside(r.top+2),inside(r.bottom-2)]};
  });
  return {widget:rect(widget),editor:rect(editor),notice:notice?rect(notice):null,rows,scrollY:window.scrollY};
 },mobile);
}
async function hasEditorText(editor,mobile,word){
 await editor.locator(mobile?'.cm-line':'.view-line').filter({hasText:word}).first().waitFor();
}
async function navigation(page,input,editor,mobile,variant){
 await page.evaluate(()=>{
  const entry=new URL(location.href);
  entry.searchParams.set('history','a');history.pushState({},'',entry);
  entry.searchParams.set('history','b');history.pushState({},'',entry);
  window.probeKeys=[];
  window.addEventListener('keydown',e=>{
   if((e.altKey&&(e.key==='ArrowLeft'||e.key==='ArrowRight'))||e.key==='Backspace'){
    const target=e.target;
    setTimeout(()=>window.probeKeys.push({key:e.key,alt:e.altKey,trusted:e.isTrusted,canceled:e.defaultPrevented,
      inEditor:!!target.closest('.desktop-code-editor,.cm-content')}));
   }
  },true);
 });
 const url=page.url();
 await input.focus();
 for(const key of ['Alt+ArrowLeft','Alt+ArrowRight'])await page.keyboard.press(key);
 await page.waitForFunction(()=>window.probeKeys.filter(v=>v.alt).length===2);
 const editorKeys=await page.evaluate(()=>window.probeKeys.slice(0,2));
 for(const v of editorKeys)assert(v.trusted&&v.canceled&&v.inEditor,JSON.stringify(v));
 assert.equal(page.url(),url);
 assert(await input.evaluate(el=>el===document.activeElement||el.contains(document.activeElement)));
 await page.keyboard.press('Control+a');
 await page.keyboard.press('Delete');
 await page.keyboard.press('Backspace');
 await page.waitForFunction(()=>window.probeKeys.some(v=>v.key==='Backspace'));
 const del=await page.evaluate(()=>window.probeKeys.find(v=>v.key==='Backspace'));
 assert(del.trusted&&del.canceled&&del.inEditor,JSON.stringify(del));
 assert.equal(page.url(),url);
 await page.keyboard.press('Control+z');
 await hasEditorText(editor,mobile,variant.file.endsWith('.py')?'def solve':variant.file.endsWith('.kt')?'fun main':'class Solution');
 const original=await page.evaluate(mobile=>window.__testEditorText(mobile),mobile);
 await page.keyboard.press('Control+End');
 await page.keyboard.type('undo_probe_X');
 const beforeDelete=editor.locator(mobile?'.cm-line':'.view-line').filter({hasText:'undo_probe_X'});
 const waitModel=suffix=>page.waitForFunction(async ({mobile,expected})=>(await window.__testEditorText(mobile))===expected,
  {mobile,expected:original+suffix});
 await waitModel('undo_probe_X');
 await beforeDelete.first().waitFor();
 await page.keyboard.press('Backspace');
 await waitModel('undo_probe_');
 // Monaco renders on a later frame; the shorter marker matches both DOM states.
 await beforeDelete.first().waitFor({state:'hidden'});
 await hasEditorText(editor,mobile,'undo_probe_');
 const outside=page.locator('body').getByTestId('outside-editor');
 await page.evaluate(()=>{
  const button=document.createElement('button');button.type='button';button.textContent='Outside editor';
  button.dataset.testid='outside-editor';document.body.append(button);
 });
 await outside.focus();
 await page.keyboard.press('Alt+ArrowLeft');
 await page.waitForFunction(()=>window.probeKeys.filter(v=>v.alt).length===3);
 const outsideKey=await page.evaluate(()=>window.probeKeys.filter(v=>v.alt).at(-1));
 assert(outsideKey.trusted&&!outsideKey.canceled&&!outsideKey.inEditor,JSON.stringify(outsideKey));
 if(page.url()===url)await page.goBack();
 assert(new URL(page.url()).searchParams.get('history')==='a','browser history entries stay usable');
}
async function main(){
 const {createServer}=await import('vite');
 const {default:react}=await import('@vitejs/plugin-react');
 const cache=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-editor-viewport-'));
 const artifacts=path.resolve(process.env.SMARTCOURSE_EDITOR_ARTIFACT_DIR||cache);
 fs.mkdirSync(artifacts,{recursive:true});
 const vite=await createServer({configFile:false,root,cacheDir:cache,plugins:[fixturePlugin,react()],
  optimizeDeps:{entries:['tests/code_editor_mock.html']},server:{host:'127.0.0.1',port:0,hmr:false}});
 let browser;
 try{
  await vite.listen();
  const base='http://127.0.0.1:'+vite.httpServer.address().port;
  browser=await chromium.launch({headless:true,...(process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE?
                                             {executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE}:{})});
  const scenarios=before?
   [{language:'java',theme:'light',height:500,screenshot:'java-before-500'}]:[
    {language:'java',theme:'light',height:500,accept:'Enter',screenshot:'java-after-500'},
    {language:'java',theme:'dark',height:640,scroll:110,tail:true,accept:'Tab',screenshot:'java-dark-tail-scrolled'},
    {language:'kotlin',theme:'light',height:500,accept:'Tab',screenshot:'kotlin-after'},
    {language:'python',theme:'light',height:500,accept:'Enter',screenshot:'python-after'},
    {language:'java',theme:'light',height:800,mobile:true,screenshot:'java-mobile-after'},
  ];
  for(const s of scenarios){
   const v=variants[s.language],source=s.tail?tailCode:v.source;
   const page=await browser.newPage({viewport:{width:s.mobile?390:1440,height:s.height},colorScheme:s.theme,
    hasTouch:!!s.mobile,isMobile:!!s.mobile});
   try{
    const {editor,input,errors}=await actualAttempt(page,base,v,source,s.theme,s.scroll,s.mobile);
    await goToEntry(page,input,s.tail);
    const {list,rows}=await popup(page,v.prefix,s.mobile);
    const g=await geometry(page,s.mobile);
    console.log(JSON.stringify({name:s.screenshot,...g}));
    assert(g.rows.length>0&&g.rows[0].label.includes(v.first),JSON.stringify(g.rows));
    assert(g.rows[0].selected||s.mobile,'expects the visible selected first suggestion');
    if(s.screenshot==='java-before-500'||s.screenshot==='java-after-500'){
      assert(g.notice&&g.rows[0].top<g.editor.y,'verify the original upward/rename-bar geometry');
      assert.deepEqual(g.rows[0].hit,before?[false,true]:[true,true]);
    }
    if(s.scroll)assert(g.scrollY>0,'scroll-to-caret position preserved');
    if(!before)for(const r of g.rows)assert.deepEqual(r.hit,[true,true],JSON.stringify(r));
    await page.screenshot({path:path.join(artifacts,s.screenshot+'.png'),animations:'disabled'});
    if(before)continue;
    if(s.mobile){
      await page.keyboard.press('Escape');
      await list.waitFor({state:'hidden'});
    }else{
      if(await rows.count()>1){
        await page.keyboard.press('ArrowDown');
        assert(!await rows.first().evaluate(el=>el.classList.contains('focused')));
        await page.keyboard.press('ArrowUp');
        assert(await rows.first().evaluate(el=>el.classList.contains('focused')));
      }
      await page.keyboard.press(s.accept);
      await list.waitFor({state:'hidden'});
      await hasEditorText(editor,s.mobile,v.first);
      await page.keyboard.press('Control+z');
      await goToEntry(page,input,s.tail);
      await page.keyboard.press('Control+Space');
      await list.waitFor({state:'visible'});
      await page.keyboard.press('Escape');
      await list.waitFor({state:'hidden'});
    }
    if(!s.tail)await navigation(page,input,editor,s.mobile,v);
    assert.deepEqual(errors,[]);
   }finally{await page.close();}
  }
  if(!before){
   const code='interface Renderer { int width(); }\nclass Page implements Renderer {\n  static final int DEFAULT_WIDTH = 80;\n  private int column;\n  public int width() { return column + DEFAULT_WIDTH; }\n}\nrecord Layout(int size) {}\n';
   for(const width of [1440,390]){
    const mobile=width<768,page=await browser.newPage({viewport:{width,height:900},colorScheme:'light',hasTouch:mobile,isMobile:mobile});
    try{
     const {editor,input,errors}=await actualAttempt(page,base,{...variants.java,file:'Layout.java',entry:'Page'},code,'light',0,mobile);
     const palette=editor.locator('xpath=ancestor-or-self::*[@data-code-scheme]').first();
     await palette.waitFor();
     const colors=await palette.evaluate(el=>{
      const css=getComputedStyle(el),pick=k=>css.getPropertyValue('--sc-'+k).trim();
      return Object.fromEntries(['bg','line','class','interface','primitive','method','static-method','function',
       'variable','constant','field','property','overloaded-operator'].map(k=>[k,pick(k)]));
     });
     const linear=c=>c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4;
     const luminance=hex=>hex.slice(1).match(/../g).map(c=>linear(parseInt(c,16)/255))
      .reduce((total,value,i)=>total+value*[0.2126,0.7152,0.0722][i],0);
     assert.equal(new Set(Object.values(colors)).size,Object.keys(colors).length,'each sampled symbol role uses a distinct light-mode color');
     for(const [role,hex] of Object.entries(colors)){
      if(role==='bg'||role==='line')continue;
      for(const bg of ['bg','line'])assert((luminance(colors[bg])+0.05)/(luminance(hex)+0.05)>=4.5,role+' must be readable on '+bg);
     }
     await page.screenshot({path:path.join(artifacts,`light-symbol-roles-${width}.png`),animations:'disabled'});
     await input.focus();
     await page.keyboard.press('Control+End');
     await page.keyboard.type('// typing check');
     await hasEditorText(editor,mobile,'typing check');
     await page.screenshot({path:path.join(artifacts,`light-symbol-roles-typing-${width}.png`),animations:'disabled'});
     assert.deepEqual(errors,[]);
    }finally{await page.close();}
   }
  }
  console.log((before?'REPRODUCED clipping at baseline':'PASS real browser popup and navigation checks')+'; artifacts: '+artifacts);
 }finally{if(browser)await browser.close();await vite.close();}
}
module.exports={variants,tailCode,fixturePlugin,actualAttempt,goToEntry,popup,geometry,hasEditorText};
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1});
