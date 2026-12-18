// Requires real isolated API, authenticated gateway, analyzers, and two fresh synthetic attempts.
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright'),assert=require('node:assert/strict');
const cases=[
 ['import scipy.optimize as opt\nopt.minim',0,'minimize'],
 ['fun String.courseProbe(): Int = length\nfun main(){ "abc".courseP }',2,'courseProbe'],
 ['import javax.swing.*; class Main { void f(JButton b){ b.addAct;}}',3,'addActionListener']
];
(async()=>{const base=process.env.EDITOR_BASE||'http://127.0.0.1:5218',b=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});
try{for(const [idx,[attempt,cookie]] of JSON.parse(process.env.SC_BROWSER_ROSTER).entries()){
 const touch=!!idx,ctx=await b.newContext({viewport:{width:touch?390:1300,height:touch?844:900},hasTouch:touch,isMobile:touch});await ctx.addCookies([{name:'smartcourse_session',value:cookie,url:base,httpOnly:true}]);const page=await ctx.newPage();
 const seen=[],types=[];page.on('websocket',w=>{if(!w.url().includes('/editor-ws/'))return;w.on('framereceived',m=>{try{const data=JSON.parse(m.payload);types.push([data.type,data.reason||data.role||'',Array.isArray(data.data)?data.data.length:0]);if(data.type==='result'&&Array.isArray(data.data))seen.push(...data.data.map(i=>i.label));}catch{}})});
 await page.goto(base+'/tests/code_editor_mock.html?attempt=1&realId='+attempt);
 for(const [i,[source,left,expected]] of cases.entries()){
  if(i){if(touch&&!await page.locator('dialog').isVisible()){try{await page.locator('.lab-mobile-nav').click({timeout:6000})}catch(e){console.log('navigation DOM',await page.evaluate(()=>({width:innerWidth,state:document.querySelector('.lab-mobile-nav')?.textContent,display:document.querySelector('.lab-mobile-nav')&&getComputedStyle(document.querySelector('.lab-mobile-nav')).display,dialogs:[...document.querySelectorAll('dialog')].map(x=>x.open),roles:[...document.querySelectorAll('[role=alert]')].map(x=>x.textContent)})));throw e;}}await page.getByRole('button',{name:new RegExp('^第 '+(i+1)+' 题，')}).filter({visible:true}).click();}
  const editor=page.locator('[data-code-editor-engine]'),inp=editor.locator(touch?'.cm-content':'textarea.inputarea');await inp.waitFor();assert.equal(await editor.count(),1);
  await inp.focus();await page.keyboard.press('Control+a');await page.keyboard.insertText(source);await page.keyboard.press('Control+End');for(let j=0;j<left;j++)await page.keyboard.press('ArrowLeft');await page.waitForTimeout(400);await page.keyboard.press('Control+Space');
  const item=page.locator(touch?'.cm-tooltip-autocomplete li':'.suggest-widget .monaco-list-row').filter({hasText:expected}).first();
  try{await item.waitFor({timeout:20000})}catch(err){console.log('server packet types only',JSON.stringify(types.slice(-14)),'labels',JSON.stringify(seen.filter(x=>x===expected)),'status',await page.locator('.java-workspace [role=status]').allTextContents());throw err;}assert(seen.includes(expected),'expected a server semantic response: '+expected);await page.keyboard.press('Escape');await inp.blur();
  console.log(touch?'mobile':'desktop',expected,'real gateway + visible semantic popup PASS');
 }
 await ctx.close();if(!idx)await new Promise(r=>setTimeout(r,32000));
}}finally{await b.close()}})().catch(e=>{console.error(e.message);process.exitCode=1});
