'use strict';
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const primitives=['byte','short','int','long','float','double','char','boolean','void'];
const evidence=process.env.SC_COLOR_OUTPUT||fs.mkdtempSync(path.join(os.tmpdir(),'sc-compiler-colors-'));
const inputs=[
 ['java',process.env.SC_JAVA_PRIMITIVE_RECEIPT,process.env.SC_JAVA_PRIMITIVE_SHA],
 ['kotlin',process.env.SC_KOTLIN_COLOR_COMPILER_RECEIPT,process.env.SC_KOTLIN_COLOR_COMPILER_SHA],
].filter(([,path])=>path);
function rgb(hex){return 'rgb('+hex.slice(1).match(/../g).map(n=>parseInt(n,16)).join(', ')+')';}
function luminance(css){
 const values=css.startsWith('#')?css.slice(1).match(/../g).map(x=>parseInt(x,16)):css.match(/[\d.]+/g).slice(0,3).map(Number);
 return values.map(x=>x/255).map((x,i)=>(x<=.04045?x/12.92:((x+.055)/1.055)**2.4)*[.2126,.7152,.0722][i]).reduce((a,b)=>a+b,0);
}
function contrast(a,b){const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);}
function visibleGlyph(node){
 const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);
 let current;
 while(current=walker.nextNode())if(current.textContent.trim())return getComputedStyle(current.parentElement).color;
 return getComputedStyle(node).color;
}
async function main(){
 assert(inputs.length,'Set a verified Java or Kotlin compiler receipt path');
 fs.mkdirSync(evidence,{recursive:true});
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const vite=await createServer({configFile:false,root:path.resolve(__dirname,'..'),
  cacheDir:fs.mkdtempSync(path.join(os.tmpdir(),'sc-symbol-asset-')),plugins:[react()],
  server:{host:'127.0.0.1',port:0,hmr:false}});
 const receipts=[];let b;
 try{
  await vite.listen();
  const url='http://127.0.0.1:'+vite.httpServer.address().port+'/tests/semantic_colors_mock.html';
  b=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
  for(const [language,file,expectedSha] of inputs){
   const bytes=fs.readFileSync(file),fixture=JSON.parse(bytes),sha=createHash('sha256').update(bytes).digest('hex');
   if(expectedSha)assert.equal(sha,expectedSha,'compiler replay input digest');
   assert(fixture.text&&fixture.semantic?.data?.length>0&&fixture.semantic.data.length%5===0);
   for(const mobile of [false,true])for(const scheme of ['light','dark']){
    const profile=mobile?'mobile':'desktop';
    const page=await b.newPage({viewport:{width:mobile?390:1150,height:920},hasTouch:mobile,isMobile:mobile,colorScheme:scheme});
    try{
     const errors=[];page.on('pageerror',err=>errors.push(err.message));
     await page.route('**/tests/semantic-java-compiler-fixture.json',r=>r.fulfill({contentType:'application/json',body:bytes}));
     await page.goto(url+'?language='+language+'&jdk=1');
     const engine=page.locator('[data-code-editor-engine="'+(mobile?'codemirror':'monaco')+'"]');
     const lines=engine.locator(mobile?'.cm-line':'.view-line');
     const stem=language+'-compiler-'+profile+'-'+scheme;
     await engine.locator('.sc-code-class.sc-code-resolved').first().waitFor({timeout:16000});
     if(language==='java'){
      const all=await engine.locator('.sc-code-primitive').allTextContents();
      assert(primitives.every(raw=>all.includes(raw)),JSON.stringify({all,primitives,profile,scheme}));
      for(const known of ['Integer','Boolean','String','PrimitiveColors']){
       const classNodes=await engine.locator('.sc-code-class.sc-code-resolved').allTextContents();
       assert(classNodes.includes(known),known+' class not visible: '+JSON.stringify(classNodes));
      }
      const row=lines.filter({hasText:'Integer.parseInt'}).first();
      const entry=row.locator('.sc-code-primitive').filter({hasText:'int'}).first();
      const wrapper=row.locator('.sc-code-class.sc-code-resolved').filter({hasText:'Integer'}).first();
      assert.equal(await entry.textContent(),'int');assert.equal(await wrapper.textContent(),'Integer');
      const fg=await entry.evaluate(visibleGlyph),classFg=await wrapper.evaluate(visibleGlyph);
      const vars=await engine.locator('.sc-code-palette').evaluate(n=>{
       const s=getComputedStyle(n);return ['bg','line','selection','primitive','class','keyword','type-parameter'].map(k=>s.getPropertyValue('--sc-'+k).trim());
      });
      const [bg,current,selection,primitive,classColor,keyword,param]=vars;
      assert.equal(fg,rgb(primitive));assert.equal(classFg,rgb(classColor));
      assert.equal(new Set([primitive,classColor,keyword,param]).size,4);
      assert(luminance(bg)>.5?luminance(primitive)<.28:luminance(primitive)>.32);
      const array=lines.filter({hasText:'int[] items'}).first();
      assert.deepEqual(await array.locator('.sc-code-primitive').allTextContents(),['int','int']);
      assert.equal(await array.locator('.sc-code-class').count(),0);
      assert.equal(await array.locator('.sc-code-field').filter({hasText:'items'}).count(),1);
      const input=engine.locator(mobile?'.cm-content':'textarea.inputarea');
      await entry.click();
      const active=engine.locator(mobile?'.cm-activeLine':'.view-overlays .current-line').first();
      await active.waitFor({state:'visible'});
      assert.equal(await active.evaluate(n=>getComputedStyle(n).backgroundColor),rgb(current));
      await page.screenshot({path:path.join(evidence,stem+'.png'),animations:'disabled'});
      await input.focus();await page.keyboard.press('Control+a');
      const selected=engine.locator(mobile?'.cm-selectionBackground':'.selected-text').first();
      await selected.waitFor({state:'visible'});
      assert.equal(await selected.evaluate(n=>getComputedStyle(n).backgroundColor),rgb(selection));
      await page.screenshot({path:path.join(evidence,stem+'-selected.png'),animations:'disabled'});
      const ratios=Object.fromEntries([['normal',bg],['current',current],['selected',selection]].map(([kind,colour])=>[kind,Number(Math.min(contrast(fg,colour),contrast(classFg,colour)).toFixed(2))]));
      assert(Object.values(ratios).every(n=>n>=4.5),JSON.stringify(ratios));
      receipts.push({language,profile,scheme,sha,producer:fixture.producer,primitives,foreground:fg,wrapper:classFg,ratios});
     }else{
      const roles=['class','interface','enum','annotation','property','field','constant','static-method','overloaded-operator'];
      for(const role of roles)assert(await engine.locator('.sc-code-'+role+'.sc-code-resolved').count()>0,'Missing K2 role '+role+' '+profile+' '+scheme);
      const resolved=await engine.locator('.sc-code-overloaded-operator.sc-code-resolved').allTextContents();
      assert(resolved.includes('+')&&resolved.includes('-'),JSON.stringify(resolved));
      // The actual K2 response determines semantic ranges. Numeric/string
      // operators in the same source must not pick up those decorations.
      const operators=await lines.evaluateAll(nodes=>nodes.filter(n=>n.textContent.includes('+')||n.textContent.includes('-')).map(n=>({text:n.textContent,overloaded:[...n.querySelectorAll('.sc-code-overloaded-operator.sc-code-resolved')].map(x=>x.textContent)})));
      assert(operators.some(r=>r.text.includes('+')&&r.overloaded.length===0),'must contain an uncolored ordinary addition');
      await page.screenshot({path:path.join(evidence,stem+'.png'),animations:'disabled'});
      receipts.push({language,profile,scheme,sha,producer:fixture.producer,tokens:fixture.semantic.data.length/5,roles,resolved,operators});
     }
     assert.deepEqual(errors,[]);
    }finally{await page.close();}
   }
  }
 }finally{if(b)await b.close();await vite.close();}
 const output={receipts};
 fs.writeFileSync(path.join(evidence,'compiler-types-receipt.json'),JSON.stringify(output,null,2));
 console.log(JSON.stringify({evidence,cases:receipts.length,receipts}));
}
main().catch(error=>{console.error(error);process.exitCode=1;});
