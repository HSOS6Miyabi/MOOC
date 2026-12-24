'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const course={id:'fixture-directory-course',name:'唯一合成课程集',kind:'course',published:true,owner_id:'local-teacher',description:''};
const resource={...course,id:'fixture-directory-resource',name:'合成资料集',kind:'resource'};
const item={id:'fixture-chapter',title:'合成章节',chapter:'第一章',type:'document',kind:'content',position:1,revision:1,content_revision:1,body_markdown:'合成正文'};
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const root=path.resolve(__dirname,'..'),deps=fs.realpathSync(path.join(root,'node_modules')),cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-classroom-directory-'));
 const port=await new Promise((resolve,reject)=>{const s=net.createServer();s.on('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});
 const vite=await createServer({configFile:false,root,cacheDir,plugins:[react()],optimizeDeps:{entries:['tests/classroom_items_retry_fixture.html']},server:{host:'127.0.0.1',port,strictPort:true,hmr:false,fs:{allow:[root,deps]}}});
 let browser;
 try{
  await vite.listen();const origin='http://127.0.0.1:'+port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server']});
  for(const [width,status] of [[320,503],[390,403],[1440,503]]){
   const ctx=await browser.newContext({viewport:{width,height:820},isMobile:width<500,hasTouch:width<500,serviceWorkers:'block'}),page=await ctx.newPage(),unexpected=[],errors=[],reads=[];
   let count=0,release;const gate=new Promise(resolve=>release=resolve);
   page.on('pageerror',e=>errors.push(e.message));
   try{
    await page.route('**/*',async r=>{
     const req=r.request(),u=new URL(req.url()),p=u.pathname,cls='/api/v1/classes/class-a',j=json=>r.fulfill({json});
     if(u.origin!==origin||req.method()!=='GET'){unexpected.push(req.method()+p);return r.abort();}
     if(!p.startsWith('/api/'))return r.continue();
     if(p===cls+'/features')return j({modules:[{id:'content',enabled:true}]});
     if(p===cls)return j({id:'class-a',name:'合成课堂',description:'',owner_id:'local-teacher',my_role:'student',archived:false});
     if(p===cls+'/collections'){count++;if(count===1)return r.fulfill({status,json:{error:'合成集合读取失败'}});await gate;return j({items:[course,resource]});}
     if(p==='/api/v1/collections/'+course.id+'/items'){assert.equal(u.search,'?class_id=class-a');reads.push(p);return j({items:[item]});}
     unexpected.push(p);return r.fulfill({status:404,json:{error:'outside fixture'}});
    });
    await page.goto(origin+'/tests/classroom_items_retry_fixture.html');
    await page.getByText('合成集合读取失败',{exact:true}).waitFor();
    assert.equal(await page.getByText('正在读取课程与资料…',{exact:true}).count(),0,'failed collection directory must not remain in loading state');
    assert.equal(await page.getByText('还没有开放的课程或资料。',{exact:true}).count(),0,'failed request is not an empty collection list');
    const retry=page.getByRole('button',{name:'重新读取课程与资料',exact:true});
    assert.equal(count,1);await page.waitForTimeout(300);assert.equal(count,1,'no automatic retry');
    if(status===403){assert.equal(await retry.count(),0,'authorization failure has no retry action');assert.deepEqual(reads,[]);}
    else{
     await retry.focus();await page.keyboard.press('Enter');await page.getByText('正在读取课程与资料…',{exact:true}).waitFor();
     assert.equal(await retry.count(),0,'pending retry is not actionable');await page.keyboard.press('Enter');await page.waitForTimeout(100);assert.equal(count,2);
     release();await page.getByRole('button',{name:/合成章节/}).waitFor();assert.equal(reads.length,1,'one automatic entry after successful collection read');
     assert.equal(await page.locator('html').getAttribute('data-route-callbacks'),'0','automatic entry does not create history');
     await page.getByRole('button',{name:/全部集合/}).click();await page.getByRole('button',{name:/合成资料集.*查看资料集/}).waitFor();assert.equal(reads.length,1);
     const merge=page.getByRole('button',{name:'整合显示课程集',exact:true});
     await merge.waitFor();assert.equal(await merge.getAttribute('aria-pressed'),'false','one course plus a resource enables the option but preserves default cards');
    }
    assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);console.log('PASS',width,status);
   }finally{release();await ctx.close();}
  }
 }finally{await browser?.close();await vite.close();if(path.dirname(cacheDir)===os.tmpdir()&&path.basename(cacheDir).startsWith('sc-classroom-directory-'))fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
