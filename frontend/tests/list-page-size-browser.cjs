'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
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
  "import {AdminList} from '/src/components/AdminTableTools.tsx';",
  "import '/src/style.css';",
  "const name=new URLSearchParams(location.search).get('list');",
  "const rows=Array.from({length:143},(_,i)=>({id:i+1}));",
  "createRoot(document.getElementById('root')).render(name ? <AdminList name={name} label={name} rows={rows} columns={[{id:'id',label:'ID',value:r=>r.id}]} rowKey={r=>String(r.id)} renderRow={r=><td>{r.id}</td>} /> : <AdminCourses/>);",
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
(async()=>{
  const {createServer}=await import(pathToFileURL(path.join(path.dirname(load.resolve('vite/package.json')),'dist/node/index.js')).href);
  const react=load('@vitejs/plugin-react');
  const server=await createServer({configFile:false,root:frontend,plugins:[fixture,(react.default||react)()],optimizeDeps:{entries:[],include:['react','react-dom','react-dom/client','react/jsx-runtime','react/jsx-dev-runtime','lucide-react','hash-wasm','clsx','tailwind-merge']},server:{host:'127.0.0.1',port:0,strictPort:true,hmr:false}});
  let browser;
  try {
    await server.listen();
    browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    for(const width of [1440,390])await browserTest(origin,browser,width);
    const context=await browser.newContext();
    try {
      await context.addInitScript(()=>{Object.defineProperty(window,'localStorage',{get(){throw new DOMException('blocked','SecurityError')}});});
      const page=await context.newPage();
      await page.goto(origin+urlPath+'?list=blocked');
      await choose(page,50);
      assert.equal(await page.locator('tbody tr').count(),50);
      console.log('PASS disabled storage: pagination still changes in this tab');
    }finally{await context.close();}
  }finally{if(browser)await browser.close();await server.close();}
})().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
