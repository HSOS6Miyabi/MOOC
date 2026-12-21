'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const os=require('node:os'),fs=require('node:fs');
const {pathToFileURL} = require('node:url');
const {createRequire} = require('node:module');
const frontend = path.resolve(__dirname, '..');
const load = createRequire(path.join(frontend, 'package.json'));
const {chromium} = require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE || 'playwright');
const urlPath = '/__sc_pagination.html', entryPath = '/__sc_pagination.jsx';
const entryFile = path.join(frontend, entryPath.slice(1)).replaceAll('\\','/');
const entry = [
  "import React from 'react';",
  "import {createRoot} from 'react-dom/client';",
  "import AdminCourses from '/src/screens/AdminCourses.tsx';",
  "import CourseKnowledge from '/src/screens/CourseKnowledge.tsx';",
  "import {AdminList} from '/src/components/AdminTableTools.tsx';",
  "import '/src/style.css';",
  "import '/src/workspace-theme.css';",
  "import {setWorkspaceThemeSurface} from '/src/lib/workspaceTheme.ts';",
  "const name=new URLSearchParams(location.search).get('list');",
  "const knowledge=new URLSearchParams(location.search).get('faq');",
  "if(knowledge)setWorkspaceThemeSurface(true);",
  "const rows=Array.from({length:143},(_,i)=>({id:i+1}));",
  "createRoot(document.getElementById('root')).render(knowledge ? <div className=\"workspace\" style={{margin:0,padding:0}}><CourseKnowledge classId={knowledge} manage onOpenItem={async()=>{}}/></div> : name ? <AdminList name={name} label={name} rows={rows} columns={[{id:'id',label:'ID',value:r=>r.id}]} rowKey={r=>String(r.id)} renderRow={r=><td>{r.id}</td>} /> : <AdminCourses/>);",
].join('\n');
const fixture = {
  name: 'sc-list-pagination-fixture',
  resolveId(id) { if (id === entryPath || id === entryFile) return entryFile; },
  load(id) { if (id === entryFile) return entry; },
  configureServer(server) {server.middlewares.use((req,res,next)=>{
    if(req.url?.split('?',1)[0]!==urlPath)return next();
    const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SmartCourse page size test</title><div id="root"></div><script type="module" src="'+entryPath+'"></script></html>';
    server.transformIndexHtml(urlPath,html).then(body=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(body);},next);
  });},
};
const storageKey = 'smartcourse:list-page-size:admin-courses';
function course(n) {return {id:'sample-'+n,name:'课程样本 '+n,kind:'course',owner:'Fixture',published:true,item_count:0,class_count:0};}
async function mockCourses(page) {
  await page.route('**/api/v1/admin/collections?*',route=>{
    const query=new URL(route.request().url()).searchParams;
    const limit=Number(query.get('page_size')), index=Number(query.get('page'));
    const offset=(index-1)*limit;
    return route.fulfill({json:{total:143,items:Array.from({length:Math.max(0,Math.min(limit,143-offset))},(_,i)=>course(offset+i+1))}});
  });
}
function apiRequest(page,index,limit){
  return page.waitForRequest(r=>{
    const u=new URL(r.url());
    return u.pathname==='/api/v1/admin/collections' && u.searchParams.get('page')===String(index) && u.searchParams.get('page_size')===String(limit);
  });
}
function nav(page){return page.getByRole('navigation',{name:'列表分页'});}
function size(page){return nav(page).getByRole('combobox',{name:'每页条数'});}
async function choose(page,value){await size(page).selectOption(String(value));}
async function browserTest(origin,browser,width){
  const context=await browser.newContext({viewport:{width,height:800},serviceWorkers:'block'});
  try{
    const page=await context.newPage();
    await mockCourses(page); page.setDefaultTimeout(15000);
    await Promise.all([apiRequest(page,1,50),page.goto(origin+urlPath)]);
    await page.getByText('课程样本 1',{exact:true}).waitFor();
    await Promise.all([apiRequest(page,2,50),nav(page).getByRole('button',{name:'下一页'}).click()]);
    await page.getByText('课程样本 51',{exact:true}).waitFor();
    await Promise.all([apiRequest(page,1,20),choose(page,20)]);
    await page.getByText('课程样本 1',{exact:true}).waitFor();
    await page.getByText('1 / 8 页 · 143 条',{exact:true}).waitFor();
    assert.equal(await size(page).inputValue(),'20');
    await Promise.all([apiRequest(page,1,20),page.reload()]);
    await page.getByText('课程样本 20',{exact:true}).waitFor();
    assert.equal(await size(page).inputValue(),'20');
    assert.equal(await page.locator('tbody tr').count(),20);
    const box=await nav(page).boundingBox();
    assert(box && box.x>=0 && box.x+box.width<=width+1,'pagination fits its viewport');
    await page.goto(origin+urlPath+'?list=one');
    await choose(page,100);
    assert.equal(await page.locator('tbody tr').count(),100);
    await page.reload();await size(page).waitFor();
    assert.equal(await size(page).inputValue(),'100');
    await page.goto(origin+urlPath+'?list=two');await size(page).waitFor();
    assert.equal(await size(page).inputValue(),'20');
    await page.evaluate(key=>localStorage.setItem(key,'999999'),storageKey);
    await Promise.all([apiRequest(page,1,50),page.goto(origin+urlPath)]);
    await page.getByText('课程样本 50',{exact:true}).waitFor();
    assert.equal(await size(page).inputValue(),'50');
    console.log('PASS '+width+'px: API first reload, reset, scoped local list, invalid preference');
  }finally{await context.close();}
}
async function faqGeometry(page,width){
 const pager=page.getByRole('navigation',{name:'高频问答分页'});
 const select=pager.getByRole('combobox',{name:'每页条数'});
 await select.waitFor();
 const g=await pager.evaluate(el=>{
  const rect=node=>{const r=node.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};};
  const label=el.querySelector('label'),range=document.createRange();range.selectNode(label.firstChild);
  const text=range.getBoundingClientRect(),input=label.querySelector('select');
  const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d');
  function luminance(color){ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);}
  const bg=luminance(getComputedStyle(el.closest('.panel')).backgroundColor);
  const contrast=node=>{const fg=luminance(getComputedStyle(node).color);return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);};
  return {pager:rect(el),label:rect(label),text:{top:text.top,bottom:text.bottom},select:rect(input),prev:rect(el.querySelector('button')),overflow:document.documentElement.scrollWidth,display:getComputedStyle(label).display,contrast:Math.min(contrast(label),contrast(el.querySelector('span')))};
 });
 assert((g.display==='inline-flex'||g.display==='flex')&&Math.abs((g.text.top+g.text.bottom-g.select.top-g.select.bottom)/2)<3,'page size label and select vertically aligned '+JSON.stringify(g));
 assert(g.select.height>=44&&g.prev.height>=44,'44 px interactive controls');
 assert(g.contrast>=4.5,'actual pager label and page contrast '+g.contrast);
 assert(g.label.left>=-1&&g.label.right<=width+1&&g.overflow<=width+2,'pager and page fit viewport '+JSON.stringify(g));
 return {pager,select};
}
async function faqBrowserTest(origin,browser,width,theme){
 const context=await browser.newContext({viewport:{width,height:900},colorScheme:theme,serviceWorkers:'block'});
 try {
  const page=await context.newPage();await page.addInitScript(theme=>localStorage.setItem('smartcourse.theme.mode',theme),theme);
  const requests=[];
  await page.route('**/api/v1/classes/*/faq?*',route=>{
   const u=new URL(route.request().url()),total=u.pathname.includes('/empty/')?0:121,offset=Number(u.searchParams.get('offset')),limit=Number(u.searchParams.get('limit'));
   requests.push({offset,limit,total});
   return route.fulfill({json:{items:Array.from({length:Math.min(limit,Math.max(0,total-offset))},(_,i)=>({id:'q'+(offset+i),question:'问题样本 '+(offset+i+1),answer:'合成答案',keywords:'',published:true,updated_at:'2026-01-01T00:00:00Z'})),total,published_count:total,has_more:offset+limit<total}});
  });
  await page.goto(origin+urlPath+'?faq=empty');await page.getByText('添加或导入常见问题，审核后发布。',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).colorScheme),theme,'actual workspace theme');
  let g=await faqGeometry(page,width);
  assert(await g.pager.getByRole('button',{name:'上一页'}).isDisabled());assert(await g.pager.getByRole('button',{name:'下一页'}).isDisabled());
  const artifacts=process.env.SMARTCOURSE_EDITOR_ARTIFACT_DIR;
  if(artifacts){fs.mkdirSync(artifacts,{recursive:true});await g.pager.screenshot({path:path.join(artifacts,'faq-empty-'+width+'-'+theme+'.png')});}
  await page.goto(origin+urlPath+'?faq=multi');await page.getByRole('heading',{name:'问题样本 1',exact:true}).waitFor();
  g=await faqGeometry(page,width);
  await g.pager.getByRole('button',{name:'下一页'}).click();await page.getByRole('heading',{name:'问题样本 51',exact:true}).waitFor();
  await g.select.focus();await page.keyboard.press('Home');await page.keyboard.press('Enter');
  await page.getByRole('heading',{name:'问题样本 1',exact:true}).waitFor();await faqGeometry(page,width);
  assert(requests.some(r=>r.offset===50&&r.limit===50&&r.total===121),'unchanged next page request');
  assert(requests.some(r=>r.offset===0&&r.limit!==50&&r.total===121),'keyboard page-size selection resets offset');
  if(artifacts)await g.pager.screenshot({path:path.join(artifacts,'faq-multi-'+width+'-'+theme+'.png')});
  console.log('PASS actual CourseKnowledge FAQ pagination '+width+' '+theme+': empty/multi, aligned label, keyboard and request parity');
 }finally{await context.close();}
}
(async()=>{
  const {createServer}=await import(pathToFileURL(path.join(path.dirname(load.resolve('vite/package.json')),'dist/node/index.js')).href);
  const react=load('@vitejs/plugin-react');
  const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-pagination-'));
  const dependencies=fs.realpathSync(path.join(frontend,'node_modules'));
  const server=await createServer({configFile:false,root:frontend,cacheDir,plugins:[fixture,(react.default||react)()],optimizeDeps:{entries:[],include:['react','react-dom','react-dom/client','react/jsx-runtime','react/jsx-dev-runtime','lucide-react','hash-wasm','clsx','tailwind-merge']},server:{host:'127.0.0.1',port:0,strictPort:true,hmr:false,fs:{allow:[frontend,dependencies]}}});
  let browser;
  try {
    await server.listen();
    browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    for(const width of [1440,390])await browserTest(origin,browser,width);
    for(const width of [1440,390,320])for(const theme of ['light','dark'])await faqBrowserTest(origin,browser,width,theme);
    const context=await browser.newContext();
    try {
      await context.addInitScript(()=>{Object.defineProperty(window,'localStorage',{get(){throw new DOMException('blocked','SecurityError')}});});
      const page=await context.newPage();
      await page.goto(origin+urlPath+'?list=blocked');
      await choose(page,50);
      assert.equal(await page.locator('tbody tr').count(),50);
      console.log('PASS disabled storage: pagination still changes in this tab');
    }finally{await context.close();}
  }finally{if(browser)await browser.close();await server.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
