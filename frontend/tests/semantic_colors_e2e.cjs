'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const path=require('node:path');
const os=require('node:os');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const EXPECT={
 java:{class:'Counter',interface:'Contract',enum:'Direction',record:'Pair',annotation:'Marker',constant:'LIMIT',field:'value','static-method':'twice',method:'apply',variable:'current',parameter:'amount'},
 kotlin:{class:'Counter',interface:'Contract',enum:'Direction',annotation:'Marker','static-method':'make',function:'total',constant:'LIMIT',property:'property',method:'size',variable:'local',parameter:'arg','overloaded-operator':'plus'},
 python:{class:'Counter',function:'total',constant:'LIMIT',field:'field','static-method':'size',property:'value',method:'ordinary',variable:'local',parameter:'param','overloaded-operator':'__add__'},
};
const URL=process.env.SC_COLOR_FIXTURE_URL||'http://127.0.0.1:5278/tests/semantic_colors_mock.html';
const out=process.env.SC_COLOR_OUTPUT||fs.mkdtempSync(path.join(os.tmpdir(),'sc-role-colors-'));
const ratioMin=4.5;
async function run(){
 const b=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
 const receipts=[],compiler=[];
 try{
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
      const roles=[...e.querySelectorAll('.sc-code-token')].map(t=>({role:[...t.classList].find(c=>c.startsWith('sc-code-')&&!['sc-code-token','sc-code-syntax','sc-code-resolved'].includes(c)),text:t.textContent.trim(),rgb:getComputedStyle(leaf(t)).color}));
      const lum=s=>{
       const nums=s.startsWith('#')?s.slice(1).match(/../g).map(x=>parseInt(x,16)):s.match(/[\d.]+/g).slice(0,3).map(Number);
       return nums.map(x=>x/255).map((x,i)=>(x<=.04045?x/12.92:((x+.055)/1.055)**2.4)*[.2126,.7152,.0722][i]).reduce((a,b)=>a+b,0);
      };
      const backgrounds=['--sc-bg','--sc-line','--sc-selection'].map(k=>styles.getPropertyValue(k).trim());
      const ratio=(fg,bg)=>(Math.max(lum(fg),lum(bg))+.05)/(Math.min(lum(fg),lum(bg))+.05);
      return {scheme:w.dataset.codeScheme,engine:e.dataset.codeEditorEngine,roles,backgrounds,min:Math.min(...roles.flatMap(r=>backgrounds.map(bg=>ratio(r.rgb,bg))))};
     });
     assert.equal(colors.scheme,scheme);
     assert(colors.min>=ratioMin,JSON.stringify({language,profile,scheme,min:colors.min}));
     const distinct=new Set(Object.keys(wanted).map(role=>colors.roles.find(t=>t.role==='sc-code-'+role&&t.text===wanted[role]).rgb));
     assert.equal(distinct.size,Object.keys(wanted).length,'expected distinct visible role colors');
     for(const [role,symbol] of Object.entries(wanted)){
      const computed=colors.roles.find(t=>t.role==='sc-code-'+role&&t.text===symbol).rgb;
      const cssValue=await engine.locator('.sc-code-palette').first().evaluate((n,r)=>getComputedStyle(n).getPropertyValue('--sc-'+r).trim(),role);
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
     await page.screenshot({path:path.join(out,stem+'-selected.png'),animations:'disabled'});
     assert.deepEqual(errors,[]);
     receipts.push({language,profile,scheme,min:Number(colors.min.toFixed(2)),roleCount:distinct.size,selectedBg});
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
   assert.deepEqual(raw.upper,[['LOUD','variable']]);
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
