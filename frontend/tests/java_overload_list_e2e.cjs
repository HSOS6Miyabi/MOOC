// Real Attempt + browser editors + localhost gateway + Java 21 worker.
// Authorization and attempt metadata are synthetic; no production requests.
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {randomUUID}=require('node:crypto');
const {spawn}=require('node:child_process');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {fixturePlugin}=require('./code_editor_viewport_e2e.cjs');
const root=path.resolve(__dirname,'..');
const output=process.env.SC_OVERLOAD_OUTPUT||fs.mkdtempSync(path.join(os.tmpdir(),'sc-real-overloads-'));
fs.mkdirSync(output,{recursive:true});
const baseline=process.env.SC_OVERLOAD_BASELINE==='1';
const widths=baseline?[1440,390]:[1440,390,320];
const code='class Solution {\n    int find() {\n        return ;\n    }\n}\n';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const normalize=s=>s.replace(/\s+/g,' ').trim();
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
async function run(browser,base,width){
 const small=width<768,mode=small?'cm':'monaco';
 const ctx=await browser.newContext({viewport:{width,height:small?800:900},isMobile:small,hasTouch:small});
 await ctx.addCookies([{name:'smartcourse_session',value:'synthetic-editor',url:base,httpOnly:true}]);
 const page=await ctx.newPage(),id=randomUUID(), requests=new Map(),packets=[],errors=[];
 let writer=false;
 page.on('pageerror',e=>errors.push(e.message));
 page.on('websocket',ws=>{
  if(!ws.url().includes('/editor-ws/'))return;
  ws.on('framesent',m=>{const f=JSON.parse(m.payload);if(f.op&&f.id!=null)requests.set(f.id,f.op);});
  ws.on('framereceived',m=>{const f=JSON.parse(m.payload);if(f.role==='writer')writer=true;
   if(f.id!=null&&f.type==='result')packets.push({op:requests.get(f.id),data:f.data});});
 });
 await page.route('**/api/v1/**',r=>r.fulfill({json:r.request().method()==='GET'?{
  id,title:'Java 重载补全回归',mode:'exam',status:'working',can_manage:false,
  deadline:new Date(Date.now()+3600000).toISOString(),editor_gateway_enabled:true,
  config:{single_session:false,require_fullscreen:false,restrict_browser:false,disable_copy_paste:false},
  questions:[{id:'java',type:'java',language:'java',points:10,prompt:'填入 Arrays 方法',entrypoint:'Solution.java',starter_files:[{name:'Solution.java',content:code}]}],answers:{}
 }:{} }));
 const input=page.locator(small?'.cm-content':'textarea.inputarea');
 const popup=page.locator(small?'.cm-tooltip-autocomplete':'.suggest-widget.visible');
 const candidate=popup.locator(small?'li[role=option]':'.monaco-list-row');
 const rowSelector=small?'li[role=option][aria-selected=true]':'.monaco-list-row.focused';
 const detail=page.locator(small?'.cm-completionInfo':'.suggest-details');
 async function selected(){return await popup.locator(rowSelector).evaluateAll(els=>els.map(el=>el.innerText).join(' ')).then(normalize);}
 async function allRows(){return await candidate.evaluateAll(nodes=>nodes.map(e=>({text:e.innerText,signature:e.querySelector('.signature-label')?.innerText||'',detail:e.querySelector('.cm-completionDetail,.details-label')?.innerText||''})));}
 const probe={width,engine:mode,baseline};
 try{
  await page.goto(base+'/tests/code_editor_mock.html?attempt=1&realId='+id);
  await input.waitFor({state:'attached'});
  await expectEventually(()=>writer,'did not establish the real Java writer WS');
  await input.focus();
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('java.util.Arrays.binaryS',{delay:65});
  await candidate.filter({hasText:'binarySearch'}).first().waitFor({timeout:27000});
  const data=await expectEventually(()=>packets.filter(p=>p.op==='completion'&&p.data?.filter?.(x=>x.label==='binarySearch').length>=3).at(-1)?.data,
    'no real Java completion packet with distinct Arrays.binarySearch overloads');
  probe.wire=data.filter(x=>x.label==='binarySearch').map(x=>({label:x.label,detail:x.detail,insertText:x.insertText}));
  assert(probe.wire.some(x=>/int\[\]/.test(x.detail))&&probe.wire.some(x=>/long\[\]/.test(x.detail))&&
   probe.wire.some(x=>/int\[\]\s*(?:\w+)?\s*,\s*int\s*(?:\w+)?\s*,\s*int\s*(?:\w+)?\s*,\s*int\s*(?:\w+)?\s*\)/.test(x.detail)),JSON.stringify(probe.wire));
  probe.rows=await allRows();
  probe.rect=await popup.first().evaluate(el=>{const q=el.getBoundingClientRect();return{
   left:q.left,right:q.right,top:q.top,bottom:q.bottom,viewport:innerWidth,viewportHeight:innerHeight,documentWidth:document.documentElement.scrollWidth
  };});
  await page.screenshot({path:path.join(output,'java-'+mode+'-'+width+'-list.png'),animations:'disabled'});
  if(baseline&&!small){
   assert(probe.rows.filter(x=>x.text.trim()==='binarySearch'&&!x.signature).length>=3,JSON.stringify(probe.rows));
  }
  if(!baseline){
   assert(probe.rect.left>=-1&&probe.rect.right<=width+1&&probe.rect.top>=-1&&probe.rect.bottom<=probe.rect.viewportHeight+1&&probe.rect.documentWidth<=width+1,JSON.stringify(probe.rect));
   const cases=[
    {name:'int-array',match:/int\[\]\s*(?:\w+)?\s*,\s*int\s*(?:\w+)?\s*\)/,doc:/searches the specified array of ints/i},
    {name:'long-array',match:/long\[\]\s*(?:\w+)?\s*,\s*long\s*(?:\w+)?\s*\)/,doc:/searches the specified array of longs/i},
    {name:'int-range',match:/int\[\]\s*(?:\w+)?\s*,\s*int\s*(?:\w+)?\s*,\s*int\s*(?:\w+)?\s*,\s*int\s*(?:\w+)?\s*\)/,doc:/searches a range of the specified array of ints/i},
   ];
   probe.selected={};
   for(let n=0;n<35&&Object.keys(probe.selected).length<cases.length;n++){
    const focused=await selected();
    const item=cases.find(which=>which.match.test(focused)&&!probe.selected[which.name]);
    if(item){
     assert(/\bint\s+binarySearch\b|\)\s*(?:(?:→|->|:)\s*)?int\b/.test(focused),focused);
     const current=await expectEventually(async()=>{
      const shown=(await detail.evaluateAll(nodes=>nodes.filter(e=>e.getBoundingClientRect().height>0).map(e=>e.innerText).join(' '))).trim();
      if(!shown||!item.doc.test(shown))return false;
      return normalize(shown);
     },'automatically selected overload did not show matching docs: '+item.name);
     assert(packets.some(p=>p.op==='resolve'&&item.doc.test(p.data?.documentation||'')),'visible docs do not match a real resolve packet');
     const legible=await popup.locator(rowSelector).first().evaluate((row,cls)=>{
      const span=row.querySelector(cls);
      if(!span||!span.firstChild)return false;
      const range=document.createRange();range.selectNodeContents(span);
      const view=row.closest('ul,.monaco-scrollable-element,.suggest-widget');
      if(!view)return false;
      const sr=view.getBoundingClientRect();
      return [...range.getClientRects()].every(r=>r.left>=sr.left-1&&r.right<=sr.right+1);
     },small?'.cm-completionDetail':'.signature-label');
     assert(legible,'signature glyphs clipped in '+item.name+' at '+width);
     probe.selected[item.name]={focused,doc:current};
     await page.screenshot({path:path.join(output,'java-'+mode+'-'+width+'-'+item.name+'.png'),animations:'disabled'});
    }
    if(Object.keys(probe.selected).length<cases.length)await page.keyboard.press('ArrowDown');
   }
   assert.equal(Object.keys(probe.selected).length,3,JSON.stringify(probe.selected));
   assert(new Set(Object.values(probe.selected).map(x=>x.doc)).size===3,'automatic docs are not distinct');
   await page.keyboard.press('Enter');
   await popup.waitFor({state:'hidden'});
   const body=await page.locator(small?'.cm-content':'.view-lines').innerText();
   assert.match(body,/return\s+java\.util\.Arrays\.binarySearch(?:\(\))?;/);
   assert.doesNotMatch(body,/fromIndex|toIndex|\[\]/,'displayed signature must not be inserted');
   assert(packets.some(x=>x.op==='resolve'&&x.data?.documentation),'no actual documentation resolution');
  }
  assert.deepEqual(errors,[]);
  console.log((baseline?'REPRO':'PASS')+' '+JSON.stringify(probe));
 }catch(e){
  await page.screenshot({path:path.join(output,'failure-'+mode+'-'+width+'.png')}).catch(()=>{});
  console.log('LAST '+JSON.stringify({...probe,errors, tail:packets.slice(-3).map(x=>({op:x.op,count:x.data?.length,text:typeof x.data?.documentation==='string'?x.data.documentation.slice(0,160):null}))}));
  throw e;
 }finally{await ctx.close();}
}
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const port=await loopbackPort();
 const dependencies=fs.realpathSync(path.join(root,'node_modules'));
 const vite=await createServer({configFile:false,root,cacheDir:path.join(output,'vite-cache'),plugins:[fixturePlugin,react()],
  optimizeDeps:{entries:['tests/code_editor_mock.html']},server:{host:'127.0.0.1',port:0,hmr:false,
   fs:{allow:[root,dependencies]},proxy:{'/editor-ws':{target:'http://127.0.0.1:'+port,ws:true}}}});
 let browser,server;
 try{
  await vite.listen();
  const base='http://127.0.0.1:'+vite.httpServer.address().port;
  server=spawn(process.env.PYTHON_PATH||'python',['-B',path.join(root,'..','deploy','editor-analysis','run_rich_browser_fixture.py')],{
   env:{...process.env,RICH_BROWSER_BASE:base,RICH_GATEWAY_PORT:String(port)},windowsHide:true,stdio:['ignore','pipe','pipe']});
  let ready=false,logs='';
  server.stdout.on('data',b=>{logs+=b.toString();ready||=logs.includes('Local editor gateway ready: '+port);});
  server.stderr.on('data',b=>{logs+=b.toString();});
  await expectEventually(()=>ready,'worker and gateway did not start',12000).catch(e=>{throw new Error(e.message+'\n'+logs);});
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
  for(const width of widths){await run(browser,base,width);await sleep(900);}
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
