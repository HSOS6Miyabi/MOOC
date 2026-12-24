'use strict';
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const os=require('node:os');
const output=process.env.SMARTCOURSE_EDITOR_ARTIFACT_DIR||process.env.SMARTCOURSE_VISUAL_DIR||'.local/upload-picker';
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-upload-picker-'));
 let server,browser,context;
 try{
  fs.mkdirSync(output,{recursive:true});
  server=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,
   plugins:[react()],optimizeDeps:{noDiscovery:false,entries:['tests/upload_picker_mock.html']},
   server:{host:'127.0.0.1',port:0,strictPort:false}});
  await server.listen();
  const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM,args:['--no-sandbox']});
  context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
  const page=await context.newPage(),unexpected=[],errors=[];
  page.on('pageerror',error=>errors.push(String(error)));
  await page.route('**/*',route=>{if(new URL(route.request().url()).origin!==origin){unexpected.push(route.request().url());return route.abort();}return route.continue();});
  const base=origin+'/tests/upload_picker_mock.html';
 let passed=0;
 const received=async()=>JSON.parse(await page.locator('#received').textContent());
 async function check(name,fn){await fn();passed++;console.log('PASS',name);}
 const file={name:'讲义.pdf',mimeType:'application/pdf',buffer:Buffer.from('synthetic')};
 async function drop(target,n=1,type='Files'){
  return target.evaluate((el,{n,type})=>{
   const dt=new DataTransfer();
   if(type==='Files'){for(let i=0;i<n;i++)dt.items.add(new File(['synthetic'],'droppable-'+i+'.txt',{type:'text/plain'}));}
   else dt.setData('text/plain','ordinary text');
   const e=new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true});
   el.dispatchEvent(e);return e.defaultPrevented;
  },{n,type});
 }
  await page.goto(base);await page.getByRole('heading',{name:'文件上传'}).waitFor();
  const doc=page.getByTestId('document'),video=page.getByTestId('video'),images=page.getByTestId('images'),compact=page.getByTestId('compact');
  await check('native accessible input and reselect same file without stale value',async()=>{
   const input=doc.getByLabel('上传文档',{exact:true});assert.equal(await input.getAttribute('type'),'file');
   await input.setInputFiles(file);await page.waitForFunction(()=>JSON.parse(document.querySelector('#received').textContent).document?.length===1);
   assert.equal(await input.inputValue(),'');await input.setInputFiles(file);await page.waitForFunction(()=>JSON.parse(document.querySelector('#received').textContent).document?.length===2);assert.equal(await input.inputValue(),'');
  });
  await check('empty/cancelled native selection never calls the caller',async()=>{
   const input=doc.getByLabel('上传文档',{exact:true});await input.setInputFiles([]);assert.equal((await received()).document.length,2);assert.equal(await input.inputValue(),'');
  });
  await check('keyboard Enter invokes native chooser',async()=>{
   const b=video.getByRole('button',{name:'选择视频文件'}),input=video.getByLabel('视频文件',{exact:true});
   async function choose(key,file){
    await page.bringToFront();await b.focus();
    await page.waitForFunction(e=>document.hasFocus()&&document.activeElement===e&&!e.disabled,await b.elementHandle());
    assert.equal(await b.evaluate(e=>document.activeElement===e),true);
    const chooser=page.waitForEvent('filechooser');await b.press(key);
    const native=await chooser;assert(await native.element().evaluate((el,expected)=>el===expected,await input.elementHandle()),'keyboard opens the actual video native input');
    await native.setFiles(file);await page.waitForFunction(el=>el.value==='',await input.elementHandle());
   }
   await choose('Enter',{name:'demo.mp4',mimeType:'video/mp4',buffer:Buffer.from('synthetic')});
   await video.getByText(/demo.mp4/).waitFor();
   await choose('Space',{name:'next.webm',mimeType:'video/webm',buffer:Buffer.from('synthetic')});
   await video.getByText(/next.webm/).waitFor();
  });
  await check('same original accept/multiple properties and selected summary',async()=>{
   assert.equal(await video.getByLabel('视频文件',{exact:true}).getAttribute('accept'),'.mp4,.webm,.mov');
   const input=images.getByLabel('本地图片文件');assert.equal(await input.evaluate(e=>e.multiple),true);
   await input.setInputFiles([{name:'a.png',mimeType:'image/png',buffer:Buffer.from('synthetic')},{name:'b.jpg',mimeType:'image/jpeg',buffer:Buffer.from('synthetic')}]);
   await page.waitForFunction(()=>JSON.parse(document.querySelector('#received').textContent).images?.length===2);assert.equal(await input.inputValue(),'');
  });
  await check('single drop works and multiple drop is refused',async()=>{
   assert.equal(await drop(doc.locator('.upload-picker')),true);
   await page.waitForFunction(()=>JSON.parse(document.querySelector('#received').textContent).document?.length===3);
   assert.equal(await drop(doc.locator('.upload-picker'),2),true);await doc.getByRole('alert').waitFor();assert.equal((await received()).document.length,3);
  });
  await check('non-file drag is not intercepted',async()=>assert.equal(await drop(doc.locator('.upload-picker'),0,'text'),false));
  await check('drop=false leaves editor imports unchanged',async()=>{assert.equal(await drop(compact.locator('.upload-picker')),false);assert.equal((await received()).compact,undefined);});
  await check('disabled drag prevents browser default and no caller invocation',async()=>{
   await page.getByRole('button',{name:'切换禁用'}).click();assert.equal(await doc.locator('input').isDisabled(),true);
   assert.equal(await drop(doc.locator('.upload-picker')),true);assert.equal((await received()).document.length,3);
   await page.getByRole('button',{name:'切换禁用'}).click();
  });
  const assertErrorContrast=async()=>{
   const contrast=await doc.getByRole('alert').evaluate(el=>{
    const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d',{willReadFrequently:true});
    function rgba(color){ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data];}
    const layers=[];for(let node=el;node;node=node.parentElement){const color=rgba(getComputedStyle(node).backgroundColor);layers.push(color);if(color[3]===255)break;}
    const bg=layers.reverse().reduce((base,layer)=>layer.slice(0,3).map((v,i)=>v*layer[3]/255+base[i]*(1-layer[3]/255)),[255,255,255]);
    const foreground=rgba(getComputedStyle(el).color),fg=foreground.slice(0,3).map((v,i)=>v*foreground[3]/255+bg[i]*(1-foreground[3]/255));
    function lum(rgb){const linear=rgb.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});return .2126*linear[0]+.7152*linear[1]+.0722*linear[2];}
    const a=lum(fg),b=lum(bg);return {ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05),fg,bg};
   });assert(contrast.ratio>=4.5,'picker error contrast '+JSON.stringify(contrast));
  };
  await check('desktop/mobile layout and focus target sizes',async()=>{
   for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:900});
    await page.evaluate(()=>document.documentElement.scrollTop=0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    for(const b of await page.locator('.upload-picker-button').all()){const box=await b.boundingBox();assert.ok(box&&box.height>=44);}
    await assertErrorContrast();await doc.locator('.upload-picker').hover();await assertErrorContrast();await page.screenshot({path:path.join(output,'upload-picker-light-'+width+'.png'),fullPage:true});
   }
   await page.getByRole('button',{name:'切换主题'}).click();await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
   for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    await assertErrorContrast();await doc.locator('.upload-picker').hover();await assertErrorContrast();await page.screenshot({path:path.join(output,'upload-picker-dark-'+width+'.png'),fullPage:true});
   }
  });
  assert.deepEqual(unexpected,[],'fixture made a non-loopback request');assert.deepEqual(errors,[],'browser runtime errors');
  console.log('RESULT',passed,'/9');
 }finally{await context?.close();await browser?.close();await server?.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
