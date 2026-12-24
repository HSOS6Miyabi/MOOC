'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const path=require('node:path');
const os=require('node:os');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const EXPECT={
 java:{class:'Counter',interface:'Contract',enum:'Direction',record:'Pair',annotation:'Marker',constant:'LIMIT',field:'value','static-method':'twice',method:'apply',variable:'current',parameter:'amount'},
 kotlin:{class:'Counter',interface:'Contract',enum:'Direction',annotation:'Marker','static-method':'make',function:'total',constant:'LIMIT',property:'property',method:'size',variable:'local',parameter:'arg','overloaded-operator':'plus','type-alias':'Count','named-parameter':'n','lambda-delimiter':'->'},
 python:{class:'Counter',function:'total',constant:'LIMIT',field:'field','static-method':'size',property:'value',method:'ordinary',variable:'local',parameter:'param','overloaded-operator':'__add__','global-variable':'example','named-parameter':'param'},
};
const URL=process.env.SC_COLOR_FIXTURE_URL||'http://127.0.0.1:5278/tests/semantic_colors_mock.html';
const out=process.env.SC_COLOR_OUTPUT||fs.mkdtempSync(path.join(os.tmpdir(),'sc-role-colors-'));
const ratioMin=4.5;

async function javaContextualVar(browser){
 for(const mobile of [false,true]){
  for(const scheme of ['light','dark']){
   const page=await browser.newPage({viewport:{width:mobile?390:1150,height:890},colorScheme:scheme,hasTouch:mobile,isMobile:mobile});
   const errors=[];page.on('pageerror',e=>errors.push(e.message));
   try {
    await page.route('**/*',r=>new globalThis.URL(r.request().url()).origin===new globalThis.URL(URL).origin?r.continue():r.abort());
    await page.goto(URL+'?language=java&contextualVar=1');
    const engine=page.locator('[data-code-editor-engine="'+(mobile?'codemirror':'monaco')+'"]');
    await engine.locator('.sc-code-field').filter({hasText:'var'}).first().waitFor({timeout:10000});
    const actual=await engine.evaluate(e=>{
     const lines=e.querySelector('.cm-content,.view-lines');
     const palette=e.querySelector('.sc-code-palette');
     const color=window.getComputedStyle(palette).getPropertyValue('--sc-keyword').trim();
     const walker=document.createTreeWalker(lines,NodeFilter.SHOW_TEXT);
     const found=[];
     for(let t=walker.nextNode();t;t=walker.nextNode()){
      for(const _ of t.textContent.matchAll(/\bvar\b/g)){
       const p=t.parentElement;
       found.push({contextual:!!p.closest('.sc-code-contextual-keyword'),rgb:getComputedStyle(p).color});
      }
     }
     return {found,color,scheme:palette.dataset.codeScheme};
    });
    const contextual=actual.found.filter(v=>v.contextual);
    const identifier=actual.found.filter(v=>!v.contextual);
    const rgb='rgb('+actual.color.slice(1).match(/../g).map(x=>parseInt(x,16)).join(', ')+')';
    const label=[mobile?'codemirror':'monaco',scheme].join('/');
    assert.equal(actual.scheme,scheme);
    assert.equal(contextual.length,6,label+' must highlight the six type slots only');
    assert(identifier.length>=9,label+' visible same-spelling controls must not be collapsed');
    assert(contextual.every(v=>v.rgb===rgb),label+' actual keyword foreground');
    assert(identifier.every(v=>v.rgb!==rgb),label+' ordinary identifiers, strings and comments must not get the keyword foreground');
    const parser=await page.evaluate(()=>{
     const s=window.roleChecks.syntax;
     const count=(language,text)=>s(language,text).filter(([,role])=>role==='contextual-keyword').length;
     return {python:count('python','var = "var" # var'),kotlin:count('kotlin','fun main() { var value = 1 }'),plain:count('plaintext','final var a = 1;')};
    });
    assert.deepEqual(parser,{python:0,kotlin:0,plain:0});
    assert.deepEqual(errors,[]);
    process.stdout.write('java-contextual-var '+label+' keyword='+contextual.length+' control='+identifier.length+' '+rgb+'\n');
   } finally {await page.close();}
  }
 }
}
async function kotlinVarColor(browser){
 for(const [engine,width] of [['monaco',1440],['codemirror',390],['codemirror',320]])for(const scheme of ['light','dark']){
  const page=await browser.newPage({viewport:{width,height:890},colorScheme:scheme,hasTouch:width<500,isMobile:width<500,serviceWorkers:'block'});
  const outside=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
  try{
   await page.route('**/*',r=>{
    if(new globalThis.URL(r.request().url()).origin===new globalThis.URL(URL).origin)return r.continue();
    outside.push(r.request().url());return r.abort();
   });
   await page.goto(URL+'?language=kotlin&kotlinVar=1');
   const editor=page.locator('[data-code-editor-engine="'+engine+'"]');
   await editor.locator('.sc-code-variable').filter({hasText:'declarationProbe'}).waitFor();
   const actual=await editor.evaluate(e=>{
    const rows=[...e.querySelectorAll('.cm-line,.view-line')],palette=e.querySelector('.sc-code-palette');
    const keyword=getComputedStyle(palette).getPropertyValue('--sc-keyword').trim();
    const rgb='rgb('+keyword.slice(1).match(/../g).map(part=>parseInt(part,16)).join(', ')+')';
    const samples={};
    for(const name of ['declarationProbe','readonlyProbe','identifierProbe','referenceProbe','stringProbe','commentProbe']){
     const readOnly=name==='readonlyProbe';
     const line=rows.find(row=>row.textContent.includes(readOnly?'stringProbe':name));
     const walk=document.createTreeWalker(line,NodeFilter.SHOW_TEXT),word=readOnly?/\bval\b/:/\bvar\b/;
     for(let t=walk.nextNode();t;t=walk.nextNode())if(word.test(t.textContent)){
      const node=t.parentElement;
      samples[name]={color:getComputedStyle(node).color,token:node.closest('.sc-code-keyword,.sc-code-escaped-identifier')?.className};
      break;
     }
    }
    return {rgb,scheme:palette.dataset.codeScheme,samples};
   });
   const label=engine+'/'+scheme;
   assert.equal(actual.scheme,scheme);
   assert.equal(actual.samples.declarationProbe?.color,actual.rgb,label+' visible var declaration uses the shared Java keyword color');
   assert.match(actual.samples.declarationProbe?.token??'',/\bsc-code-keyword\b/);
   assert.equal(actual.samples.readonlyProbe?.color,actual.rgb,label+' val must use the same shared keyword color');
   assert.match(actual.samples.readonlyProbe?.token??'',/\bsc-code-keyword\b/);
   assert.match(actual.samples.referenceProbe?.token??'',/\bsc-code-escaped-identifier\b/);
   for(const name of ['identifierProbe','referenceProbe','stringProbe','commentProbe']){
    assert(actual.samples[name]?.color);assert.notEqual(actual.samples[name].color,actual.rgb,label+' '+name+' is not the keyword');
   }
   assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);
   console.log('kotlin-var '+label+' width='+width+' keyword='+actual.rgb+'; var/val declarations, escaped identifiers, string and comment checked');
  }finally{await page.close();}
 }
}

async function run(){
 const b=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
 const receipts=[],compiler=[],lightTypography=new Map();
 try{
  await javaContextualVar(b);
  await kotlinVarColor(b);
  if(process.env.SC_CONTEXTUAL_VAR_ONLY==='1')return;
  for(const [language,wanted] of Object.entries(EXPECT)){
   for(const profile of ['desktop','mobile']){
    for(const scheme of ['light','dark']){
     const mobile=profile==='mobile';
     const page=await b.newPage({viewport:{width:mobile?390:1150,height:850},colorScheme:scheme,hasTouch:mobile,isMobile:mobile});
     const errors=[];page.on('pageerror',e=>errors.push(e.message));
     await page.goto(URL+'?language='+language);
     const engine=page.locator('[data-code-editor-engine="'+(mobile?'codemirror':'monaco')+'"]');
     await engine.waitFor();
     await page.locator('.sc-code-class').first().waitFor({timeout:12000});
     for(const [role,symbol] of Object.entries(wanted)){
      const tokens=(await engine.locator('.sc-code-'+role).allTextContents()).map(t=>t.trim());
      assert(tokens.includes(symbol),[language,profile,scheme,role,symbol,JSON.stringify(tokens)].join(' '));
     }
     if(language==='python')assert.equal(await engine.locator('.sc-code-interface').count(),0,'Python class must not be an interface');
     const colors=await engine.evaluate(e=>{
      const w=e.querySelector('.sc-code-palette'),styles=getComputedStyle(w);
      const leaf=t=>{
       const walker=document.createTreeWalker(t,NodeFilter.SHOW_TEXT);
       let node;
       while(node=walker.nextNode())if(node.textContent.trim())return node.parentElement;
       return t;
      };
      const roles=[...e.querySelectorAll('.sc-code-token')].map(t=>{
       const style=getComputedStyle(leaf(t));
       return {role:[...t.classList].find(c=>c.startsWith('sc-code-')&&!['sc-code-token','sc-code-syntax','sc-code-resolved'].includes(c)),text:t.textContent.trim(),rgb:style.color,font:style.fontStyle,effects:[...t.classList],
        metrics:[style.fontFamily,style.fontSize,style.fontWeight,style.fontStyle,style.letterSpacing,style.lineHeight]};
      });
      const lum=s=>{
       const nums=s.startsWith('#')?s.slice(1).match(/../g).map(x=>parseInt(x,16)):s.match(/[\d.]+/g).slice(0,3).map(Number);
       return nums.map(x=>x/255).map((x,i)=>(x<=.04045?x/12.92:((x+.055)/1.055)**2.4)*[.2126,.7152,.0722][i]).reduce((a,b)=>a+b,0);
      };
      const backgrounds=['--sc-bg','--sc-line','--sc-selection'].map(k=>styles.getPropertyValue(k).trim());
      const ratio=(fg,bg)=>(Math.max(lum(fg),lum(bg))+.05)/(Math.min(lum(fg),lum(bg))+.05);
      return {scheme:w.dataset.codeScheme,engine:e.dataset.codeEditorEngine,roles,backgrounds,min:Math.min(...roles.flatMap(r=>backgrounds.map(bg=>ratio(r.rgb,bg)))),
       normalMin:Math.min(...roles.map(r=>ratio(r.rgb,backgrounds[0]))),currentMin:Math.min(...roles.map(r=>ratio(r.rgb,backgrounds[1])))};
     });
     assert.equal(colors.scheme,scheme);
     if(language==='java'){
      const entrypoint=colors.roles.find(t=>t.role==='sc-code-static-method'&&t.text==='main');
      const stringType=colors.roles.find(t=>t.role==='sc-code-type'&&t.text==='String');
      const className=colors.roles.find(t=>t.role==='sc-code-class'&&t.text==='Counter');
      assert(entrypoint,'Java entrypoint must be identified as a static method');
      assert(stringType,'String in main(String[] args) must be identified as a type');
      assert(className,'Java class declaration must be visible for the type-color comparison');
      assert.equal(stringType.rgb,className.rgb,'String in the Java entrypoint must use the class-name foreground');
     }
     const typographyKey=language+'-'+profile;
     const roleTypography=Object.entries(wanted).map(([role,symbol])=>[
      role,colors.roles.find(t=>t.role==='sc-code-'+role&&t.text===symbol).metrics,
     ]);
     if(scheme==='light')lightTypography.set(typographyKey,roleTypography);
     else assert.deepEqual(roleTypography,lightTypography.get(typographyKey),typographyKey+' glyph geometry/style must not depend on the palette');
     if(scheme==='light')assert(colors.min>=ratioMin,JSON.stringify({language,profile,scheme,min:colors.min}));
     const distinct=new Set(Object.keys(wanted).map(role=>colors.roles.find(t=>t.role==='sc-code-'+role&&t.text===wanted[role]).rgb));
     if(scheme==='light')assert.equal(distinct.size,Object.keys(wanted).length,'expected distinct visible role colors in light theme');
     else {
      const fixed={class:'#4ec9b0',interface:'#b9d7a3',enum:'#2ad397',annotation:'#bbb202',constant:'#9876aa',
        field:'#9876aa',property:'#c696a6',parameter:'#8ab49f','type-alias':'#6ac9b8',
        'lambda-delimiter':'#e7e9eb','global-variable':'#bd8568','named-parameter':language==='python'?'#aaa77c':'#da9bda'};
      assert.deepEqual(colors.backgrounds,['#262626','#323232','#214283']);
      const asRgb=hex=>'rgb('+hex.slice(1).match(/../g).map(x=>parseInt(x,16)).join(', ')+')';
      for(const [role,hex] of Object.entries(fixed)){
       const target=colors.roles.find(t=>t.role==='sc-code-'+role&&t.text===wanted[role]);
       if(wanted[role])assert.equal(target?.rgb,asRgb(hex),role+' exact Kenvix/Darcula foreground');
      }
      if(language==='java'){
       const method=colors.roles.find(t=>t.role==='sc-code-method'&&t.text==='apply'&&t.effects.includes('sc-code-declaration'));
       const reference=colors.roles.find(t=>t.role==='sc-code-method'&&t.text==='twice'&&t.effects.includes('sc-code-reference'));
       assert.equal(method?.rgb,asRgb('#ffc66d'));assert.equal(method?.font,'italic');
       assert.equal(reference?.rgb,asRgb('#56a5d6'));assert.equal(reference?.font,'normal');
      }
      if(language==='kotlin'){
       const declare=colors.roles.find(t=>t.role==='sc-code-function'&&t.text==='total');
       assert.equal(declare?.rgb,asRgb('#ffc66d'));assert.equal(declare?.font,'normal');
      }
     }
     for(const [role,symbol] of Object.entries(wanted)){
      const computed=colors.roles.find(t=>t.role==='sc-code-'+role&&t.text===symbol).rgb;
      const cssValue=await engine.locator('.sc-code-palette').first().evaluate((n,r)=>getComputedStyle(n).getPropertyValue('--sc-'+r).trim(),role==='lambda-delimiter'?'operator':role);
      const rgb='rgb('+cssValue.slice(1).match(/../g).map(x=>parseInt(x,16)).join(', ')+')';
      assert.equal(computed,rgb,'actual glyph foreground must inherit the role color for '+role);
     }
     assert(!colors.roles.some(r=>r.role==='sc-code-overloaded-operator'&&r.text==='+'),'ordinary plus must not be an overload');
     const stem=language+'-'+profile+'-'+scheme;
     await page.screenshot({path:path.join(out,stem+'.png'),animations:'disabled'});
     const input=engine.locator(mobile?'.cm-content':'textarea.inputarea');
     await input.focus();
     await page.keyboard.press('Control+Home');
     const activeLine=engine.locator(mobile?'.cm-activeLine':'.view-overlays .current-line').first();
     await activeLine.waitFor({state:'visible',timeout:5000});
     const activeBg=await activeLine.evaluate(el=>getComputedStyle(el).backgroundColor);
     await page.keyboard.press('Control+a');
     const selectionLayer=engine.locator(mobile?'.cm-selectionBackground':'.selected-text').first();
     await selectionLayer.waitFor({state:'visible',timeout:5000});
     const selectedBg=await selectionLayer.evaluate(el=>getComputedStyle(el).backgroundColor);
     const hexRgb=hex=>'rgb('+hex.slice(1).match(/../g).map(x=>parseInt(x,16)).join(', ')+')';
     assert.equal(activeBg,hexRgb(colors.backgrounds[1]));
     assert.equal(selectedBg,hexRgb(colors.backgrounds[2]));
     let selectedFg=null,selectedContrast=null;
     if(scheme==='dark'){
      const cls='sc-code-selected';
      const selected=engine.locator('.'+cls).filter({hasText:'Counter'}).first();
      await selected.waitFor({state:'visible'});
      selectedFg=await selected.evaluate(n=>{
       const leaf=[...n.querySelectorAll('*')].findLast(x=>x.childElementCount===0&&x.textContent.trim().includes('Counter'));
       return getComputedStyle(leaf??n).color;
      });
      assert.equal(selectedFg,'rgb(242, 245, 248)','selected dark glyph, not just the background');
      const contrast=await engine.evaluate(e=>{
       const getRgb=hex=>hex.slice(1).match(/../g).map(x=>parseInt(x,16)/255);
       const lum=hex=>getRgb(hex).map((v,i)=>(v<=.04045?v/12.92:((v+.055)/1.055)**2.4)*[.2126,.7152,.0722][i]).reduce((a,b)=>a+b,0);
       const css=getComputedStyle(e.querySelector('.sc-code-palette'));
       return (lum(css.getPropertyValue('--sc-selected-text').trim())+.05)/(lum(css.getPropertyValue('--sc-selection').trim())+.05);
      });
      selectedContrast=Number(contrast.toFixed(2));assert(selectedContrast>=4.5);
     }
     await page.screenshot({path:path.join(out,stem+'-selected.png'),animations:'disabled'});
     await page.keyboard.press('ArrowRight');
     // Monaco virtualizes its lines. Bring the sampled class back into view
     // after collapse moves the caret to the end of the selected document.
     await page.keyboard.press('Control+Home');
     const unselected=engine.locator('.sc-code-class').filter({hasText:'Counter'}).first();
     await unselected.waitFor({state:'visible'});
     const originalColor=colors.roles.find(t=>t.role==='sc-code-class'&&t.text==='Counter').rgb;
     await page.waitForFunction(expected=>{
      const token=[...document.querySelectorAll('.sc-code-class')].find(n=>n.textContent.trim()==='Counter'&&n.getClientRects().length);
      if(!token)return false;
      const walker=document.createTreeWalker(token,NodeFilter.SHOW_TEXT);
      let node;
      while(node=walker.nextNode()){
       if(node.textContent.trim())return getComputedStyle(node.parentElement).color===expected;
      }
      return false;
     },originalColor,{timeout:5000}); // Temporary selection foreground must really be gone.
     assert.deepEqual(errors,[]);
     receipts.push({language,profile,scheme,min:Number((scheme==='light'?colors.min:Math.min(colors.normalMin,colors.currentMin,selectedContrast)).toFixed(2)),
      normalMin:Number(colors.normalMin.toFixed(2)),currentMin:Number(colors.currentMin.toFixed(2)),roleCount:distinct.size,selectedBg,selectedFg,selectedContrast});
     await page.close();
    }
   }
  }
  for(const mobile of [false,true]){
   const page=await b.newPage({viewport:{width:mobile?390:1150,height:850},colorScheme:'light',hasTouch:mobile,isMobile:mobile});
   await page.goto(URL+'?language=java&resolved=1');
   await page.locator('.sc-code-property.sc-code-resolved').filter({hasText:'value'}).first().waitFor();
   assert.equal(await page.locator('.sc-code-field').filter({hasText:'value'}).count(),0,'server role replaces conflicting fallback span');
   const raw=await page.evaluate(()=>{
    const {decode,syntax}=window.roleChecks;
    const data=decode({legend:{tokenTypes:['method'],tokenModifiers:['static']},data:[0,2,2,0,1]},'🧪xy');
    const bad=decode({legend:{tokenTypes:['method'],tokenModifiers:['static']},data:[0,2,4,0,1]},'🧪xy');
    const operator=decode({legend:{tokenTypes:['operator'],tokenModifiers:[]},data:[0,0,1,0,0]},'+');
    const upper=syntax('python','LOUD = 1');
    return {data,bad,operator,upper};
   });
   assert.deepEqual(raw.data,[{from:2,to:4,role:'static-method',source:'resolved'}]); assert.equal(raw.bad,null);assert.deepEqual(raw.operator,[]);
   assert.deepEqual(raw.upper,[['LOUD','global-variable']]);
   const input=page.locator(mobile?'.cm-content':'textarea.inputarea');
   await input.focus();await page.keyboard.press('Control+a');
   await page.keyboard.insertText('class Stale { int value; } // STALE');
   await page.waitForFunction(()=>window.roleChecks.requests.some(s=>s.includes('STALE')));
   await page.keyboard.press('Control+a');
   await page.keyboard.insertText('class Fresh { int other; }');
   await page.locator('.sc-code-field.sc-code-syntax').filter({hasText:'other'}).waitFor();
   await page.waitForFunction(()=>window.roleChecks.requests.some(s=>s.includes('Fresh')));
   assert.equal(await page.locator('.sc-code-resolved').count(),0,'late old-document tokens must not enter the current model');
   await page.close();
  }
  const compilerPath=process.env.SC_JAVA_COLOR_COMPILER_RECEIPT;
  if(compilerPath){
   const bytes=fs.readFileSync(compilerPath),asset=JSON.parse(bytes),sha256=createHash('sha256').update(bytes).digest('hex');
   if(process.env.SC_JAVA_COLOR_COMPILER_SHA)assert.equal(sha256,process.env.SC_JAVA_COLOR_COMPILER_SHA);
   assert(asset.text&&asset.semantic.data.length>0&&asset.semantic.data.length%5===0);
   for(const mobile of [false,true])for(const scheme of ['light','dark']){
    const profile=mobile?'mobile':'desktop';
    const page=await b.newPage({viewport:{width:mobile?390:1150,height:850},colorScheme:scheme,hasTouch:mobile,isMobile:mobile});
    await page.route('**/tests/semantic-java-compiler-fixture.json',r=>r.fulfill({contentType:'application/json',body:bytes}));
    await page.goto(URL+'?language=java&jdk=1');
    await page.locator('.sc-code-interface.sc-code-resolved').first().waitFor();
    const classes=await page.locator('.sc-code-resolved').evaluateAll(nodes=>nodes.map(n=>({node:n.textContent.trim(),classes:[...n.classList],rgb:getComputedStyle(n.querySelector('span:last-child')??n).color})));
    const required=['class','interface','enum','annotation','record','method','static-method','variable','parameter','field','constant'];
    for(const type of required)assert(classes.some(n=>n.classes.includes('sc-code-'+type)),type+' missing from javac browser receipt '+JSON.stringify(classes));
    for(const type of ['class','interface']){
     assert(classes.find(n=>n.classes.includes('sc-code-'+type)));
    }
    const classColor=classes.find(n=>n.classes.includes('sc-code-class')).rgb;
    const interfaceColor=classes.find(n=>n.classes.includes('sc-code-interface')).rgb;
    assert.notEqual(classColor,interfaceColor);
    assert(!classes.some(n=>n.node==='+'));
    await page.screenshot({path:path.join(out,'javac-'+profile+'-'+scheme+'.png'),animations:'disabled'});
    compiler.push({profile,scheme,sha256,producer:asset.producer,tokens:asset.semantic.data.length/5,visibleResolved:classes.length,roles:required});
    await page.close();
   }
  }
 }finally{await b.close();}
 fs.writeFileSync(path.join(out,'receipt.json'),JSON.stringify({receipts,compiler},null,2));
 console.log(JSON.stringify({out,verified:receipts.length,min:Math.min(...receipts.map(r=>r.min)),compiler,receipts}));
}
run().catch(e=>{console.error(e);process.exitCode=1});
