'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os'),net=require('node:net');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const longSafeFile='src/'+ 'Abcdefghij'.repeat(17)+'/CompileFixture.java';
const original='Unmapped artificial diagnostic\n'+ 'PublicIdentifier'.repeat(23)+'\nsynthetic continuation';
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 assert(Buffer.byteLength(longSafeFile)<=220&&/^[a-z0-9/._$-]+\.java$/i.test(longSafeFile));
 const root=path.resolve(__dirname,'..'),cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-public-diag-layout-'));
 const port=await new Promise((resolve,reject)=>{const probe=net.createServer();probe.on('error',reject);probe.listen(0,'127.0.0.1',()=>{const p=probe.address().port;probe.close(error=>error?reject(error):resolve(p));});});
 const server=await createServer({configFile:false,root,cacheDir,plugins:[react()],optimizeDeps:{entries:['tests/public_diagnostic_layout_fixture.html']},
  server:{host:'127.0.0.1',port,strictPort:true,hmr:false,fs:{allow:[root,fs.realpathSync(path.join(root,'node_modules'))]}}});
 let browser;
 try{
  await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server']});
  const overflows=[];
  for(const width of [320,390,1440]){
   const page=await browser.newPage({viewport:{width,height:820},isMobile:width<500,hasTouch:width<500,serviceWorkers:'block'}),outside=[],errors=[];
   page.on('pageerror',e=>errors.push(e.message));
   try{
    await page.route('**/*',r=>{
     const url=new URL(r.request().url());
     if(url.origin===origin&&r.request().method()==='GET'&&!url.pathname.startsWith('/api/'))return r.continue();
     outside.push(url.pathname);return r.abort();
    });
    await page.goto(origin+'/tests/public_diagnostic_layout_fixture.html');
    const toggle=page.getByRole('button',{name:'错误（2）'});
    assert.equal(await page.getByRole('region',{name:'当前文件',exact:true}).count(),0);
    await toggle.click();
    const panel=page.getByRole('region',{name:'当前文件',exact:true});
    await panel.getByText('缺少分号（;）',{exact:true}).waitFor();
    const translation=panel.getByText("';' expected",{exact:true});await translation.waitFor();
    const row=panel.locator('li').filter({hasText:'Unmapped artificial diagnostic'});
    const msg=row.locator('.java-static-diagnostic-message > span').first();
    assert.equal(await msg.textContent(),original);
    assert.equal(await msg.evaluate(e=>getComputedStyle(e).whiteSpace),'pre-wrap');
    await panel.getByText('1:5',{exact:true}).waitFor();await panel.getByText('2:5',{exact:true}).waitFor();
    assert(await panel.evaluate(e=>e.scrollWidth<=e.clientWidth+1),'static panel is horizontally contained');
    await page.keyboard.press('Escape');await panel.waitFor({state:'detached'});
    const layout={};
    for(const name of ['合成运行结果','合成历史结果']){
     const surface=page.getByRole('region',{name}),list=surface.getByRole('list',{name:'判题诊断'});
     const location=list.locator('code').first();
     assert.equal(await location.textContent(),longSafeFile+':17:29');
     await list.getByText('Main.java:8',{exact:true}).waitFor();
     await list.getByText('此处缺少分号。',{exact:false}).waitFor();
     const geom=await surface.evaluate(e=>({client:e.clientWidth,scroll:e.scrollWidth,document:document.documentElement.scrollWidth,viewport:innerWidth}));
     layout[name]=geom;
     if(geom.scroll>geom.client+1||geom.document>geom.viewport+1)overflows.push({width,name,...geom});
     if(width===1440&&name==='合成运行结果'){
      await location.scrollIntoViewIfNeeded();
      const stroke=await location.evaluate(e=>{
       const t=e.firstChild, make=(i)=>{const r=document.createRange();r.setStart(t,i);r.setEnd(t,i+1);return r.getBoundingClientRect();};
       const a=make(0),b=make(9);return {x1:a.left+1,x2:b.right-1,y:a.top+a.height/2};
      });
      await page.mouse.move(stroke.x1,stroke.y);await page.mouse.down();await page.mouse.move(stroke.x2,stroke.y,{steps:6});await page.mouse.up();
      assert.match(await page.evaluate(()=>getSelection()?.toString()??''),/^src\/Abcd/,'normal user can select existing diagnostic text; host clipboard not used');
     }
    }
    const legacy=page.getByRole('region',{name:'合成旧版样例结果'});
    const legacyList=legacy.getByRole('list',{name:'判题诊断'});
    assert.equal(await legacyList.getByText('有测试样例未通过。',{exact:true}).count(),1,'old wrong-answer summary may lack a diagnostic code');
    assert.equal(await legacyList.getByText('有测试样例的输出不符合要求。',{exact:true}).count(),1,'null legacy code must not expose outdated hidden-test boilerplate');
    assert(!/测试断言|隐藏测试/.test(await legacy.innerText()));
    assert.equal(await legacyList.getByText('Unmapped public compiler explanation',{exact:false}).count(),1);
    assert.equal(await legacyList.getByText('Public.java:3',{exact:true}).count(),1);
    assert.equal(await legacyList.getByText('Unmapped public result explanation',{exact:true}).count(),1);
    const oldCompiler='编译器指出此处有错误；未返回可公开的详细原因。';
    const newCompiler='编译器在此处报告错误，请检查代码。';
    const compileList=page.getByRole('region',{name:'合成旧版编译结果'}).getByRole('list',{name:'判题诊断'});
    assert.equal(await compileList.getByText(newCompiler,{exact:false}).count(),3,'only the exact compiler fallback is made clear');
    assert.equal(await compileList.getByText(oldCompiler,{exact:false}).count(),0);
    assert.equal(await compileList.getByText('Main.java:12:4',{exact:true}).count(),1,'location remains intact');
    assert.equal(await compileList.getByText('A different synthetic compiler explanation.',{exact:true}).count(),1,'other public explanations are unchanged');
    const otherCompile=page.getByRole('region',{name:'合成其他编译诊断'}).getByRole('list',{name:'判题诊断'});
    assert.equal(await otherCompile.getByText(oldCompiler,{exact:true}).count(),1,'different explicit code is not inferred');
    assert.equal(await otherCompile.getByText(oldCompiler+' (synthetic suffix)',{exact:true}).count(),1,'nonexact compiler text is unchanged');
    const otherLegacy=page.getByRole('region',{name:'合成其他旧版结果'}).getByRole('list',{name:'判题诊断'});
    assert.equal(await otherLegacy.getByText(oldCompiler,{exact:true}).count(),2,'legacy diagnostics under another verdict remain untouched');
    assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);
    console.log('public diagnostic layout '+width+' '+JSON.stringify(layout)+'; input intact, safe row/column and static translation/original');
   }finally{await page.close();}
  }
  assert.deepEqual(overflows,[],'public relative locations must fit live and historical surfaces');
 }finally{await browser?.close();await server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
