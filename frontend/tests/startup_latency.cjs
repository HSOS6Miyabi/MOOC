'use strict';
// A deterministic same-origin production-build fixture. Only anonymous synthetic
// API data and loopback files are used. Set SMARTCOURSE_PLAYWRIGHT_PACKAGE and
// SMARTCOURSE_CHROMIUM_EXECUTABLE when Playwright isn't installed locally.
const fs=require('node:fs'), path=require('node:path'), http=require('node:http'), zlib=require('node:zlib');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const assert=require('node:assert/strict');
const [dist,iterations='5',route='/login']=process.argv.slice(2);
if(!['/login','/'].includes(route))throw Error('expected /login or /');
if(!dist)throw Error('usage: node startup_latency.cjs <dist> [samples]');
const root=path.resolve(dist);
if(!Number.isSafeInteger(Number(iterations))||Number(iterations)<1)throw Error('samples must be a positive integer');
const strictRun=process.env.SMARTCOURSE_ASSERT_STARTUP==='1';
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'};
const cache=new Map();
const server=http.createServer((req,res)=>{
 const p=new URL(req.url,'http://localhost').pathname;
 const endpoint=p.startsWith('/api/v1/'), html=['/login','/'].includes(p);
 const file=path.resolve(root,'.'+(html?'/index.html':p));
 if(!file.startsWith(root+path.sep)){res.writeHead(403).end();return;}
 if(endpoint){const body=p.endsWith('/me')?{error:'unauthenticated'}:p.endsWith('/options')?{local:true,ldap:false,cas:false,providers:[]}:{};
 res.writeHead(p.endsWith('/me')?401:200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(body));return;}
 if(!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404).end();return;}
 if(!cache.has(file))cache.set(file,zlib.gzipSync(fs.readFileSync(file)));
 const data=cache.get(file);
 res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream','Content-Encoding':'gzip','Content-Length':data.length,
 'Cache-Control':p.startsWith('/assets/')?'public,max-age=31536000,immutable':'no-cache'}).end(data);
});
(async()=>{await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
 let browser;
 try{
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  const origin='http://127.0.0.1:'+server.address().port, metrics=[];
  if(strictRun&&route==='/login'){
   // An existing reverse proxy may provision a strict same-origin script policy.
   const ctx=await browser.newContext(),p=await ctx.newPage(),seen=[];
   p.on('request',r=>seen.push(new URL(r.url()).pathname));
   await p.route(origin+'/login',async r=>{
    const response=await r.fetch();
    await r.fulfill({response,headers:{...response.headers(),'content-security-policy':"script-src 'self'"}});
   });
   await p.goto(origin+'/login');await p.locator('input[type=password]').first().waitFor({state:'visible'});
   assert.equal(seen.filter(path=>path==='/browser-capability.js').length,1);
   await ctx.close();
   const old=await browser.newContext(),q=await old.newPage(),requests=[];
   q.on('request',r=>requests.push(new URL(r.url()).pathname));
   await q.addInitScript(()=>{const NativeImage=Image;window.Image=class extends NativeImage{
    set src(value){if(value.startsWith('data:image/avif;'))queueMicrotask(()=>this.dispatchEvent(new Event('error')));else super.src=value;}
   }});
   await q.goto(origin+'/login');await q.locator('.browser-startup[data-stage=error]').waitFor();
   assert.match(await q.locator('#startup-message').textContent(),/AVIF/);
   assert.equal(requests.filter(path=>path.startsWith('/api/')).length,0);
   await old.close();
  }
  for(let i=0;i<Number(iterations);i++){
   const ctx=await browser.newContext(), page=await ctx.newPage(), cdp=await ctx.newCDPSession(page);
   await cdp.send('Network.enable');
   await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:90,downloadThroughput:512*1024,uploadThroughput:256*1024});
   const selector=route==='/login'?'input[type="password"]:not(:disabled)':'main h1:not(#startup-title)';
   await page.addInitScript(sel=>{
    const ready=()=>{const el=document.querySelector(sel);
     if(el&&!el.closest('.browser-startup')&&el.getClientRects().length){
      window.__benchReady=performance.now(); obs.disconnect();
     }
    };
    const obs=new MutationObserver(ready);
    obs.observe(document,{childList:true,subtree:true,attributes:true});
   },selector);
   const errors=[]; page.on('pageerror',e=>errors.push(e.message));
   for(const phase of ['cold','warm']){
    await page.goto(origin+route,{waitUntil:'commit'});
    await page.waitForFunction(()=>typeof window.__benchReady==='number',{},{timeout:30000}); assert.deepEqual(errors,[]);
    const m=await page.evaluate(()=>{const r=performance.getEntriesByType('resource'),n=performance.getEntriesByType('navigation')[0];return {ms:Math.round(window.__benchReady),htmlTTFB:Math.round(n.responseStart),assets:r.filter(e=>e.name.includes('/assets/')).map(e=>({file:e.name.split('/').pop(),transfer:e.transferSize,decoded:e.decodedBodySize})),requests:r.length, api:r.filter(e=>e.name.includes('/api/v1/')).map(e=>new URL(e.name).pathname)};});
    if(strictRun&&route==='/login'){
     assert(!m.assets.some(a=>/Homepage-|ClassDirectory-/.test(a.file)),'Login must not fetch unrelated route chunks');
     if(phase==='cold')assert.equal(m.api.filter(path=>path==='/api/v1/auth/options').length,1);
    }
    metrics.push({phase,...m});
   }await ctx.close();
  }
  const med=a=>a.sort((x,y)=>x-y)[Math.floor(a.length/2)];
  for(const phase of ['cold','warm']){
   const rows=metrics.filter(x=>x.phase===phase);
   console.log(JSON.stringify({route,phase,ms:rows.map(x=>x.ms),medianMs:med(rows.map(x=>x.ms)),medianHtmlTTFB:med(rows.map(x=>x.htmlTTFB)),assets:rows[0].assets,api:rows[0].api,requests:rows[0].requests}));
  }
 }finally{if(browser)await browser.close();await new Promise(ok=>server.close(ok));}
})().catch(e=>{console.error(e);process.exitCode=1});