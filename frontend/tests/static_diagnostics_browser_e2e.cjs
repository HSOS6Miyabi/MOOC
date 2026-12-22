'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const screenshots=process.env.SMARTCOURSE_VISUAL_DIR;
const pyrightScreenshots=screenshots&&path.join(screenshots,'pyright');
if(pyrightScreenshots)fs.mkdirSync(pyrightScreenshots,{recursive:true});
const {pathToFileURL}=require('node:url');
const frontend=path.resolve(__dirname,'..');
const load=require('node:module').createRequire(path.join(frontend,'package.json'));
const chromium=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright').chromium;
const htmlPath='/__sc_static_diagnostics.html',entryPath='/__sc_static_diagnostics_fixture.js';
const file=path.join(frontend,'__sc_static_diagnostics_fixture.js').replaceAll('\\','/');
const names={java:'Main.java',kotlin:'Main.kt',python:'main.py'};
const other={java:'Other.java',kotlin:'Other.kt',python:'other.py'};
const program='// synthetic\r\nvalue = "😀"; BAD value\r\n';
const publicMessages={java:['not a statement','不是有效的语句'],kotlin:['Expecting an expression','此处应为表达式'],python:['Literal sequence index is outside its exact bounds (raises IndexError if evaluated).','字面量序列的索引超出确定的边界（求值时将抛出 IndexError）。']};
const quotedUnknown='原文：Unfamiliar upstream provided text.';
const providers={java:'javac',kotlin:'Kotlin',python:'SmartCourse Python'};
// Exact messages emitted by Pyright 1.1.414 for synthetic Python syntax errors.
const pyrightDisplayCases=[
 [320,'python',false,'light',['Expected indented block','此处需要缩进的代码块'],'Pyright'],
 [390,'python',false,'dark',['Unexpected indentation','此处不应缩进'],'Pyright'],
 [1440,'python',false,'light',['Expected expression to the right of "="','等号（=）右侧缺少表达式'],'Pyright','"missingSymbol" is not defined'],
];
const newProgram='// synthetic\nvalue = "😀"; HOLD_BAD value\n';
const entry=[
 "import React from 'react';",
 "import {createRoot} from 'react-dom/client';",
 "import JavaFileWorkspace from '/src/components/JavaFileWorkspace.tsx';",
 "import '/src/style.css';",
 "import '/src/workspace-theme.css';",
 "const nameMap="+JSON.stringify(names)+",others="+JSON.stringify(other)+";",
 "const code="+JSON.stringify(program)+";",
 "const lang=new URLSearchParams(location.search).get('lang')||'java';",
 "document.documentElement.dataset.theme=new URLSearchParams(location.search).get('theme')||'light';",
 "const h=React.createElement,scope={kind:'attempts',id:'synthetic-static',question:'synthetic-question'};",
 "function App(){const [files,setFiles]=React.useState([{name:nameMap[lang],content:code},{name:others[lang],content:'// synthetic other'}]);",
 "return h(JavaFileWorkspace,{scope,language:lang,files,onChange:setFiles,toolbarActions:h('button',{type:'button'},'运行')});}",
 "createRoot(document.getElementById('root')).render(h(App));"
].join('\n');
const html='<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Synthetic Static Diagnostics</title></head><body><div id="root"></div><script type="module" src="'+entryPath+'"></script></body></html>';
const fixture={
 name:'sc-static-diagnostics-fixture',
 resolveId(id){if(id===entryPath||id===file)return file;},
 load(id){if(id===file)return entry;},
 configureServer(server){server.middlewares.use((req,res,next)=>{
  if(req.url?.split('?',1)[0]!==htmlPath)return next();
  server.transformIndexHtml(htmlPath,html).then(body=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(body);},next);
 });}
};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(fn,label){
 for(let i=0;i<200;i++){const value=fn();if(value)return value;await sleep(35);}
 throw new Error('No synthetic '+label);
}
async function flow(browser,origin,width,language,legacy=false,theme='light',messages=publicMessages[language],provider=providers[language],unknown=quotedUnknown){
 const visualDir=provider==='Pyright'?pyrightScreenshots:screenshots;
 const context=await browser.newContext({viewport:{width,height:900},colorScheme:theme,serviceWorkers:'block'});
 const page=await context.newPage();page.setDefaultTimeout(14000);
 const namesOnPage=new Map([[names[language],{text:program,rev:1}],[other[language],{text:'// synthetic other',rev:1}]]);
 const reqs=[],cancelled=[],pageErrors=[],outside=[];
 let held=null,replay=null;
 page.on('pageerror',e=>pageErrors.push(e.message));
 try{
  await page.route('**/*',route=>{
   if(new URL(route.request().url()).origin!==origin){outside.push(route.request().url());return route.abort();}
   return route.continue();
  });
  await page.routeWebSocket('**/editor-ws/**',ws=>{
   function send(value){ws.send(JSON.stringify(value));}
   ws.onMessage(raw=>{
    const m=JSON.parse(String(raw));
    if(m.page){send({type:'ready',role:'writer',...(legacy?{}:{capabilities:{diagnostics:true}})});return;}
    if(m.op==='cancel'){cancelled.push(m.id);return;}
    if(m.op==='read'){const state=namesOnPage.get(m.name);send({type:'state',name:m.name,text:state?.text??null,rev:state?.rev??0});return;}
    if(m.op==='update'){
     const state=namesOnPage.get(m.name);
     if(!state||state.rev!==m.base){send({type:'conflict',name:m.name,text:state?.text??null,rev:state?.rev??0});return;}
     state.rev++;state.text=m.text; send({type:'ack',name:m.name,rev:state.rev});return;
    }
    if(m.op==='hover'){send({type:'result',id:m.id,rev:m.rev,data:'java.util.Arrays — synthetic symbol documentation'});return;}
    if(m.op!=='diagnostics'){if(m.id)send({type:'result',id:m.id,rev:m.rev,data:null});return;}
    const state=namesOnPage.get(m.name);
    reqs.push({name:m.name,rev:m.rev,text:state?.text});
    if(state?.rev!==m.rev){send({type:'unavailable',id:m.id,reason:'snapshot'});return;}
    if(m.name===other[language]){send({type:'result',id:m.id,rev:m.rev,data:[]});return;}
    const line=state.text.replace(/\r\n?/g,'\n').split('\n')[1]||'';
    const token=line.includes('HOLD_BAD')?'HOLD_BAD':'BAD';
    const at=line.indexOf(token);
    if(at<0){send({type:'result',id:m.id,rev:m.rev,data:null});return;}
    const diagnostic={range:{start:{line:1,character:at},end:{line:1,character:at+token.length}},severity:1,
     message:token==='BAD'?messages[0]:'已过时的合成静态错误',source:provider};
    const warning={range:{start:{line:1,character:0},end:{line:1,character:5}},severity:2,message:unknown};
    const result={type:'result',id:m.id,rev:m.rev,data:token==='BAD'?[diagnostic,diagnostic,warning]:[diagnostic]};
    if(token==='HOLD_BAD'){held=result;replay=()=>send(result);return;}
    send(result);
   });
  });
  await page.goto(origin+htmlPath+'?lang='+language+'&theme='+theme);
  const monaco=width>767,editor=page.locator(monaco?'.monaco-editor textarea.inputarea':'.cm-content');
  await editor.waitFor();
  const error=page.locator('.java-static-diagnostics-toggle');
  const panel=page.getByRole('region',{name:'当前文件',exact:true});
  assert.equal(await panel.count(),0,'no diagnostics panel before explicit opening');
  const stage=page.locator('.java-workspace-editor-stage');
  const before=await stage.boundingBox(); await error.click();
  await panel.waitFor();
  if(legacy){
   await panel.getByText('错误检查暂不可用；仍可编辑或运行代码。',{exact:true}).waitFor();
   assert.equal(await panel.getByText('未发现错误',{exact:true}).count(),0);
   await sleep(780);assert.equal(reqs.length,0);assert.deepEqual(outside,[]);assert.deepEqual(pageErrors,[]);
   console.log('PASS legacy gateway unavailable, no diagnostics request or false clean at '+width);
   return;
  }
  await panel.getByText(messages[1],{exact:true}).waitFor();
  assert.equal(await panel.getByText(messages[1],{exact:true}).count(),1,'duplicate diagnostic not shown');
  await panel.getByText(messages[0],{exact:true}).waitFor();
  assert.equal(await panel.getByText('原文：'+messages[0],{exact:true}).count(),0,'do not prefix the compiler original');
  assert.equal(await panel.getByText('来源：'+provider,{exact:true}).count(),1,'must retain actual upstream source rather than fabricate one');
  assert.equal(await panel.getByText('静态诊断',{exact:true}).count(),0);
  if(monaco){
   const sample=await page.evaluate(async()=>{const {staticDiagnosticPresentation}=await import('/src/lib/staticDiagnosticMessages.ts');return [
    staticDiagnosticPresentation("';' expected"),staticDiagnosticPresentation('unknown compiler text'),staticDiagnosticPresentation('not a statement suffix'),
    staticDiagnosticPresentation('Array index -1 is outside the length 3 of this new array.')];});
   assert.deepEqual(sample,[{text:'缺少分号（;）',original:"';' expected"},{text:'unknown compiler text'},{text:'not a statement suffix'},{text:'数组索引 -1 超出此新数组的长度 3。',original:'Array index -1 is outside the length 3 of this new array.'}]);
  }
  const after=await stage.boundingBox(); assert(Math.abs(after.y-before.y)<1&&Math.abs(after.height-before.height)<1,'popup must not shift editor');
  assert.equal(await error.getAttribute('aria-label'),'错误（1）');
  await panel.getByText('1 个错误 · 1 个警告',{exact:true}).waitFor();
  await panel.locator('.level-2').getByText('警告',{exact:true}).waitFor();
  await panel.getByText(unknown,{exact:true}).waitFor();
  assert.equal(await panel.locator('li').filter({hasText:unknown}).locator('.java-static-diagnostic-source').count(),0,'missing provider source must remain unknown');
  const expected='2:'+(program.split('\r\n')[1].indexOf('BAD')+1);
  await panel.getByText(expected,{exact:true}).waitFor();
  const marker=page.locator(monaco?'.monaco-editor .squiggly-error':'.cm-content .sc-static-diagnostic.level-1');
  await marker.first().waitFor();
  if(!monaco){
   assert.equal(await marker.first().innerText(),'BAD');
   assert.deepEqual((await marker.first().getAttribute('title')).split('\n'),[messages[1],messages[0],'来源：'+provider]);
   assert.equal(await page.locator('.cm-content .sc-static-diagnostic.level-2').first().getAttribute('title'),unknown);
  }
  const metrics=await panel.evaluate(el=>{
   const heading=el.querySelector('.java-static-diagnostics-heading'),title=heading.querySelector('strong'),status=el.querySelector('[role=status]'),message=el.querySelector('.java-static-diagnostic-message'),button=el.querySelector('li button'),close=heading.querySelector('button');
   const a=title.getBoundingClientRect(),b=status.getBoundingClientRect(),r=button.getBoundingClientRect(),c=close.getBoundingClientRect(),p=el.getBoundingClientRect();
   const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d');
   function lum(value){ctx.clearRect(0,0,1,1);ctx.fillStyle=value;ctx.fillRect(0,0,1,1);const px=ctx.getImageData(0,0,1,1).data;return [px[0],px[1],px[2]].map(x=>{x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;}).reduce((n,x,i)=>n+x*[.2126,.7152,.0722][i],0);}
   const bg=lum(getComputedStyle(el).backgroundColor),contrast=Object.fromEntries([['summary',status],['location',el.querySelector('.java-static-diagnostic-location')],['warning',el.querySelector('.java-static-diagnostic-level.level-2')],['error',el.querySelector('.java-static-diagnostic-level.level-1')],['message',message]].map(([key,node])=>{const fg=lum(getComputedStyle(node).color);return [key,(Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05)];}));
   return {contrast,fixed:getComputedStyle(el).position==='fixed',within:p.left>=0&&p.right<=innerWidth+1&&p.top>=0&&p.bottom<=innerHeight+1,sameRow:Math.abs((a.top+a.height/2)-(c.top+c.height/2))<2,fontWeight:getComputedStyle(message).fontWeight,width:el.clientWidth,scrollWidth:el.scrollWidth,viewport:innerWidth,body:document.documentElement.scrollWidth,buttonHeight:r.height,closeHeight:c.height,panelHeight:p.height,theme:document.documentElement.dataset.theme};
  });
  assert(metrics.fixed&&metrics.within&&metrics.sameRow&&Number(metrics.fontWeight)<=500&&metrics.scrollWidth<=metrics.width+1&&metrics.body<=width+1&&metrics.theme===theme,JSON.stringify(metrics));
  assert(metrics.panelHeight<=304,JSON.stringify(metrics));
  assert(Object.values(metrics.contrast).every(x=>x>=4.5),JSON.stringify(metrics));
  if(!monaco)assert(metrics.buttonHeight>=44&&metrics.closeHeight>=44,JSON.stringify(metrics));
  if(visualDir)await page.screenshot({path:path.join(visualDir,`${width}-${theme}-${language}-panel.png`)});
  await page.keyboard.press('Escape'); await panel.waitFor({state:'hidden'});
  assert(await error.evaluate(e=>document.activeElement===e),'Escape returns focus to error button');
  if(monaco){
   // Monaco draws squiggles in a non-interactive overlay; the actual pointer
   // target is the visible token beneath it, not the decoration layer.
   if(language==='python'){
    // Python can tokenize the whole run rather than render BAD in its own
    // DOM span. Move the real pointer to the diagnostic's rendered range.
    const box=await marker.first().boundingBox();
    assert(box&&box.width>0&&box.height>0,'visible Python Monaco marker before hover');
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
   }else{
    const token=page.locator('.monaco-editor .view-lines').getByText('BAD',{exact:true});
    await token.hover();
   }
   const hover=page.locator('.monaco-hover').filter({hasText:messages[1]}).first();
   await hover.waitFor();
   const hoverText=await hover.innerText();
   assert(hoverText.split('\n').some(line=>line.startsWith(messages[0])),'native hover retains original text on its own line');
   assert(!hoverText.includes('原文：'+messages[0]),'native hover does not add a label to the original');
   assert(hoverText.includes(provider),'native hover retains provider source');
   await hover.getByText('java.util.Arrays — synthetic symbol documentation',{exact:true}).waitFor();
   assert(!((await hover.innerText()).includes('静态诊断')),'redundant source badge in native Monaco hover');
   if(visualDir)await page.screenshot({path:path.join(visualDir,`${width}-${theme}-${language}-hover.png`)});
   await page.mouse.move(0,0);
  }
  console.log('PASS compact heading, regular messages, native hover/source and touch targets: '+JSON.stringify({width,theme,...metrics}));
  await error.click(); await panel.getByText(messages[1],{exact:true}).waitFor();
  await panel.locator('li button').filter({hasText:messages[1]}).click();
  await panel.waitFor({state:'hidden'});
  assert(await editor.evaluate(e=>document.activeElement===e),'jump focuses the actual editor');
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(newProgram);
  await waitFor(()=>held,'old diagnostic request');
  await marker.first().waitFor({state:'hidden'});
  await page.getByRole('button',{name:other[language],exact:true}).click();
  await waitFor(()=>cancelled.includes(held.id),'request cancel on file switch');
  replay();
  await error.click();
  await panel.getByText('未发现错误',{exact:true}).waitFor();
  assert.equal(await error.getAttribute('aria-label'),'错误（0）');
  await page.getByRole('button',{name:names[language],exact:true}).click();
  await panel.waitFor({state:'hidden'});
  await page.getByRole('button',{name:other[language],exact:true}).click();
  assert.equal(await panel.count(),0,'a file switch must not silently reopen another document popup');
  assert.equal(await panel.getByText('已过时的合成静态错误',{exact:true}).count(),0);
  assert.equal(await marker.count(),0);
  assert(reqs.some(r=>r.name===other[language]&&r.text==='// synthetic other'));
  assert.deepEqual(outside,[]);assert.deepEqual(pageErrors,[]);
  console.log('PASS synthetic gateway: '+language+' '+width+' '+(monaco?'Monaco':'CodeMirror')+' marker, exact UTF-16, jump, edit cancel, new empty snapshot');
 }finally{await context.close();}
}
(async()=>{
 const vite=path.join(path.dirname(load.resolve('vite/package.json')),'dist','node','index.js');
 const {createServer}=await import(pathToFileURL(vite).href);
 const react=load('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-static-diagnostics-vite-'));
 const server=await createServer({configFile:false,root:frontend,cacheDir,plugins:[fixture,(react.default||react)()],
  optimizeDeps:{entries:['tests/semantic_colors_mock.html']},server:{host:'127.0.0.1',port:0,strictPort:true,hmr:false,fs:{allow:[frontend,fs.realpathSync(path.join(frontend,'node_modules'))]}}});
 let browser;
 try{
  await server.listen();
  const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  const originalCases=[[1440,'java',false,'light'],[1440,'java',false,'dark',["';' expected",'缺少分号（;）']],[390,'python',false,'light'],[390,'python',false,'dark'],[320,'kotlin',false,'light'],[320,'kotlin',false,'dark'],[390,'java',true]];
  const cases=process.env.SMARTCOURSE_PYRIGHT_PRESENTATION_ONLY==='1'?pyrightDisplayCases:[...originalCases,...pyrightDisplayCases];
  for(const args of cases)await flow(browser,origin,...args);
  // Keep the original top-level screenshot contract; new Pyright evidence has
  // its own manifest so the dark Python fixture cannot overwrite an old image.
  if(pyrightScreenshots){
   const expected=['1440-light-python-hover.png','1440-light-python-panel.png','320-light-python-panel.png','390-dark-python-panel.png'];
   assert.deepEqual(fs.readdirSync(pyrightScreenshots).filter(name=>name.endsWith('.png')).sort(),expected);
   for(const name of expected){
    const png=fs.readFileSync(path.join(pyrightScreenshots,name));
    assert(png.length>8&&png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),name+' must contain a real PNG');
   }
  }
 }finally{if(browser)await browser.close();await server.close();if(path.dirname(path.resolve(cacheDir))===path.resolve(os.tmpdir())&&path.basename(cacheDir).startsWith('sc-static-diagnostics-vite-'))fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
