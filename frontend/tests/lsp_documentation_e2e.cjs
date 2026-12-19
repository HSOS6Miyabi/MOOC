// The rendered Attempt, editors, WS gateway and analyzers are real. Attempt metadata and
// authorization are synthetic. Smoke testing a production session is a separate check.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const base=process.env.RICH_BROWSER_BASE||'http://127.0.0.1:5265';
const output=process.env.RICH_BROWSER_OUTPUT||fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-rich-'));
const specs=[
 {lang:'java',name:'Solution.java',code:'class Solution {\n    long twoSum() {\n        return ;\n    }\n}\n',line:3,
  typed:'System.na',match:'nanoTime',doc:/running Java Virtual Machine|high-resolution time source|nanoseconds/i,signature:/long nanoTime\(\)/,
  overload:'import java.util.Arrays;\nclass Solution {\n    int f(int[] numbers) {\n        return ;\n    }\n}\n',overloadLine:4,overloadExpr:'Arrays.binarySearch(',argument:'numbers,',
  overloadSig:/int binarySearch\(int\[\] a, int key\)/,active:/int key/},
 {lang:'kotlin',name:'Main.kt',code:'/** Label for a string repeated with a separator. */\nfun String.courseProbe(count: Int, separator: String): String = repeat(count) + separator\nfun main() {\n    \n}\n',line:4,
  typed:'"abc".courseP',match:'courseProbe',doc:/Label for a string repeated with a separator/,signature:/courseProbe.*count:.*Int.*separator:.*String/,
  argument:'2,',active:/separator:.*String/},
 {lang:'python',name:'main.py',code:'def course_probe(count: int, separator: str) -> str:\n    """Label for a string repeated with a separator."""\n    return separator * count\n\n',line:5,
  typed:'course_pr',match:'course_probe',doc:/Label for a string repeated with a separator/,signature:/(?:course_probe)?\(count: int, separator: str\) -> str/,
  argument:'2,',active:/separator: str/},
];
async function run(browser,spec,touch,offline=false){
 const crlf=spec.lang==='kotlin'&&process.env.RICH_KOTLIN_CRLF;
 const fixtureLineEnd=text=>crlf?text.replaceAll('\n','\r\n'):text;
 const initial=crlf?[
  {name:spec.name,content:fixtureLineEnd('import support.courseProbe\n'+'\n'.repeat(10)+'fun main() {\n    val seed = "🐑"; \n}\n')},
  {name:'support/Probe.kt',content:fixtureLineEnd('package support\n'+spec.code.split('fun main()')[0])}
 ]:[{name:spec.name,content:spec.code}];
 const id=randomUUID(),ctx=await browser.newContext({viewport:{width:touch?390:1350,height:touch?844:950},hasTouch:touch,isMobile:touch});
 await ctx.addCookies([{name:'smartcourse_session',value:'synthetic-editor',url:base,httpOnly:true}]);
 const page=await ctx.newPage(),requests=new Map(),packets=[],errors=[];
 let writer=false,crlfSeen=false,crossFileSeen=false;
 page.on('pageerror',e=>errors.push(e.message));
 page.on('websocket',w=>{
  if(!w.url().includes('/editor-ws/'))return;
  w.on('framesent',m=>{const f=JSON.parse(m.payload);if(f.id!=null&&f.op!=='cancel')requests.set(f.id,f.op);
   if(f.op==='update'&&f.text?.includes('\r\n')&&f.text?.includes('🐑')&&f.text?.includes('"abc".courseP'))crlfSeen=true;
   if(f.op==='completion'&&f.context?.some(x=>x.name==='support/Probe.kt'&&x.content.includes('\r\n')))crossFileSeen=true;
  });
  w.on('framereceived',m=>{const f=JSON.parse(m.payload);if(f.role==='writer')writer=true;
   if(f.id!=null)packets.push({op:requests.get(f.id),kind:f.type,reason:f.reason,data:f.data});});
 });
 await page.route('**/api/v1/**',r=>r.fulfill({json:r.request().method()==='GET'?{
  id,title:'语言语义提示回归',mode:'exam',status:'working',can_manage:false,deadline:new Date(Date.now()+3600000).toISOString(),
  editor_gateway_enabled:!offline,config:{single_session:false,require_fullscreen:false,restrict_browser:false,disable_copy_paste:false},
  questions:[{id:spec.lang,type:'java',language:spec.lang,points:10,prompt:'补充下面的方法',entrypoint:spec.name,starter_files:initial}],answers:{}
 }:{} }));
 const focusCheck=process.env.RICH_FOCUS_CHECK==='1'&&!offline;
 const mode=touch?'mobile':'desktop',label=spec.lang+'-'+mode+(focusCheck?'-focus':'');
 const fullscreen=page.getByRole('dialog',{name:'代码编辑器全屏模式'});
 const input=page.locator(touch?'.cm-content':'textarea.inputarea'),editor=page.locator('[data-code-editor-engine]');
 const match=page.locator(touch?'.cm-tooltip-autocomplete li[role=option]':'.suggest-widget.visible .monaco-list-row').filter({hasText:spec.match}).first();
 const doc=page.locator(touch?'.cm-completionInfo':'.suggest-details');
 const signature=page.locator(touch?'.editor-signature-help':'.parameter-hints-widget.visible');
 async function awaitText(loc,pattern){await loc.filter({hasText:pattern}).first().waitFor({timeout:23000});}
 async function insideViewport(locator){
  const rect=await locator.first().evaluate(el=>{
   const r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.left+Math.min(r.width/2,16),r.top+Math.min(r.height/2,12));
   return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,w:innerWidth,h:innerHeight,hit:el.contains(hit)};
  });
  assert(rect.hit&&rect.top>=0&&rect.left>=0&&rect.bottom<=rect.h+1&&rect.right<=rect.w+1,label+' editor hint is clipped '+JSON.stringify(rect));
 }
 async function screenshot(suffix){await page.screenshot({path:path.join(output,label+'-'+suffix+'.png'),animations:'disabled'});}
 async function at(line,column){
  await input.focus();await page.keyboard.press('Control+Home');
  for(let i=1;i<line;i++)await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  if(column!=='end')for(let i=0;i<column;i++)await page.keyboard.press('ArrowLeft');
 }
 try{
  await page.goto(base+'/tests/code_editor_mock.html?attempt=1&realId='+id);
  await input.waitFor({state:'attached'});
  if(!offline)await page.waitForFunction(()=>document.querySelector('[data-code-editor-engine]')!==null);
  if(focusCheck){
   await page.getByRole('button',{name:'全屏编辑',exact:true}).click();
   await fullscreen.waitFor({state:'visible'});
  }
  await at(crlf?13:spec.line,spec.lang==='java'?1:'end');
  await page.keyboard.type(spec.typed,{delay:50});
  try{await match.waitFor({timeout:3500})}catch{await page.keyboard.press('Control+Space');await match.waitFor({timeout:22000});}
  if(offline){assert(!writer&&!packets.length);assert(!(await doc.filter({hasText:spec.doc}).count()));await screenshot('fallback');return;}
  assert(writer,label+' did not open a writer websocket');
  await awaitText(doc,spec.doc);await screenshot('completion-doc');
  if(focusCheck)await insideViewport(doc);
  assert(packets.some(p=>p.op==='completion'&&p.kind==='result'&&p.data?.some?.(x=>x.label===spec.match)),label+' has no real completion packet');
  assert(packets.some(p=>p.op==='resolve'&&p.kind==='result'&&spec.doc.test(p.data?.documentation||''))||
    packets.some(p=>p.op==='completion'&&p.kind==='result'&&p.data?.some?.(x=>x.label===spec.match&&spec.doc.test(x.documentation||''))),label+' docs not sourced from analyzer');
  if(touch)await match.tap();else await page.keyboard.press('Enter');
  await page.keyboard.type('(');
  await awaitText(signature,spec.signature);await awaitText(signature,spec.doc);
  assert(packets.some(p=>p.op==='signature'&&p.kind==='result'&&p.data?.signatures.some(x=>spec.signature.test(x.label)&&spec.doc.test(x.documentation||''))));
  await screenshot('first-signature');
  if(focusCheck)await insideViewport(signature);
  if(spec.overload&&!touch){
   // Prove the signature is not a side effect of clicking/accepting the candidate.
   await page.keyboard.press('Escape');await input.focus();await page.keyboard.press('Control+a');await page.keyboard.insertText(spec.code);
   await at(spec.line,1);
   await page.keyboard.type('System.nanoTime(',{delay:65});
   await awaitText(signature,spec.signature);await awaitText(signature,spec.doc);await screenshot('manual-signature');
  }
  if(spec.overload){
   await page.keyboard.press('Escape');await input.focus();await page.keyboard.press('Control+a');await page.keyboard.insertText(spec.overload);
   await at(spec.overloadLine,1);await page.keyboard.type(spec.overloadExpr,{delay:50});
   await awaitText(signature,/binarySearch/);
  }
  await page.keyboard.type(spec.argument,{delay:50});
  const active=signature.locator(touch?'code strong':'.parameter.active');
  await awaitText(active,spec.active);
  if(spec.overloadSig)await awaitText(signature,spec.overloadSig);
  const updated=packets.filter(p=>p.op==='signature'&&p.kind==='result'&&p.data).at(-1)?.data;
  assert.equal(updated?.activeParameter,1);
  if(spec.overload)assert(updated.signatures.length>1);
  await screenshot('active-parameter');
  if(crlf)assert(crossFileSeen&&(!touch?crlfSeen:true),'the actual gateway did not receive the cross-file CRLF fixture');
  assert.deepEqual(errors,[]);
  const activeLabel=await active.first().textContent();
  if(focusCheck){
   await insideViewport(signature);
   await page.keyboard.press('Escape');
   await signature.waitFor({state:'hidden'});
   assert(await fullscreen.isVisible(),label+' exited on the Escape meant for signature help');
   // A completion widget may have been open at the same time as the signature.
   if(await doc.first().isVisible())await page.keyboard.press('Escape');
   assert(await fullscreen.isVisible(),label+' exited on the Escape meant for completion');
   await page.keyboard.press('Escape');
   await fullscreen.waitFor({state:'hidden'});
   assert(await input.evaluate(el=>el===document.activeElement||el.contains(document.activeElement)),label+' lost editor focus');
  }
  console.log('PASS',label,JSON.stringify({completion:spec.match,signature:updated.signatures[updated.activeSignature].label,active:activeLabel,alternatives:updated.signatures.length}));
 }catch(error){await screenshot('failure').catch(()=>{});console.error(label,JSON.stringify({writer,errors,packets},null,2).slice(-14000));throw error;}
 finally{await ctx.close();}
}
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});
 try{
   for(const touch of (process.env.RICH_DESKTOP_ONLY?[false]:[false,true]))for(const spec of specs.filter(x=>!process.env.RICH_LANGUAGE||x.lang===process.env.RICH_LANGUAGE)){
     await run(browser,spec,touch);await new Promise(r=>setTimeout(r,1700));
   }
   if(!process.env.RICH_LANGUAGE)await run(browser,specs[0],false,true);
   console.log('Artifacts:',output);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
