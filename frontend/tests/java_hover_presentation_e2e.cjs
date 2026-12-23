// Real Attempt + browser editors. Local full mode uses the real loopback editor
// gateway/worker; CI wire mode uses the same real Java analyzer under a synthetic
// websocket. Both use only fixed synthetic attempt data, never production.
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {randomUUID}=require('node:crypto');
const {spawn}=require('node:child_process');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {fixturePlugin}=require('./code_editor_viewport_e2e.cjs');
const {buildJdk21WireFixture,bindWireFixture}=require('./java_hover_ci_fixture.cjs');
const root=path.resolve(__dirname,'..');
const output=process.env.SC_JAVA_HOVER_OUTPUT||fs.mkdtempSync(path.join(os.tmpdir(),'sc-java-hover-'));
fs.mkdirSync(output,{recursive:true});
const baseline=process.env.SC_JAVA_HOVER_BASELINE==='1';
const ciWire=process.env.SC_JAVA_HOVER_CI_WIRE==='1';
assert(!(baseline&&ciWire),'The required CI regression cannot run in baseline-only mode');
const widths=baseline?[1440]:[1440,390,320];
const code='import java.util.Arrays;\nimport java.util.Objects;\nclass Solution {\n    void f() {\n        Arrays.binarySearch();\n    }\n    void g() {\n        \n    }\n}\n';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function expectEventually(check,message,timeout=14000){
 const stop=Date.now()+timeout;
 let value;
 while(Date.now()<stop){value=await check();if(value)return value;await sleep(80);}
 throw new Error(message);
}
async function loopbackPort(){
 const s=net.createServer();await new Promise(ok=>s.listen(0,'127.0.0.1',ok));
 const p=s.address().port;await new Promise(ok=>s.close(ok));return p;
}
async function run(browser,base,width,theme,restricted=false,wire){
 const small=width<768;
 const ctx=await browser.newContext({viewport:{width,height:small?800:900},isMobile:small,hasTouch:small,colorScheme:theme,permissions:['clipboard-read','clipboard-write']});
 await ctx.addCookies([{name:'smartcourse_session',value:'synthetic-editor',url:base,httpOnly:true}]);
 const page=await ctx.newPage(),id=randomUUID(), requests=new Map(),packets=[],errors=[],foreign=[];
 let writer=false;
 page.on('pageerror',e=>errors.push(e.message));
 if(wire){
  const origin=new URL(base).origin;
  await page.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin===origin||url.protocol==='data:'||url.protocol==='blob:')return route.continue();
   foreign.push(url.origin);return route.abort();
  });
  await page.routeWebSocket(url=>url.host===new URL(base).host&&url.pathname.startsWith('/editor-ws/'),socket=>
   bindWireFixture(socket,wire,{ready:()=>{writer=true;},sent:(op,data)=>packets.push({op,data})}));
 }else page.on('websocket',ws=>{
  if(!ws.url().includes('/editor-ws/'))return;
  ws.on('framesent',m=>{const f=JSON.parse(m.payload);if(f.op&&f.id!=null)requests.set(f.id,f.op);});
  ws.on('framereceived',m=>{const f=JSON.parse(m.payload);if(f.role==='writer')writer=true;
   if(f.id!=null&&f.type==='result')packets.push({op:requests.get(f.id),data:f.data});});
 });
 await page.route('**/api/v1/**',r=>r.fulfill({json:r.request().method()==='GET'?{
  id,title:'Java 悬浮与参数文档回归',mode:'exam',status:'working',can_manage:false,
  deadline:new Date(Date.now()+3600000).toISOString(),editor_gateway_enabled:true,
  config:{single_session:false,require_fullscreen:false,restrict_browser:false,disable_copy_paste:restricted},
  questions:[{id:'java',type:'java',language:'java',points:10,prompt:'填入 Arrays 方法',entrypoint:'Solution.java',starter_files:[{name:'Solution.java',content:code}]}],answers:{}
 }:{} }));
 const line=page.locator(small?'.cm-line':'.view-line').filter({hasText:'Arrays.binarySearch'}).first();
 const input=page.locator(small?'.cm-content':'textarea.inputarea');
 try{
  await page.goto(base+'/tests/code_editor_mock.html?attempt=1&realId='+id);
  await input.waitFor({state:'attached'});
  // Assert the actual Java editor palette, not merely the browser preference.
  const palette=page.locator(small?'.mobile-code-editor-frame':'.desktop-code-editor').filter({has:line});
  await expectEventually(async()=>await palette.count()===1&&await palette.getAttribute('data-code-scheme')===theme&&await palette.getAttribute('data-code-language')==='java','Java editor did not use the requested palette: '+theme);
  await expectEventually(()=>writer,'did not establish the Java fixture writer WS');
  const diagnosed=await expectEventually(()=>packets.filter(p=>p.op==='diagnostics').flatMap(p=>p.data||[]).find(m=>m.source==='javac'&&m.message?.includes('no suitable method')),'no real javac diagnostic');
  // Native range from DOM text; markers split the actual Java token into syntax/underline spans.
  const point=await line.evaluate(el=>{
   el.scrollIntoView({block:'nearest'});
   const tw=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
   while(tw.nextNode()){
    const t=tw.currentNode,k=t.textContent.indexOf('binarySearch');if(k<0)continue;
    const range=document.createRange();range.setStart(t,k+3);range.setEnd(t,k+4);
    const r=range.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};
   }
   throw Error('no real token');
  });
  await page.mouse.move(point.x,point.y);
  const docs=await expectEventually(()=>packets.filter(x=>x.op==='hover').at(-1)?.data,'no real JDK hover payload');
  assert.match(docs,/\{@link #sort\(byte\[\]\)\}/,'expected real raw Java Javadoc');
  const card=page.locator(small?'.cm-tooltip-hover':'.monaco-hover-content').last();
  await card.getByText(/Searches the specified array/).first().waitFor({timeout:15000});
  const prefix=path.join(output,'java-hover-'+width+'-'+theme+(restricted?'-restricted':''));
  await page.screenshot({path:prefix+'-collapsed.png',animations:'disabled'});
  if(baseline){
   assert.match(await card.innerText(),/\{@link #sort/);
   assert.match(await card.innerText(),/is not applicable/);
   console.log('REPRO',width,theme,await card.boundingBox());
   return;
  }
  const content=await card.innerText();
  assert.match(content,/编译诊断/);assert.match(content,/方法文档/);
  assert.match(content,/no suitable method found for binarySearch\(no arguments\)/);
  assert.doesNotMatch(content,/is not applicable|\{@link/);
  assert.equal(await card.locator('.sc-java-hover-signature:visible').count(),1);
  assert.equal(await card.locator('.sc-java-hover code', {hasText:'#sort(byte[])'}).count(),1);
  assert.equal(await card.locator('.sc-java-hover a').count(),0);
  const box=await card.boundingBox();
  assert(box&&box.x>=-1&&box.x+box.width<=width+1&&box.y>=-1&&box.y+box.height<= (small?800:900)+1,JSON.stringify(box));
  assert(box.width<=(small?width:544)&&box.height<=(small?357:275),JSON.stringify(box));
  assert(point.y<=box.y||point.y>=box.y+box.height,'popup covers the hovered source token');
  const actualMarker=small?line.locator('.sc-static-diagnostic'):page.locator('.squiggly-error');
  assert(await actualMarker.count(),'lost original inline diagnostic underline');
  const more=card.getByText('其他重载（3 条）',{exact:true});
  const controlPos=await more.boundingBox();
  assert(controlPos&&controlPos.y>=box.y-1&&controlPos.y+controlPos.height<=box.y+box.height+1,'overload control should be visible before scrolling');
  await more.click();
  await card.getByText(/Searches the specified array of chars/).waitFor({state:'visible'});
  assert.equal(await card.locator('.sc-java-hover-signature:visible').count(),4);
  const expand=card.getByText('展开完整诊断',{exact:true});
  await expand.click();
  const pre=card.locator('.sc-java-hover-diagnostic pre');
  await pre.waitFor();
  assert.equal(await pre.textContent(),diagnosed.message);
  const copy=card.getByRole('button',{name:'复制完整诊断'});
  if(restricted){assert.equal(await copy.count(),0);assert.deepEqual(errors,[]);assert.deepEqual(foreign,[]);console.log('PASS restricted clipboard',width,theme);return;}
  await copy.click();
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),diagnosed.message);
  await page.screenshot({path:prefix+'-expanded.png',animations:'disabled'});
  await page.mouse.move(3,3);
  await page.keyboard.press('Escape');
  await input.focus();await page.keyboard.press('Control+Home');
  for(let n=0;n<7;n++)await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  await page.keyboard.insertText('Objects.requireNonNullEls');
  await page.keyboard.press('Control+Space');
  const choices=page.locator(small?'.cm-tooltip-autocomplete':'.suggest-widget.visible');
  const chosen=choices.getByText('requireNonNullElse',{exact:true}).first();
  await chosen.waitFor({timeout:20000});
  const documentation=page.locator(small?'.cm-completionInfo':'.suggest-details').first();
  await documentation.getByText(/non-null/).first().waitFor({timeout:20000});
  assert.doesNotMatch(await documentation.innerText(),/\{@code/);
  assert(packets.filter(p=>p.op==='resolve').some(p=>p.data?.documentation?.includes('non-{@code null}')),'completion did not resolve actual raw Javadoc');
  await page.screenshot({path:prefix+'-completion.png',animations:'disabled'});
  if(small)await chosen.tap();else await page.keyboard.press('Enter');
  await page.keyboard.type('(');
  const signature=page.locator(small?'.editor-signature-help':'.parameter-hints-widget.visible');
  await signature.getByText(/requireNonNullElse/).first().waitFor({timeout:20000});
  const raw=await expectEventually(()=>packets.filter(p=>p.op==='signature').map(p=>p.data).find(d=>d?.signatures?.some(x=>x.label.includes('requireNonNullElse'))),'no real Java Objects signature response');
  assert.match(raw.signatures[raw.activeSignature].documentation,/non-\{@code null\}/);
  assert.equal(raw.activeParameter,0);
  const active=signature.locator(small?'code strong':'.parameter.active');
  assert.equal((await active.first().textContent()).trim(),'T obj');
  assert.doesNotMatch(await signature.innerText(),/\{@code/);
  assert.match(await signature.innerText(),/non-null/);
  assert((await signature.getByText('null',{exact:true}).count())>=2,'real null mentions are not inline code');
  await page.screenshot({path:prefix+'-signature.png',animations:'disabled'});
  console.log('PASS',JSON.stringify({width,theme,box,visibleOverloads:4,source:diagnosed.source,diagnosticBytes:Buffer.byteLength(diagnosed.message),active:'T obj'}));
  assert.deepEqual(errors,[]);assert.deepEqual(foreign,[]);
 }finally{await ctx.close();}
}
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const wire=ciWire?buildJdk21WireFixture({root,output,code}):undefined;
 if(wire)console.log('CI: real JDK 21 javac/Javadoc, synthetic loopback websocket and authorization');
 const port=wire?null:await loopbackPort();
 const dependencies=fs.realpathSync(path.join(root,'node_modules'));
 const vite=await createServer({configFile:false,root,cacheDir:path.join(output,'vite-cache'),plugins:[fixturePlugin,react()],
  optimizeDeps:{entries:['tests/code_editor_mock.html']},server:{host:'127.0.0.1',port:0,hmr:false,
   fs:{allow:[root,dependencies]},...(port?{proxy:{'/editor-ws':{target:'http://127.0.0.1:'+port,ws:true}}}:{})}});
 let browser,server;
 try{
  await vite.listen();
  const base='http://127.0.0.1:'+vite.httpServer.address().port;
  if(!wire){
   server=spawn(process.env.PYTHON_PATH||'python',['-B',path.join(root,'..','deploy','editor-analysis','run_rich_browser_fixture.py')],{
   env:{...process.env,RICH_BROWSER_BASE:base,RICH_GATEWAY_PORT:String(port)},windowsHide:true,stdio:['ignore','pipe','pipe']});
  let ready=false,logs='';
  server.stdout.on('data',b=>{logs+=b.toString();ready||=logs.includes('Local editor gateway ready: '+port);});
  server.stderr.on('data',b=>{logs+=b.toString();});
   await expectEventually(()=>ready,'worker and gateway did not start',12000).catch(e=>{throw new Error(e.message+'\n'+logs);});
  }
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
  for(const width of widths)for(const theme of (baseline?['light']:['light','dark'])){await run(browser,base,width,theme,false,wire);await sleep(900);}
  if(!baseline){await run(browser,base,390,'light',true,wire);await sleep(900);await run(browser,base,1440,'dark',true,wire);}
 }finally{
  await browser?.close();
  if(server){
   if(server.exitCode===null){
    const exited=new Promise(resolve=>server.once('exit',resolve));
    server.kill();
    await Promise.race([exited,sleep(1800)]);
   }
   server.stdout.destroy();
   server.stderr.destroy();
  }
  await Promise.race([vite.close(),sleep(2500)]);
 }
})().then(()=>process.exit(0),e=>{console.error(e);process.exit(1);});
