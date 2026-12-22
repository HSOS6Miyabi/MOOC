'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE);
function ratio(a,b){
 const y=c=>c.map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((v,x,i)=>v+[.2126,.7152,.0722][i]*x,0);
 const x=y(a),z=y(b);return (Math.max(x,z)+.05)/(Math.min(x,z)+.05);
}
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const root=path.resolve(__dirname,'..');
 const server=await createServer({configFile:false,root,cacheDir:process.env.LOCAL_NAV_VITE,plugins:[react()],optimizeDeps:{entries:['tests/question-nav-local-probe.html']},server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[root,fs.realpathSync(path.join(root,'node_modules'))]}}});
 let browser,failures=[];
 try{
  await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server','--disable-background-networking','--disable-component-update']});console.log('CHROME='+browser.version());
  for(const [width,mobile,colorScheme,forcedColors] of [[320,true,'light','none'],[320,true,'dark','none'],[390,true,'light','none'],[390,true,'dark','none'],[1440,false,'light','none'],[1440,false,'dark','none'],[320,true,'dark','active'],[1440,false,'dark','active']]){
   const ctx=await browser.newContext({viewport:{width,height:780},isMobile:mobile,hasTouch:mobile,colorScheme,forcedColors,serviceWorkers:'block'});
   const requests=[],errors=[];
   try{
    await ctx.route('**/*',r=>{const q=r.request(),u=new URL(q.url());if(u.origin!==origin||u.pathname.startsWith('/api/')||q.method()!=='GET'){requests.push(u.pathname);return r.abort()}return r.continue()});
    const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));
    await page.goto(origin+'/tests/question-nav-local-probe.html?theme='+colorScheme);
    const n=page.getByRole('navigation',{name:'实验题号导航',exact:true});
    const trigger=n.getByRole('button',{name:/切换题目/});const d=n.getByRole('dialog',{name:'选择实验题目'});
    if(mobile){await trigger.focus();await trigger.press('Enter');await d.waitFor();const headings=await d.locator('section > small').allTextContents();assert.deepEqual(headings,['第 1–10 题','第 11–15 题','第 16 题','第 17 题','第 18 题']);}
    const box=mobile?d:n.locator('.lab-desktop-nav'),tiles=box.getByRole('button',{name:/^第 \d+ 题，/});await tiles.first().waitFor();
    assert.equal(await tiles.count(),18);
    const text=await tiles.evaluateAll(es=>es.map(e=>({name:e.getAttribute('aria-label'),current:e.getAttribute('aria-current')})));
    assert.equal(text[0].current,'step');assert.equal(text[0].name,'第 1 题，已答');assert.equal(text[1].name,'第 2 题，未答');assert.equal(text[17].name,'第 18 题，未答');
    await tiles.first().focus();await page.keyboard.press('Tab');assert(await tiles.nth(1).evaluate(e=>document.activeElement===e));
    const data=await box.evaluate(el=>{
     const C=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
     function pixel(str){C.clearRect(0,0,1,1);C.fillStyle='#000';C.fillStyle=str;C.fillRect(0,0,1,1);return Array.from(C.getImageData(0,0,1,1).data);}
     function bg(e){for(;e;e=e.parentElement){const b=pixel(getComputedStyle(e).backgroundColor);if(b[3]>0)return b.slice(0,3);}return pixel('Canvas').slice(0,3);}
     function read(e){const s=getComputedStyle(e),r=e.getBoundingClientRect();return {w:r.width,h:r.height,color:pixel(s.color).slice(0,3),border:pixel(s.borderTopColor).slice(0,3),outline:pixel(s.outlineColor).slice(0,3),outlineWidth:parseFloat(s.outlineWidth),outlineStyle:s.outlineStyle,outlineOffset:parseFloat(s.outlineOffset),surface:bg(e)};}
     const buttons=[...el.querySelectorAll('.lab-tiles button')],first=buttons[0],second=buttons[1],answered=buttons[3],shell=el.querySelector('.lab-sheet')||el;
     return {current:read(first),focused:read(second),answered:read(answered),shellBg:bg(shell),minW:Math.min(...buttons.map(b=>b.getBoundingClientRect().width)),minH:Math.min(...buttons.map(b=>b.getBoundingClientRect().height)),scroll:document.documentElement.scrollWidth,viewport:innerWidth};
    });
    const m={text:ratio(data.answered.color,data.answered.surface),border:ratio(data.answered.border,data.shellBg),current:ratio(data.current.outline,data.current.surface),focus:ratio(data.focused.outline,data.shellBg)};
    const out={width,mobile,colorScheme,forcedColors,w:data.minW,h:data.minH,metrics:Object.fromEntries(Object.entries(m).map(([k,v])=>[k,Number(v.toFixed(2))])),focusOutline:data.focused.outlineStyle,focusOffset:data.focused.outlineOffset};
    console.log(JSON.stringify(out));
    for(const [name,ok] of Object.entries({target:!mobile||data.minW>=44&&data.minH>=44,text:m.text>=4.5,border:m.border>=3,current:m.current>=3,focus:m.focus>=3&&data.focused.outlineWidth>=2&&data.focused.outlineStyle!=='none',separateCurrent:data.current.outlineOffset<0&&data.focused.outlineOffset>=0,layout:data.scroll<=data.viewport+1}))if(!ok)failures.push([width,colorScheme,forcedColors,name]);
    await page.keyboard.press('Enter');await page.getByLabel('当前题号').getByText('2',{exact:true}).waitFor();
    if(mobile){await d.waitFor({state:'hidden'});await page.waitForFunction(()=>document.activeElement?.classList.contains('lab-mobile-nav'));await trigger.click();await d.waitFor();await d.getByRole('button',{name:'第 18 题，未答',exact:true}).tap();await page.getByLabel('当前题号').getByText('18',{exact:true}).waitFor();}
    assert.deepEqual(requests,[]);assert.deepEqual(errors,[]);
   }finally{await ctx.close();}
  }
  console.log('FAILURES='+JSON.stringify(failures));
  assert.deepEqual(failures,[]);
 }finally{await browser?.close();await server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
