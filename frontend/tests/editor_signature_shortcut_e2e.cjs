'use strict';
const assert=require('node:assert/strict');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const url=process.env.SC_COLOR_FIXTURE_URL||'http://127.0.0.1:5278/tests/semantic_colors_mock.html';
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
 try{
  for(const engine of ['monaco','codemirror'])for(const lang of ['java','kotlin','python']){
   const mobile=engine==='codemirror';
   const page=await browser.newPage({viewport:{width:mobile?390:1150,height:850},isMobile:mobile,hasTouch:mobile});
   try{
    await page.addInitScript(()=>{
     window.signatureShortcuts=[];
     document.addEventListener('keydown',e=>{
      if(e.ctrlKey&&e.key.toLowerCase()==='p')setTimeout(()=>window.signatureShortcuts.push([e.isTrusted,e.defaultPrevented]),0);
     },true);
    });
    await page.goto(url+'?resolved=1&language='+lang);
    const input=page.locator(mobile?'.cm-content':'.monaco-editor textarea.inputarea,.monaco-editor .native-edit-context').first();
    await input.waitFor({state:'attached'});
    await input.focus();
    await page.keyboard.press('Control+p');
    const signature=page.locator(mobile?'.editor-signature-help':'.parameter-hints-widget').getByText('fixtureSignature', {exact:false}).first();
    await signature.waitFor({state:'visible'});
    await page.waitForFunction(()=>window.signatureShortcuts.length===1);
    assert.deepEqual(await page.evaluate(()=>window.signatureShortcuts[0]),[true,true]);
    await page.evaluate(()=>{const input=document.createElement('input');input.id='outside-shortcut';document.body.prepend(input);input.focus();});
    await page.keyboard.press('Control+p');
    await page.waitForFunction(()=>window.signatureShortcuts.length===2);
    assert.deepEqual(await page.evaluate(()=>window.signatureShortcuts[1]),[true,false],'Ctrl+P outside the code input must remain browser-owned');
    console.log('PASS',engine,lang,'Ctrl+P shows signature only inside code');
   }finally{await page.close();}
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
