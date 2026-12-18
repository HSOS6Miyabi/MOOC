const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright'),assert=require('node:assert/strict');
function small(i){return {id:'s'+i,type:'fill',points:1,prompt:'小题 '+i}}
const big={id:'essay',type:'open',points:5,prompt:'开放大题'};
const seq=n=>Array.from({length:n},(_,i)=>small(i+1));
const fixtures=[
 [seq(10),[[1,10]]],[seq(11),[[1,10],[11,11]]],[seq(21),[[1,10],[11,20],[21,21]]],
 [[...seq(10),big,small(12),small(13)],[[1,10],[11,11],[12,13]]]
];
(async()=>{const b=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});
try{for(const touch of [false,true])for(const [qs,ranges] of fixtures){
 const page=await b.newPage({viewport:{width:touch?390:1250,height:touch?844:900},hasTouch:touch,isMobile:touch});let answers={},ver=1;
 await page.route('**/api/v1/**',r=>{let data={id:'mock-attempt',title:'小题分页验收',mode:'lab',status:'working',can_manage:false,version:ver,config:{single_session:false},questions:qs,answers};
 if(r.request().method()==='PATCH'){Object.assign(answers,r.request().postDataJSON().answers);data={version:++ver}}return r.fulfill({json:data})});
 await page.goto((process.env.EDITOR_BASE||'http://127.0.0.1:5217')+'/tests/code_editor_mock.html?attempt=1');
 const all=page.locator('.lab-question-list [data-question-id]');await all.first().waitFor();const tiles=touch?page.locator('dialog .lab-tiles button'):page.locator('.lab-desktop-nav .lab-tiles button');
 async function openSheet(){if(!await page.locator('dialog').isVisible())await page.locator('.lab-mobile-nav').click({timeout:5000});await page.locator('dialog[open]').waitFor({timeout:3000});}
 async function go(n){if(touch){await openSheet();assert.equal(await tiles.count(),qs.length);}await tiles.nth(n-1).click();if(touch)assert(!(await page.locator('dialog').isVisible()));}
 for(const [lo,hi] of ranges){await go(hi);const ids=await all.evaluateAll(a=>a.map(n=>n.dataset.questionId));assert.deepEqual(ids,qs.slice(lo-1,hi).map(q=>q.id));assert(ids.length<=10);if(hi>lo){const label=touch?page.getByRole('button',{name:/切换题目/}):page.locator('[data-current-question-range]');assert((await label.textContent()).includes(lo+'–'+hi));}
 const a=page.getByRole('textbox',{name:'第 '+hi+' 题答案'});await a.fill('已答'+hi);await a.blur();}
 await go(ranges[0][1]);assert.equal(await page.getByRole('textbox',{name:'第 '+ranges[0][1]+' 题答案'}).inputValue(),'已答'+ranges[0][1]);
 if(touch)await openSheet();for(const [,hi] of ranges)assert((await tiles.nth(hi-1).getAttribute('aria-label')).includes('已答'));
 assert.equal(await tiles.count(),qs.length);console.log(touch?'mobile':'desktop',qs.length,ranges.map(a=>a.join('-')).join(','),'order/answers/nav PASS');await page.close();
}}finally{await b.close()}})().catch(e=>{console.error(e.message);process.exitCode=1});
