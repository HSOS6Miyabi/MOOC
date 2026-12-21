'use strict';
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),os=require('node:os');
const output=process.env.SMARTCOURSE_EDITOR_ARTIFACT_DIR||'.local/classroom-theme';
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-classroom-theme-'));
 let server,browser;
 const failures=[];
 try{
  fs.mkdirSync(output,{recursive:true});
  server=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,plugins:[react()],optimizeDeps:{entries:['tests/classroom_theme_mock.html']},server:{host:'127.0.0.1',port:0,strictPort:true}});
  await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM,args:['--no-sandbox']});
  for(const theme of ['light','dark'])for(const width of [320,390,1440]){
   const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block',colorScheme:theme});
   const page=await context.newPage(),errors=[],unexpected=[];let mutations=0;
   page.on('pageerror',e=>errors.push(String(e)));
   await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin){unexpected.push(url.origin);return route.abort();}
    if(!url.pathname.startsWith('/api/v1/'))return route.continue();
    if(req.method()!=='GET'){mutations++;return route.abort();}
    let json={items:[]};
    if(url.pathname.endsWith('/features'))json={modules:[{id:'content',enabled:true}]};
    if(url.pathname==='/api/v1/classes/fixture-class')json={id:'fixture-class',name:'合成课堂主题',description:'普通合成页面',archived:false,owner_id:'fixture-owner',owner_name:'示例教师',owner_username:'fixture-owner',my_role:'teacher'};
    if(url.pathname==='/api/v1/classes/fixture-class/collections')json={items:[{id:'fixture-collection',name:'合成课程集',kind:'course',description:'普通共享集合',published:true,owner_id:'fixture-owner',owner_name:'示例教师',owner_username:'fixture-owner'}]};
    return route.fulfill({json});
   });
   try{
    await page.goto(origin+'/tests/classroom_theme_mock.html?theme='+theme);
    const tabs=page.getByRole('tablist',{name:'教学班功能'}),card=page.locator('.classroom-grid .class-card');
    await card.waitFor();await tabs.waitFor();
    const result=await page.evaluate(()=>{
     const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
     const ctx=canvas.getContext('2d',{willReadFrequently:true});
     function rgba(css){ctx.clearRect(0,0,1,1);ctx.fillStyle=css;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].map((v,i)=>i===3?v/255:v);}
     function over(fg,bg){return fg.slice(0,3).map((v,i)=>v*fg[3]+bg[i]*(1-fg[3])).concat(1);}
     function background(e){const layers=[];for(let p=e;p;p=p.parentElement)layers.unshift(rgba(getComputedStyle(p).backgroundColor));
      return layers.reduce((bg,fg)=>over(fg,bg),document.documentElement.dataset.theme==='dark'?[0,0,0,1]:[255,255,255,1]);}
     function luminance(rgb){return rgb.slice(0,3).map(v=>v/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[0.2126,0.7152,0.0722][i],0);}
     return [...document.querySelectorAll('[role=tablist][aria-label="教学班功能"] button, .classroom-owner .identity-name, .classroom-owner .identity-account, .classroom-grid .class-owner .identity-name, .classroom-grid .class-owner .identity-account')].filter(e=>e.getBoundingClientRect().width&&e.getBoundingClientRect().height).map(e=>{
      const bg=background(e),fg=over(rgba(getComputedStyle(e).color),bg),a=luminance(bg),b=luminance(fg);return {label:e.textContent,fg:fg.slice(0,3).map(Math.round),bg:bg.slice(0,3).map(Math.round),ratio:(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05)};
     });
    });
    assert.equal(result.length,7,'three navigation labels and two pairs of owner/account labels');
    if(result.some(r=>r.ratio<4.5))failures.push({theme,width,failed:result.filter(r=>r.ratio<4.5)});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);assert.equal(mutations,0);
    await page.screenshot({path:path.join(output,theme+'-'+width+'.png'),fullPage:true});
    console.log(theme,width,JSON.stringify(result));
   }finally{await context.close();}
  }
  assert.deepEqual(failures,[],'visible tab and owner text WCAG contrast');
 }finally{await browser?.close();await server?.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
