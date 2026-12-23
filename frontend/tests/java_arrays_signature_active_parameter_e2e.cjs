'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE);
const {variants,actualAttempt,goToEntry,fixturePlugin,hasEditorText}=require('./code_editor_viewport_e2e.cjs');
// Signatures and short parameter descriptions from Java SE 21 Arrays.binarySearch.
// https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/Arrays.html
// These serialized DTOs are synthetic test responses, not a live analyzer or executable program.
const comparator='java.util.Comparator<? super T> c';
const keyDoc='the value to be searched for';
const compareDoc='the comparator by which the array is ordered';
function documented(params,activeParameter,ranges){
 const label='static <T> int java.util.Arrays.binarySearch('+params.join(', ')+')';
 return {label,activeParameter,parameters:params.map(s=>{
  const i=label.indexOf(s);
  return {label:ranges?[i,i+s.length]:s,...(s===comparator?{documentation:compareDoc}:s==='T key'?{documentation:keyDoc}:{})};
 })};
}
const short=documented(['T[] a','T key',comparator],2,false);
const range=documented(['T[] a','int fromIndex','int toIndex','T key',comparator],3,true);
const variant=variants.java;
const source=variant.source.replace('int n = nums.length;','Arrays.binarySearch();').replace('return n;','return 0;');
async function exercise(browser,base,width){
 const mobile=width<760, context=await browser.newContext({viewport:{width,height:880},isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
 const page=await context.newPage(),outside=[],seen=[];
 // Isolate signature help: an unrelated completion tooltip may own the first Escape.
 await page.addInitScript(()=>localStorage.setItem('smartcourse.editor.display.v1',JSON.stringify({autoCompletion:false})));
 let text=source,rev=0;
 try{
  await context.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin!==base&&!['data:','blob:'].includes(u.protocol)){outside.push(u.href);return r.abort();}return r.continue();});
  await page.routeWebSocket(url=>url.origin===base.replace('http:','ws:')&&url.pathname.startsWith('/editor-ws/'),route=>route.onMessage(payload=>{
   const m=JSON.parse(payload.toString()),send=x=>route.send(JSON.stringify(x));
   if(!m.op)send({type:'ready',role:'writer'});
   else if(m.op==='read')send({type:'state',name:m.name,rev,text});
   else if(m.op==='update'){text=m.text;send({type:'ack',name:m.name,rev:++rev});}
   else if(m.op==='signature'&&m.id){
    const prefix=text.slice(0,m.offset),fallback=prefix.endsWith('Arrays.binarySearch(a,b,'),activeSignature=fallback||prefix.endsWith('Arrays.binarySearch(a,')?1:0;
    seen.push(fallback?'fallback':activeSignature);
    send({type:'result',id:m.id,rev,data:{activeSignature,activeParameter:fallback?2:0,signatures:[short,fallback?{...range,activeParameter:99}:range]}});
   }else if(m.id)send({type:'result',id:m.id,rev,data:null});
  }));
  const {input,editor,errors}=await actualAttempt(page,base,variant,source,'light',0,mobile,true);
  await hasEditorText(editor,mobile,'Arrays.binarySearch();');
  await goToEntry(page,input);await page.keyboard.type('Arrays.binarySearch(');
  const widget=page.locator(mobile?'.editor-signature-help':'.parameter-hints-widget.visible').first();
  const code=widget.locator(mobile?'code':'.signature .code').first();
  const highlight=code.locator(mobile?'strong':'.parameter.active').first();
  const snapshot=async(s,shouldBe,docs)=>{
   await highlight.waitFor();
   assert.equal(await code.textContent(),s.label,'qualified name, generic wildcard and signature original must match provider');
   const observed=await highlight.textContent();
   const b=await widget.boundingBox();
   assert(b&&b.x>=0&&b.x+b.width<=width+1,'signature widget must remain inside viewport');
   const wraps=await code.evaluate(e=>{const r=document.createRange();r.selectNodeContents(e);return new Set([...r.getClientRects()].filter(x=>x.width>0).map(x=>Math.round(x.top))).size;});
   if(mobile)assert(wraps>1,'long qualified signature wraps rather than clipping');
   assert(await input.evaluate(e=>e===document.activeElement),'signature help must keep focus on the editor');
   const present=(await widget.innerText()).includes(docs);
   return {observed,expected:shouldBe,docs:present,wraps};
  };
  await widget.waitFor();
  if(!mobile)assert((await widget.innerText()).includes('1/2'),'native Monaco announces first of two overloads');
  const a=await snapshot(short,comparator,compareDoc);
  const screenshots=process.env.SC_OVERLOAD_SCREENSHOTS;
  if(screenshots&&!mobile)await widget.screenshot({path:path.join(screenshots,'signature-java-1440.png')});
  if(mobile){
   const previous=widget.getByRole('button',{name:'上一个重载',exact:true});
   const next=widget.getByRole('button',{name:'下一个重载',exact:true});
   assert.equal(await next.count(),1,'a mobile signature with multiple provider overloads must expose navigation');
   assert((await widget.innerText()).includes('重载 1 / 2'));
   for(const button of [previous,next]){
    const bounds=await button.boundingBox();
    assert(bounds&&bounds.width>=44&&bounds.height>=44,'minimum touch target 44×44');
   }
   const beforeText=text,beforeRequests=seen.length;
   await next.tap();
   const manuallySelected=await snapshot(range,'T key',keyDoc);
   assert.equal(manuallySelected.observed,'T key');
   assert(manuallySelected.docs);
   assert((await widget.innerText()).includes('重载 2 / 2'));
   assert(!(await widget.innerText()).includes(compareDoc),'do not keep the previous overload parameter documentation');
   if(screenshots)await widget.screenshot({path:path.join(screenshots,'signature-java-'+width+'.png')});
   await previous.tap();
   assert.equal((await snapshot(short,comparator,compareDoc)).observed,comparator);
   assert.equal(text,beforeText);
   assert.equal(seen.length,beforeRequests,'manual selection reuses the provider result without new requests');
   await next.focus();await next.press('Enter');
   assert((await widget.innerText()).includes('重载 2 / 2'));
   assert(await next.evaluate(el=>el===document.activeElement),'keyboard activation keeps its action focused');
   await next.press('Escape');await widget.waitFor({state:'hidden'});
   assert(await input.evaluate(el=>el===document.activeElement),'Escape in navigation restores editor focus');
   await input.press('Control+Shift+Space');
   await widget.waitFor();await snapshot(short,comparator,compareDoc);
  }
  await page.keyboard.type('a,');
  await widget.getByText('int fromIndex',{exact:false}).first().waitFor();
  if(!mobile)assert((await widget.innerText()).includes('2/2'),'native Monaco switches to second of two overloads');
  const b=await snapshot(range,'T key',keyDoc);
  await page.keyboard.type('b,');
  await highlight.filter({hasText:'int toIndex'}).waitFor({timeout:5000});
  const c=await snapshot(range,'int toIndex',keyDoc);
  assert(!c.docs,'invalid overload index uses global fallback, not previously highlighted parameter documentation');
  await page.keyboard.press('Escape');await widget.waitFor({state:'hidden'});
  assert(await input.evaluate(e=>e===document.activeElement));assert(seen.includes(0)&&seen.includes(1)&&seen.includes('fallback'));
  assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);
  console.log('SIGNATURE',width,JSON.stringify({first:a,second:b,fallback:c}));
  return a.observed===a.expected&&b.observed===b.expected&&a.docs&&b.docs&&c.observed===c.expected;
 }finally{await context.close();}
}
// Kotlin uses explicitly synthetic local declarations and docs, not stdlib/remote compiler claims.
async function exerciseKotlin(browser,base,width){
 const context=await browser.newContext({viewport:{width,height:850},isMobile:true,hasTouch:true,serviceWorkers:'block'});
 const page=await context.newPage(),outside=[],calls=[];
 const one={label:'describe(value: Int): String',activeParameter:0,parameters:[{label:'value: Int',documentation:'合成样例：输入整数'}]};
 const two={label:'describe(value: String, suffix: String): String',activeParameter:1,parameters:[{label:'value: String'},{label:'suffix: String',documentation:'合成样例：拼接后缀'}]};
 let text=variants.kotlin.source,rev=0;
 try{
  await page.addInitScript(dark=>localStorage.setItem('smartcourse.editor.display.v1',JSON.stringify({autoCompletion:false,theme:dark?'kenvix-dark':'light'})),width===320);
  await context.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin!==base&&!['data:','blob:'].includes(u.protocol)){outside.push(u.href);return r.abort();}return r.continue();});
  await page.routeWebSocket(url=>url.origin===base.replace('http:','ws:')&&url.pathname.startsWith('/editor-ws/'),route=>route.onMessage(payload=>{
   const m=JSON.parse(payload.toString()),send=x=>route.send(JSON.stringify(x));
   if(!m.op)send({type:'ready',role:'writer'});
   else if(m.op==='read')send({type:'state',name:m.name,rev,text});
   else if(m.op==='update'){text=m.text;send({type:'ack',name:m.name,rev:++rev});}
   else if(m.op==='signature'&&m.id){
    calls.push(m.name);
    const data={activeSignature:0,activeParameter:0,signatures:text.slice(0,m.offset).endsWith('describe(a,')?[two]:[one,two]};
    send({type:'result',id:m.id,rev,data});
   }else if(m.id)send({type:'result',id:m.id,rev,data:null});
  }));
  const {input,errors}=await actualAttempt(page,base,variants.kotlin,text,'light',0,true,true);
  await goToEntry(page,input);await page.keyboard.type('describe(');
  const widget=page.locator('.editor-signature-help'),highlight=widget.locator('code strong');
  await widget.getByText('合成样例：输入整数',{exact:true}).waitFor();
  assert.equal(await highlight.textContent(),'value: Int');
  await widget.getByRole('button',{name:'下一个重载',exact:true}).tap();
  await widget.getByText('合成样例：拼接后缀',{exact:true}).waitFor();
  assert.equal(await highlight.textContent(),'suffix: String');
  assert(await input.evaluate(el=>el===document.activeElement));
  assert(calls.every(name=>name==='Main.kt'));
  assert.equal(await widget.getByText('合成样例：输入整数',{exact:true}).count(),0);
  const screenshots=process.env.SC_OVERLOAD_SCREENSHOTS;
  if(screenshots)await widget.screenshot({path:path.join(screenshots,'signature-kotlin-'+width+'.png')});
  await page.keyboard.type('a,');
  await widget.getByText('合成样例：拼接后缀',{exact:true}).waitFor();
  assert.equal(await widget.getByRole('group',{name:'切换重载'}).count(),0,'a single provider signature has no navigation');
  assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);
  console.log('KOTLIN SIGNATURE',width,'provider entries, active parameter, single overload, no dropped editor focus');
 }finally{await context.close();}
}
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const root=path.resolve(__dirname,'..'),dep=fs.realpathSync(path.join(root,'node_modules')),cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-arrays-signature-'));
 const port=await new Promise((resolve,reject)=>{const p=require('node:net').createServer();p.on('error',reject);p.listen(0,'127.0.0.1',()=>{const port=p.address().port;p.close(()=>resolve(port));});});
 const vite=await createServer({configFile:false,root,cacheDir,plugins:[fixturePlugin,react()],optimizeDeps:{entries:['tests/code_editor_mock.html']},server:{host:'127.0.0.1',port,strictPort:true,hmr:false,fs:{allow:[root,dep]}}});
 let b;try{await vite.listen();b=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server']});
 const results=[]; for(const width of [1440,390,320])results.push(await exercise(b,'http://127.0.0.1:'+vite.httpServer.address().port,width));
 assert.deepEqual(results,[true,true,true],'provider per-signature active parameter must override the help-level fallback');
 for(const width of [320,390])await exerciseKotlin(b,'http://127.0.0.1:'+vite.httpServer.address().port,width);
 }finally{await b?.close();await vite.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
