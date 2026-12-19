'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const evidence=process.env.SMARTCOURSE_AUTHOR_LAYOUT_SCREENSHOTS;
const collectionId='fixture-collection';
const api='/api/v1/collections/'+collectionId;
const item={id:'fixture-item',title:'Week 1: course materials',chapter:'Week 1 / notes',position:2,description:'Short course introduction.',
 kind:'content',body_markdown:'# Example topic\n\nThis is synthetic course content.',body_html:'',revision:1,content_revision:1,reading_seconds:60,completion_ratio:.9};

async function check(page,selector,columns){
 const bounds=await page.locator(selector).evaluate(grid=>Array.from(grid.children).map(el=>{
  const r=el.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,right:r.right,bottom:r.bottom};
 }));
 assert.equal(bounds.length,2,selector+' contains exactly two compared groups');
 const [first,second]=bounds;
 if(columns){
  assert(Math.abs(first.y-second.y)<=2&&second.x-first.right>=10,selector+' groups must align in one row and retain a gap');
 }else{
  assert(Math.abs(first.x-second.x)<=2&&second.y-first.bottom>=10,selector+' groups must stack with spacing');
 }
 return bounds.map(r=>Math.round(r.width));
}
async function shot(page,key){
 if(evidence)await page.screenshot({path:path.join(evidence,key+'.jpg'),type:'jpeg',quality:82,animations:'disabled'});
}
async function noOverflow(page){
 const width=await page.evaluate(()=>[document.documentElement.scrollWidth,innerWidth]);
 assert(width[0]<=width[1]+1,'document has horizontal overflow: '+width);
}

async function run(browser,origin,{width,resource=false,narrow=false,dark=false}){
 const mobile=width<600,split=!mobile&&!narrow;
 const context=await browser.newContext({viewport:{width,height:1050},isMobile:mobile,hasTouch:mobile,deviceScaleFactor:1,serviceWorkers:'block'});
 const page=await context.newPage();
 const errors=[],unexpected=[];
 page.on('pageerror',e=>errors.push(e.message));
 const name=resource?'共享资料：团队示例':'共享课程：实验入门';
 let collection={id:collectionId,name,description:'仅用于视觉验收的合成集合。',owner_id:'fixture-owner',kind:resource?'resource':'course',published:false};
 const patches=[];
 const key=(resource?'resource':'course')+'-'+width+(narrow?'-narrow':'')+(dark?'-dark':'');
 try{
  await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url()),method=request.method();
   if(url.origin!==origin)return route.abort();
   if(!url.pathname.startsWith('/api/'))return route.continue();
   if(method==='GET'&&url.pathname==='/api/v1/collections')return route.fulfill({json:{items:[collection]}});
   if(method==='GET'&&url.pathname===api+'/items')return route.fulfill({json:{items:[item]}});
   if(method==='GET'&&url.pathname===api+'/collaborators')return route.fulfill({json:{items:[{id:'colleague-synthetic',display_name:'协作教师（合成）',username:'teacher.synthetic'}]}});
   if(method==='GET'&&url.pathname==='/api/v1/me')return route.fulfill({json:{user:{id:'fixture-owner',platform_role:'teacher'}}});
   if(method==='PATCH'&&url.pathname===api){const payload=request.postDataJSON();patches.push(payload);collection={...collection,...payload};return route.fulfill({json:collection});}
   unexpected.push(method+' '+url.pathname);return route.fulfill({status:404,json:{error:'Unexpected fixture request'}});
  });
  await page.goto(origin+'/tests/course_blocks_mock.html'+(resource?'?shared':''));
  if(narrow||dark)await page.evaluate(({narrow,dark})=>{
   if(narrow)Object.assign(document.querySelector('.workspace').style,{maxWidth:'550px',marginInline:'auto'});
   if(dark){document.documentElement.dataset.themeSurface='workspace';document.documentElement.dataset.theme='dark';}
  },{narrow,dark});
  if(dark)assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).colorScheme),'dark');
  await page.getByRole('button',{name:'集合设置',exact:true}).click();
  await page.getByText('协作教师（合成）',{exact:true}).waitFor();
  const settings=await check(page,'.collection-settings-grid',split);
  const maintenance=await check(page,'.collection-settings-admin-grid',split);
  await noOverflow(page);
  if(dark)assert(await page.locator('.collection-settings-card .plain-text-field').evaluate(field=>getComputedStyle(field.querySelector('textarea')).backgroundColor===getComputedStyle(field.querySelector('.editor-height-grip')).backgroundColor));
  await shot(page,key+'-settings');
  const intro=page.getByRole('textbox',{name:'集合介绍',exact:true});
  await intro.fill('保留既有保存请求结构');
  await page.getByRole('button',{name:'保存集合设置',exact:true}).click();
  await page.getByText('设置已保存。',{exact:true}).waitFor();
  assert.deepEqual(patches,[{name:resource?'示例资料集':'示例课程集',description:'保留既有保存请求结构',published:false}]);

  await page.getByRole('button',{name:'编辑',exact:true}).click();
  await page.getByRole('heading',{name:resource?'编辑资料':'编辑课程'}).waitFor();
  await page.getByRole('textbox',{name:'标题',exact:true}).focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.getByRole('textbox',{name:resource?'目录路径':'章节',exact:true}).evaluate(e=>e===document.activeElement),true);
  await page.keyboard.press('Tab');
  assert.equal(await page.getByRole('spinbutton',{name:'排序',exact:true}).evaluate(e=>e===document.activeElement),true);
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('.course-author-conditions summary').evaluate(e=>e===document.activeElement),true);
  await page.keyboard.press('Enter');
  await page.getByLabel('简介（可选）').waitFor();
  const meta=await check(page,'.course-author-meta-grid',split);
  await page.getByRole('button',{name:'添加代码',exact:true}).click();
  await page.getByRole('button',{name:'添加文档',exact:true}).click();
  const makeup=await page.locator('.course-composer').evaluate(root=>{
   const area=root.getBoundingClientRect();
   return [...root.querySelectorAll('[data-block-kind="markdown"],[data-block-kind="code"],[data-block-kind="document"]')].map(e=>{
    const b=e.getBoundingClientRect(),inner=e.querySelector('.course-block-body').getBoundingClientRect();
    return {kind:e.dataset.blockKind,blockGap:area.width-b.width,bodyGap:b.width-inner.width,leftDiff:b.left-area.left,top:b.top,bottom:b.bottom};
   });
  });
  assert.deepEqual(makeup.map(x=>x.kind),['markdown','code','document']);
  makeup.forEach((entry,index)=>{
   assert(entry.blockGap<=2&&entry.bodyGap<=2&&Math.abs(entry.leftDiff)<=1,entry.kind+' must be full width');
   if(index)assert(entry.top>=makeup[index-1].bottom,entry.kind+' must remain ordered and use its own row');
  });
  await noOverflow(page);
  await page.locator('.course-author-meta').scrollIntoViewIfNeeded();
  await shot(page,key+'-editor');

  await page.getByRole('button',{name:'退出编辑',exact:true}).click();
  await page.getByRole('button',{name:'返回内容库',exact:true}).click();
  await page.getByRole('button',{name:'创建集合',exact:true}).click();
  const modal=page.getByRole('dialog',{name:'创建共享集合'});
  await modal.waitFor();
  const modalFields=await check(page,'.collection-create-fields',!mobile);
  const widths=await modal.evaluate(dialog=>({
   grid:dialog.querySelector('.collection-create-fields').getBoundingClientRect().width,
   textarea:dialog.querySelector('textarea').getBoundingClientRect().width
  }));
  assert(Math.abs(widths.grid-widths.textarea)<=2,'description takes the whole dialog row');
  await noOverflow(page);
  await shot(page,key+'-create');
  await page.keyboard.press('Escape');
  await modal.waitFor({state:'hidden'});
  assert.deepEqual(errors,[]);
  assert.deepEqual(unexpected,[]);
  console.log('PASS '+key+': '+JSON.stringify({meta,settings,maintenance,modalFields}));
 }finally{await context.close();}
}

(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const scratchRoot=fs.realpathSync(os.tmpdir());
 const cacheDir=fs.mkdtempSync(path.join(scratchRoot,'smartcourse-wide-author-'));
 if(evidence)fs.mkdirSync(evidence,{recursive:true});
 const server=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,plugins:[react()],
  optimizeDeps:{entries:['tests/course_blocks_mock.html']},server:{host:'127.0.0.1',port:0,strictPort:true}});
 let browser;
 try{
  await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM});
  for(const item of [{width:1440},{width:1920,resource:true,dark:true},{width:390},{width:390,resource:true},{width:1440,narrow:true}]){
   await run(browser,origin,item);
  }
 }finally{if(browser)await browser.close();await server.close();const exact=fs.realpathSync(cacheDir);assert(path.dirname(exact)===scratchRoot&&path.basename(exact).startsWith('smartcourse-wide-author-'));fs.rmSync(exact,{recursive:true,force:true});}
})().catch(error=>{console.error(error.stack||error);process.exitCode=1;});
