const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});
 try{
 for(const touch of [false,true]) for(const lang of ['kotlin','python']){
  const page=await browser.newPage({viewport:{width:touch?390:1280,height:850},hasTouch:touch,isMobile:touch});
  try{
   await page.goto((process.env.EDITOR_BASE||'http://127.0.0.1:5217')+'/tests/code_editor_mock.html?lang='+lang);
   const host=page.locator('[data-code-language="'+lang+'"]');const input=host.locator(touch?'.cm-content':'textarea.inputarea');
   await input.focus();await page.keyboard.type(lang==='kotlin'?'printl':'prin',{delay:50});
   const popup=host.locator(touch?'.cm-tooltip-autocomplete':'.suggest-widget.visible');
   const word=lang==='kotlin'?'println':'print';const item=popup.locator(touch?'li[role="option"]':'.monaco-list-row').filter({hasText:new RegExp('^'+word+'$')}).first();
   await item.waitFor({timeout:8000});if(touch)await item.tap();else await page.keyboard.press('Enter');
   await page.waitForFunction(w=>document.querySelector('[data-testid="document-value"]')?.textContent===w,word);
   await page.keyboard.press('Control+a');await page.keyboard.type(lang==='kotlin'?'fun main() { println(1) }':'for i in range(3): print(i)');
   const painted=await host.locator(touch?'.cm-line span':'.view-line span span').evaluateAll(nodes=>new Set(nodes.filter(n=>n.textContent.trim()).map(n=>getComputedStyle(n).color)).size);
   assert(painted>=2,'expected multiple token colors: '+painted);console.log(touch?'mobile':'desktop',lang,'completed + highlighted',painted);
  }finally{await page.close()}
 }
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
