'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const root=path.resolve(__dirname,'..'),red=process.env.SC_COURSE_PICKER_BASELINE==='1';
const item={id:'fixture-item',title:'合成课程',chapter:'第一章',position:0,description:'',kind:'content',body_markdown:'本地正文',body_html:'<p>本地正文</p>',
 asset_id:null,subtitle_asset_id:null,revision:1,content_revision:1,reading_seconds:60,completion_ratio:.9};
const listPath='/api/v1/collections/fixture-collection/items';
const inputs=[
 {block:'video',heading:/上传 WebVTT 字幕/,name:'选择字幕文件',accept:/\.vtt/},
 {block:'document',heading:/上传文档/,name:'选择文档文件',accept:null},
 {block:'attachment',heading:/上传附件/,name:'选择附件文件',accept:/\.txt/},
];
async function scenario(browser,origin,w){
 const ctx=await browser.newContext({viewport:{width:w,height:900},hasTouch:w<768,isMobile:w<768,serviceWorkers:'block'});
 const page=await ctx.newPage();page.setDefaultTimeout(7000);
 let mutations=0;const external=[];
 try{
  await page.route('**/*',route=>{
   const req=route.request(),u=new URL(req.url());
   if(u.origin!==origin){external.push(u.origin);return route.abort();}
   if(!u.pathname.startsWith('/api/'))return route.continue();
   if(req.method()!=='GET'){mutations++;return route.abort();}
   if(u.pathname===listPath)return route.fulfill({json:{items:[item]}});
   return route.fulfill({json:{items:[],encoder_enabled:false}});
  });
  await page.goto(origin+'/tests/course_blocks_mock.html');
  await page.getByRole('button',{name:'编辑',exact:true}).click();
  for(const label of ['添加视频','添加文档','添加附件'])await page.getByRole('button',{name:label,exact:true}).click();
  await page.locator('[data-block-kind="video"] .course-block-subtitle > summary').click();
  assert.equal(await page.getByRole('button',{name:'选择文件',exact:true}).count(),red?3:0);
  const observed=[];
  for(const config of inputs){
   const block=page.locator('[data-block-kind="'+config.block+'"]');
   const locator=block.locator('.course-block-file-field').filter({hasText:config.heading});
   const name=red?'选择文件':config.name;
   const button=locator.getByRole('button',{name,exact:true});await button.waitFor();
   assert(await button.evaluate(e=>{
    const b=e.getBoundingClientRect();return b.width>=44&&b.height>=44&&b.left>=-1&&b.right<=innerWidth+1;
   }));
   const description=await button.evaluate(el=>el.getAttribute('aria-describedby').split(' ').map(x=>document.getElementById(x)?.textContent).join(' '));
   assert.match(description,config.heading);
   const picker=page.waitForEvent('filechooser');
   await button.press('Enter');const chooser=await picker;
   const native=chooser.element();
   assert(await native.evaluate(input=>input.closest('.course-block-card')?.getAttribute('data-block-kind'))===config.block);
   if(config.accept)assert.match(await native.getAttribute('accept')||'',config.accept);
   assert.equal(chooser.isMultiple(),false);
   await chooser.setFiles([]);
   assert(await button.evaluate(el=>document.activeElement===el),'cancel leaves focus on the original picker button');
   observed.push({block:config.block,name,description,oneFile:true,focusRetained:true});
  }
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  assert.equal(mutations,0);
  assert.deepEqual(external,[]);
  console.log(JSON.stringify({w,observed,uploads:mutations,foreign:external.length}));
 }finally{await ctx.close();}
}
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-course-picker-names-vite-'));
 const server=await createServer({configFile:false,root,cacheDir,plugins:[react()],optimizeDeps:{entries:['tests/course_blocks_mock.html']},
 server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[root,fs.realpathSync(path.join(root,'node_modules'))]}}});
 let browser;
 try{await server.listen();browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH});
  const origin='http://127.0.0.1:'+server.httpServer.address().port;
  for(const width of [320,390,1440])await scenario(browser,origin,width);
 }finally{await browser?.close();await server.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
