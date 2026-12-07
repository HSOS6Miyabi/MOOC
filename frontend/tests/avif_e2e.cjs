'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.SMARTCOURSE_UI_ORIGIN||process.env.PUBLIC_URL||'http://localhost:5174';
const output=process.env.SMARTCOURSE_VISUAL_DIR||'.local/s3-ui';
async function main(){
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  page.setDefaultTimeout(30000);
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const pause=async route=>{await gate;await route.continue();};
  await page.route('**/browser-capability.js',pause);
  try{
   await page.goto(origin,{waitUntil:'commit'});
   await page.getByRole('heading',{name:'正在加载智慧课程平台',exact:true}).waitFor();
   assert.equal(await page.getByRole('heading',{name:'请升级浏览器',exact:true}).count(),0);
  }finally{release();}
  await page.locator('.landing-hero').waitFor();
  await page.unroute('**/browser-capability.js',pause);
  assert.equal(await page.getByRole('heading',{name:'请升级浏览器'}).count(),0);
  const results=await page.evaluate(async()=>{
   const {compressImage}=await import('/src/lib/mediaCompression.ts');
   const canvas=document.createElement('canvas');
   canvas.width=2800;canvas.height=2600;
   const ctx=canvas.getContext('2d');
   const data=ctx.createImageData(canvas.width,canvas.height);
   let state=0x41a3f012;
   for(let i=0;i<data.data.length;i+=4){
    state^=state<<13;state^=state>>>17;state^=state<<5;
    data.data[i]=state&255;data.data[i+1]=(state>>>8)&255;data.data[i+2]=(state>>>16)&255;data.data[i+3]=255;
   }
   ctx.putImageData(data,0,0);
   const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
   const file=new File([png],'large.png',{type:'image/png'});
   if(file.size<=20*1024*1024)throw Error('Expected PNG over 20 MiB: '+file.size);
   const result=await compressImage(file,10*1024*1024);
   const decoded=await createImageBitmap(result);
   const bytes=new Uint8Array(await result.slice(0,12).arrayBuffer());
   const summary={sourceSize:file.size,size:result.size,type:result.type,name:result.name,width:decoded.width,height:decoded.height,brand:String.fromCharCode(...bytes.slice(4,12))};
   decoded.close();
   canvas.width=canvas.height=0;
   const small=document.createElement('canvas');small.width=64;small.height=64;
   const smallContext=small.getContext('2d');smallContext.fillStyle='#2563eb';smallContext.fillRect(16,16,32,32);
   const original=await new Promise(resolve=>small.toBlob(resolve,'image/png'));
   const transparent=await compressImage(new File([original],'transparent.png',{type:'image/png'}),1024*1024,true);
   const bitmap=await createImageBitmap(transparent);
   smallContext.clearRect(0,0,64,64);smallContext.drawImage(bitmap,0,0);bitmap.close();
   return {...summary,alpha:smallContext.getImageData(0,0,1,1).data[3],opaque:smallContext.getImageData(32,32,1,1).data[3]};
  });
  assert.equal(results.type,'image/avif');
  assert.equal(results.name,'large.avif');
  assert.equal(results.brand,'ftypavif');
  assert.ok(results.sourceSize>20*1024*1024&&results.size<=10*1024*1024);
  assert.ok(results.width>0&&results.height>0);
  assert.equal(results.alpha,0);
  assert.equal(results.opaque,255);
  console.log('Browser AVIF:',JSON.stringify(results));
  for(const viewport of [{width:1280,height:800},{width:390,height:844}]){
   const old=await browser.newPage({viewport});
   let appRequests=0;
   old.on('request',req=>{if(new URL(req.url()).pathname.startsWith('/api/v1/'))appRequests++;});
   await old.addInitScript(()=>{
    const src=Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,'src');
    Object.defineProperty(HTMLImageElement.prototype,'src',{...src,set(value){src.set.call(this,typeof value==='string'&&value.startsWith('data:image/avif;')?'data:image/avif;base64,AAAA':value);}});
   });
   await old.goto(origin);
   await old.getByRole('heading',{name:'请升级浏览器'}).waitFor();
   assert.equal(await old.locator('.landing-hero').count(),0);
   assert.equal(appRequests,0);
   assert.equal(await old.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   fs.mkdirSync(output,{recursive:true});
   await old.screenshot({path:path.join(output,'avif-browser-upgrade-'+viewport.width+'.png')});
   await old.close();
  }
  console.log('AVIF startup detection and responsive upgrade screen passed.');
 }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
