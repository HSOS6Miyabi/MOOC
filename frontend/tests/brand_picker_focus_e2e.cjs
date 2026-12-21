'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5173';
const output=path.join(process.env.SMARTCOURSE_VISUAL_DIR||'.local/ui-visual','brand-picker-focus');
async function main(){
 fs.mkdirSync(output,{recursive:true});
 const browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
 try{for(const width of [320,390,1440])for(const [label,key] of [['站点 Logo','logo'],['浏览器标签页图标','favicon']]){
  // Each independently targeted chooser starts with its own browser page; the original branding suite verifies both combined drafts.
  const page=await browser.newPage({viewport:{width,height:900}});
  page.setDefaultTimeout(45000);
  let mutations=0;
  await page.route('**/api/v1/**',async route=>{const req=route.request();if(req.method()!=='GET')mutations++;return route.fulfill({json:{public_url:'https://example.invalid',fields:[{key:'SITE_LOGO',group:'branding',label:'站点 Logo',kind:'brand_image',value:null,source:'default',help:'合成图片'},{key:'SITE_FAVICON',group:'branding',label:'浏览器标签页图标',kind:'brand_image',value:null,source:'default',help:'合成图片'}]}});});
  // Delay only the final genuine AVIF FileReader, not media conversion or application state.
  await page.addInitScript(()=>{const original=FileReader.prototype.readAsDataURL;FileReader.prototype.readAsDataURL=function(blob){if(blob.type==='image/avif'&&window.__holdBrandRead){window.__brandReadWaiting=true;window.__releaseBrandRead=()=>{window.__brandReadWaiting=false;original.call(this,blob);};return;}return original.call(this,blob);};});
  await page.goto(origin+'/tests/brand_picker_focus_mock.html');
  if(width>760)await page.getByRole('tab',{name:'站点与品牌',exact:true}).click();else await page.getByRole('combobox',{name:'运行配置分类'}).selectOption({label:'站点与品牌'});
  const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=80;c.height=60;const x=c.getContext('2d');x.fillStyle='blue';x.fillRect(0,0,80,60);return c.toDataURL('image/png').split(',')[1];});
  const fixture={name:'fixture.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')};
  const outside=page.getByRole('button',{name:'其他正常控件'});
  {
   const btn=page.getByRole('button',{name:'选择'+label,exact:true}),input=page.getByLabel(label,{exact:true}),preview=page.getByAltText(label+'预览',{exact:true});
   async function choose(file){await btn.waitFor({state:'visible'});await page.waitForFunction(el=>!el.disabled,await btn.elementHandle());await btn.focus();await page.waitForFunction(el=>document.activeElement===el,await btn.elementHandle());assert.equal(await btn.evaluate(b=>document.activeElement===b),true);const fc=page.waitForEvent('filechooser');await btn.press('Enter');await (await fc).setFiles(file);await page.waitForFunction(el=>el.value==='',await input.elementHandle());assert.equal(await input.inputValue(),'');}
   await choose({name:'not-image.txt',mimeType:'text/plain',buffer:Buffer.from('fixture')});await page.getByText('请选择图片文件。',{exact:true}).waitFor();assert.equal(await btn.evaluate(b=>document.activeElement===b),true);
   async function beginRead(){await page.evaluate(()=>{window.__holdBrandRead=true;window.__brandReadWaiting=false;});await choose(fixture);await page.waitForFunction(()=>window.__brandReadWaiting===true);assert.equal(await btn.isDisabled(),true);}
   async function finishRead(){await page.evaluate(()=>{window.__holdBrandRead=false;window.__releaseBrandRead();});await page.waitForFunction(el=>!el.disabled,await btn.elementHandle());await preview.waitFor();assert.match(await preview.getAttribute('src'),/^data:image\/avif;base64,/);}
   await beginRead();await finishRead();assert.equal(await btn.evaluate(b=>document.activeElement===b),true,'completed image read returns picker focus');
   const previous=await preview.getAttribute('src');await page.screenshot({path:path.join(output,`${width}-${key}-selected.png`),animations:'disabled'});
   await choose([]);assert.equal(await preview.getAttribute('src'),previous);assert.equal(await btn.evaluate(b=>document.activeElement===b),true);
   await beginRead();await outside.focus();await finishRead();assert.equal(await outside.evaluate(b=>document.activeElement===b),true,'completion must not disturb another focus');assert.equal(await preview.getAttribute('src'),previous);
   // Even if the other user's focus later blurs to BODY, the old chooser must not reclaim it.
   await beginRead();await outside.focus();await outside.evaluate(b=>b.blur());await finishRead();assert.equal(await page.evaluate(()=>document.activeElement===document.body),true);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);assert.equal(mutations,0);
   console.log('PASS',width,key,'invalid, cancel, AVIF/reselect, focus, no steal, no mutation');
  }await page.close();
 }}finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});