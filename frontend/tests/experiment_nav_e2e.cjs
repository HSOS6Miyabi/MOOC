const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const qs=[{id:'choice',type:'single',prompt:'请选择偶数',options:[{id:'a',text:'2'},{id:'b',text:'3'}]},{id:'short',type:'fill',prompt:'补上答案'},...['python','kotlin','java'].map((language,i)=>({id:'code'+i,type:'java',language,entrypoint:['main.py','MainKt','Main'][i],prompt:['用 Python 计算均值','用 Kotlin 输出和','用 Java 计算平方'][i],starter_files:[{name:['main.py','Main.kt','Main.java'][i],content:['print(1)','fun main() {}','class Main {}'][i]}]})),{id:'later',type:'multiple',prompt:'最后的小题',options:[{id:'a',text:'A'}]},{id:'open',type:'open',prompt:'解释你的方法'}].map(q=>({...q,points:2}));
(async()=>{const b=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});
const out=process.env.EDITOR_ARTIFACT_DIR;if(out)fs.mkdirSync(out,{recursive:true});
try{for(const touch of [false,true]){
 const page=await b.newPage({viewport:{width:touch?390:1280,height:touch?844:900},hasTouch:touch,isMobile:touch});
 const answers={};let v=0;
 const info=()=>({id:'mock-attempt',title:'算法基础 · 混合实验',mode:'lab',status:'working',can_manage:false,version:v,deadline:new Date(Date.now()+3600000).toISOString(),config:{single_session:false,require_fullscreen:false},questions:qs,answers});
 await page.route('**/api/v1/**',r=>{const method=r.request().method(),url=new URL(r.request().url());let data=info();if(url.pathname.endsWith('/answers')&&method==='PATCH'){Object.assign(answers,r.request().postDataJSON().answers);data={version:++v}}return r.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)})});
 await page.goto((process.env.EDITOR_BASE||'http://127.0.0.1:5217')+'/tests/code_editor_mock.html?attempt=1');
 await page.getByText('请选择偶数',{exact:false}).last().waitFor();
 const count=()=>page.locator('.lab-question-list [data-question-id]').count();
 assert.equal(await count(),2);assert.equal(await page.locator('[data-code-editor-engine]').count(),0);
 await page.getByRole('radio').first().check();
 async function select(n){if(touch)await page.getByRole('button',{name:/切换题目/}).click();await page.getByRole('button',{name:new RegExp('^第 '+n+' 题，')}).filter({visible:true}).first().click();}
 for(const n of [3,4,5]){await select(n);const editor=page.locator('[data-code-editor-engine]');await editor.waitFor();assert.equal(await count(),1);assert.equal(await editor.count(),1);const inp=editor.locator(touch?'.cm-content':'textarea.inputarea');await inp.focus();await page.keyboard.press('Control+End');if(n===3){await page.keyboard.type('#kept');await page.keyboard.press('ArrowLeft');await page.keyboard.press('ArrowLeft');}await inp.blur();}
 await select(3);assert((await page.locator(touch?'.cm-content':'.monaco-editor .view-lines').innerText()).includes('#kept'));const resumed=page.locator(touch?'.cm-content':'.monaco-editor textarea.inputarea');await resumed.focus();await page.keyboard.type('X');assert((await page.locator(touch?'.cm-content':'.monaco-editor .view-lines').innerText()).includes('#keXpt'));await resumed.blur();await select(6);assert.equal(await count(),1);await select(2);assert.equal(await count(),2);assert(await page.getByRole('radio').first().isChecked());await select(3);
 const submit=page.locator('.attempt-submit-row');assert.equal(await submit.evaluate(n=>getComputedStyle(n).position),'static');
 if(out){await page.locator('[id="sc-question-2"]').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(out,(touch?'mobile':'desktop')+'-lab.png')});if(touch){await page.getByRole('button',{name:/切换题目/}).click();await page.screenshot({path:path.join(out,'mobile-lab-sheet.png')});}}
 console.log(touch?'mobile':'desktop','grouping, one code editor, independent answers, progress and preserved draft PASS');await page.close();
}}finally{await b.close()}})().catch(e=>{console.error(e);process.exitCode=1});
