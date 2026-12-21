'use strict';
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),os=require('node:os');
const output=process.env.SMARTCOURSE_EDITOR_ARTIFACT_DIR||'.local/classroom-member-form';
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-classroom-member-'));
 let server,browser;
 try{
  fs.mkdirSync(output,{recursive:true});
  server=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,plugins:[react()],optimizeDeps:{entries:['tests/classroom_member_form_mock.html']},server:{host:'127.0.0.1',port:0,strictPort:true}});
  await server.listen();
  const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM,args:['--no-sandbox']});
  for(const theme of ['light','dark'])for(const width of [320,390,1440]){
   const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block',colorScheme:theme});
   const page=await context.newPage(),errors=[],unexpected=[];let mutations=0;
   page.on('pageerror',e=>errors.push(String(e)));
   await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin){unexpected.push(url.origin);return route.abort();}
    if(!url.pathname.startsWith('/api/v1/'))return route.continue();
    if(req.method()!=='GET'){mutations++;return route.abort();}
    let json={items:[]};
    if(url.pathname.endsWith('/features'))json={modules:[]};
    if(url.pathname.endsWith('/staff-roles'))json={roles:[],items:[]};
    if(url.pathname==='/api/v1/classes/fixture-class')json={id:'fixture-class',name:'合成教学班',description:'仅供页面验收',archived:false,owner_id:'fixture-owner',my_role:'teacher'};
    return route.fulfill({json});
   });
   try{
    await page.goto(origin+'/tests/classroom_member_form_mock.html?theme='+theme);
    const form=page.locator('.classroom-add-member-form'),input=form.getByRole('textbox',{name:'账号',exact:true}),grip=form.getByRole('button',{name:'调整文本编辑器高度'}),role=form.getByRole('combobox',{name:'成员角色'}),add=form.getByRole('button',{name:'添加',exact:true});
    await form.waitFor();await input.fill('fixture_alpha\nfixture_beta, fixture_gamma');
    assert.equal(await input.inputValue(),'fixture_alpha\nfixture_beta, fixture_gamma');
    const [f,i,g,r,a]=await Promise.all([form,input,grip,role,add].map(x=>x.boundingBox()));
    assert.ok(i.width>=f.width-2&&i.height>=100,'account editor fills available form');
    assert.ok(g.height>=44&&r.height>=44&&a.height>=44,'touch targets');
    assert.ok(Math.abs(r.y+r.height-a.y-a.height)<=2,'role and action align');
    assert.ok(await input.evaluate(e=>getComputedStyle(e).resize==='none'),'one resize affordance');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'no horizontal page overflow');
    await input.focus();await page.keyboard.press('Tab');assert.equal(await grip.evaluate(e=>document.activeElement===e),true);
    await grip.press('ArrowDown');assert.ok((await input.boundingBox()).height>=i.height+25);
    await grip.press('Enter');assert.ok(Math.abs((await input.boundingBox()).height-i.height)<=2);
    await page.keyboard.press('Tab');assert.equal(await role.evaluate(e=>document.activeElement===e),true);
    await role.selectOption('teacher');assert.equal(await role.inputValue(),'teacher');
    await page.keyboard.press('Tab');assert.equal(await add.evaluate(e=>document.activeElement===e),true);
    assert.equal(mutations,0,'fixture never submits');assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
    await input.focus();await form.screenshot({path:path.join(output,theme+'-'+width+'.png')});
    console.log(theme,width,JSON.stringify({form:f.width,account:i.width,height:i.height,grip:g.height,role:r.height,add:a.height,mutations}));
   }catch(e){console.error("fixture errors",errors,unexpected);await page.screenshot({path:path.join(output,theme+"-"+width+"-failed.png"),fullPage:true});throw e;}finally{await context.close();}
  }
 }finally{await browser?.close();await server?.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
