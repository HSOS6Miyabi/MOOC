'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const origin=process.env.SMARTCOURSE_UI_ORIGIN||'http://localhost:5173';
const screenshotDirectory=process.env.SMARTCOURSE_VISUAL_DIR?path.join(process.env.SMARTCOURSE_VISUAL_DIR,'profile-avatar'):path.resolve(__dirname,'..','..','.playwright-mcp');
let checks=0;

function check(value,message){assert(value,message);checks++;console.log('[check] '+message);}
function json(route,status,value){return route.fulfill({status,contentType:'application/json',body:JSON.stringify(value)});}
async function chooseAvatarFile(page,button,file){
 await page.bringToFront();
 await button.focus();
 await page.waitForFunction(()=>document.hasFocus()&&document.activeElement?.matches('.upload-picker-button:not(:disabled)'));
 const chooser=page.waitForEvent('filechooser');
 await button.press('Enter');
 const native=await chooser;
 assert(await native.element().evaluate(el=>el.matches('.upload-picker input[type=file]')&&el.getAttribute('aria-label')==='选择头像图片'),'native chooser must belong to avatar picker');
 await native.setFiles(file);
}


async function installAppApiMocks(page){
 await page.route('**/api/v1/**',async route=>{
  const pathname=new URL(route.request().url()).pathname;
  if(pathname==='/api/v1/auth/branding')return json(route,200,{});
  if(pathname==='/api/v1/auth/options')return json(route,200,{cas:false,ldap:false,local:true,providers:[]});
  if(pathname==='/api/v1/me')return json(route,200,{user:{id:'ui-qa-student',username:'ui-qa-student',display_name:'界面测试学生',platform_role:'student',permission_codes:[]},maintenance_mode:'off'});
  if(pathname==='/api/v1/classes')return json(route,200,{items:[]});
  if(pathname==='/api/v1/features')return json(route,200,{modules:[]});
  if(pathname==='/api/v1/me/profile')return json(route,200,{id:'ui-qa-student',username:'ui-qa-student',display_name:'界面测试学生',avatar_asset_id:null,email:'',student_no:'',department:'',phone:'',bio:'',platform_role:'student',identity_source:'local'});
  return json(route,200,{});
 });
}

async function verifyProfileShortcut(browser,width,height,expectedVisible){
 const context=await browser.newContext({viewport:{width,height}}),page=await context.newPage();
 page.setDefaultTimeout(20000);
 await installAppApiMocks(page);
 await page.goto(origin+'/',{waitUntil:'domcontentloaded'});
 const shell=page.locator('.shell');await shell.waitFor();
 const shortcut=page.locator('.profile-shortcut:visible[aria-label="打开个人中心"]');
 await shortcut.waitFor();
 check(await shortcut.count()===1,`${width}px profile shortcut is a unique visible button`);
 check(await shortcut.getAttribute('type')==='button',`${width}px profile shortcut is a non-submit button`);
 check((await shortcut.locator('.user-identity .identity-name').innerText())==='界面测试学生',`${width}px profile shortcut contains the current identity`);
 check(await shortcut.evaluate(button=>button.closest('.mobile-topbar')!==null)===expectedVisible,`${width}px profile shortcut appears in the expected header`);
 await context.close();
}

async function verifyLayout(browser,width,height,mobile){
 const context=await browser.newContext({viewport:{width,height}}),page=await context.newPage();
 page.setDefaultTimeout(15000);
 try{
  await page.goto(`${origin}/tests/profile_layout_avatar_mock.html`,{waitUntil:'domcontentloaded'});
  const workspace=page.locator('[data-workspace-probe]');await workspace.waitFor();
  const geometry=await page.evaluate(()=>{
   const workspace=document.querySelector('[data-workspace-probe]'),grid=document.querySelector('[data-chart-grid]');
   const panels=Array.from(document.querySelectorAll('[data-chart-panel]'));
   const rect=element=>{const r=element.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};};
   return {workspace:rect(workspace),panels:panels.map(rect),columns:getComputedStyle(grid).gridTemplateColumns,documentWidth:document.documentElement.scrollWidth,viewportWidth:innerWidth,workspaceMarginLeft:parseFloat(getComputedStyle(workspace).marginLeft)};
  });
  check(geometry.documentWidth<=width+1,`${width}px workspace has no horizontal overflow`);
  if(mobile){
   check(geometry.workspace.left>=-1&&geometry.workspace.right<=width+1,`${width}px mobile workspace fits the viewport`);
   check(geometry.workspaceMarginLeft===0,`${width}px mobile workspace has no desktop sidebar offset`);
   check(geometry.panels[0].left===geometry.panels[1].left&&geometry.panels[1].top>=geometry.panels[0].bottom,`${width}px chart panels use one column without overlap`);
   await page.screenshot({path:path.join(screenshotDirectory,'workspace-layout-mobile.png'),fullPage:true,animations:'disabled'});
  }else{
   check(Math.abs(geometry.workspace.width-(width-244))<=1,`${width}px workspace uses the available width after navigation`);
   check(Math.abs(geometry.workspace.right-width)<=1,`${width}px workspace reaches the viewport edge`);
   check(Math.abs(geometry.panels[0].top-geometry.panels[1].top)<=1,`${width}px chart panel tops align`);
   await page.screenshot({path:path.join(screenshotDirectory,`workspace-layout-${width}.png`),fullPage:true,animations:'disabled'});
  }
  check((await page.locator('.chart-grid>.panel').evaluateAll(elements=>elements.every(el=>getComputedStyle(el).marginTop==='0px'))),`${width}px chart panels have no inherited top margin`);
  console.log('[geometry] '+width+'x'+height+' '+JSON.stringify(geometry));
 }finally{await context.close();}
}

async function verifyAvatarGestures(browser){
 const context=await browser.newContext({viewport:{width:1440,height:960}}),page=await context.newPage();
 page.setDefaultTimeout(20000);
 try{
  await page.goto(`${origin}/tests/profile_layout_avatar_mock.html?editor=1`,{waitUntil:'domcontentloaded'});
  const dialog=page.getByRole('dialog',{name:'裁剪头像',exact:true});await dialog.waitFor();
  const png=await page.evaluate(()=>{
   const canvas=document.createElement('canvas');canvas.width=canvas.height=512;
   const ctx=canvas.getContext('2d');ctx.fillStyle='#126451';ctx.fillRect(0,0,256,512);ctx.fillStyle='#7ddac8';ctx.fillRect(256,0,256,512);
   return canvas.toDataURL('image/png').split(',')[1];
  });
  await dialog.getByLabel('选择头像图片').setInputFiles({name:'gesture.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
  const canvas=dialog.locator('.avatar-crop-stage canvas');await canvas.waitFor();
  const zoom=dialog.locator('.avatar-crop-controls input[type="range"]').first();
  const initial=Number(await zoom.inputValue());
  const box=await canvas.boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
  await page.mouse.wheel(0,-180);
  await page.waitForFunction(()=>Number(document.querySelector('.avatar-crop-controls input[type="range"]')?.value)>1);
  const afterWheel=Number(await zoom.inputValue());
  check(afterWheel>initial,'mouse wheel increases avatar zoom');

  await page.evaluate(element=>{element.setPointerCapture=()=>{};},await canvas.elementHandle());
  const pinched=await page.evaluate(element=>{
   const r=element.getBoundingClientRect(),cx=r.left+r.width/2,cy=r.top+r.height/2;
   const send=(type,id,x)=>element.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerId:id,pointerType:'touch',isPrimary:id===1,button:0,buttons:type==='pointerup'?0:1,clientX:x,clientY:cy}));
   send('pointerdown',1,cx-32);send('pointerdown',2,cx+32);send('pointermove',2,cx+72);send('pointerup',2,cx+72);send('pointerup',1,cx-32);
   return true;
  },await canvas.elementHandle());
  check(pinched,'two touch pointers were dispatched to the crop canvas');
  await page.waitForFunction(()=>Number(document.querySelector('.avatar-crop-controls input[type="range"]')?.value)>1.1);
  const afterPinch=Number(await zoom.inputValue());
  check(afterPinch>afterWheel,'two-finger pinch increases avatar zoom');
  const selector=dialog.getByLabel('选择头像图片');
  check((await selector.getAttribute('accept'))==='image/jpeg,image/png,image/webp,image/avif','avatar native picker keeps exact MIME accept');
  await selector.setInputFiles([]);
  check(Number(await zoom.inputValue())===afterPinch,'cancelling file selection keeps the existing crop');
  await selector.setInputFiles({name:'gesture.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
  await page.waitForFunction(()=>Number(document.querySelector('.avatar-crop-controls input[type="range"]')?.value)===1);
  check(Number(await zoom.inputValue())===1,'reselecting the same image resets crop normally');

 }finally{await context.close();}
}

async function verifyAvatarPickerGeometry(browser,width){
 const context=await browser.newContext({viewport:{width,height:width<=390?844:960}}),page=await context.newPage();
 try{
  await page.goto(origin+'/tests/profile_layout_avatar_mock.html?editor=1',{waitUntil:'domcontentloaded'});
  const dialog=page.getByRole('dialog',{name:'裁剪头像',exact:true});await dialog.waitFor();
  const picker=dialog.locator('.upload-picker'),button=picker.locator('.upload-picker-button');
  const bounds=await button.boundingBox();check(bounds&&bounds.height>=44,width+'px avatar picker target >=44px');
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),width+'px avatar picker no horizontal overflow');
  for(const theme of ['light','dark']){
   await page.evaluate(theme=>{document.documentElement.dataset.themeSurface='workspace';document.documentElement.dataset.theme=theme;},theme);
   await page.screenshot({path:path.join(screenshotDirectory,'avatar-picker-'+theme+'-'+width+'.png'),fullPage:true,animations:'disabled'});
  }
  const corrupt={name:'geometry.png',mimeType:'image/png',buffer:Buffer.from('not a valid synthetic PNG')};
  const error=dialog.getByRole('alert');
  const decoderMessage='无法读取这张图片。请确认文件未损坏，再重新选择。';
  await chooseAvatarFile(page,button,corrupt);
  await error.waitFor();
  assert.equal(await error.textContent(),decoderMessage,width+'px corrupt first selection must show actionable Chinese rather than the browser exception');
  assert(await dialog.getByRole('button',{name:'保存头像',exact:true}).isDisabled());
  assert.equal(await dialog.locator('.avatar-crop-stage canvas').count(),0);
  const png=await page.evaluate(()=>{
   const canvas=document.createElement('canvas');canvas.width=canvas.height=128;
   const ctx=canvas.getContext('2d');ctx.fillStyle='#126451';ctx.fillRect(0,0,128,128);
   return canvas.toDataURL('image/png').split(',')[1];
  });
  const image={name:'geometry.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')};
  await chooseAvatarFile(page,button,image);
  await dialog.locator('.avatar-crop-stage canvas').waitFor();
  for(const name of ['重置裁剪','取消','保存头像']){
   const action=dialog.getByRole('button',{name,exact:true});
   await action.scrollIntoViewIfNeeded();
   const target=await action.evaluate(el=>{const r=el.getBoundingClientRect();return {width:r.width,height:r.height,hit:el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};});
   check(target.width>=44&&target.height>=44&&target.hit,width+'px '+name+' target >=44px and center reachable');
  }
  const zoom=dialog.getByRole('slider').first();await zoom.focus();await page.keyboard.press('ArrowRight');
  const changed=Number(await zoom.inputValue());check(changed>1,width+'px keyboard crop changes zoom');
  await dialog.getByLabel('选择头像图片').setInputFiles([]);
  check(Number(await zoom.inputValue())===changed,width+'px cancelling selection preserves crop');
  await chooseAvatarFile(page,button,{name:'empty.png',mimeType:'image/png',buffer:Buffer.alloc(0)});
  await dialog.getByText('图片不能为空。',{exact:true}).waitFor();
  check(Number(await zoom.inputValue())===changed&&await button.evaluate(el=>document.activeElement===el),width+'px invalid file retains crop and picker focus');
  const crop=dialog.locator('.avatar-crop-stage canvas');
  const pixels=el=>Array.from(el.getContext('2d').getImageData(256,256,1,1).data);
  const before=await crop.evaluate(pixels);
  await chooseAvatarFile(page,button,corrupt);
  await error.getByText(decoderMessage,{exact:true}).waitFor();
  check(await error.getByText('已保留原图片和裁剪设置。',{exact:true}).isVisible(),width+'px corrupt replacement confirms which image is retained');
  check(await error.evaluate(el=>el.getBoundingClientRect().bottom<=document.querySelector('.avatar-crop-stage').getBoundingClientRect().top),width+'px selection error appears above old crop and near its picker');
  const described=await button.getAttribute('aria-describedby');
  check(described?.split(/\s+/).includes(await error.getAttribute('id')),width+'px chooser refers directly to its selection error');
  check(Number(await zoom.inputValue())===changed,width+'px corrupt replacement does not reset the crop controls');
  assert.deepEqual(await crop.evaluate(pixels),before,'corrupt replacement does not change the visible prior image');
  await chooseAvatarFile(page,button,image);
  await error.waitFor({state:'hidden'});
  await page.waitForFunction(()=>document.querySelector('.avatar-crop-controls input[type=range]')?.value==='1');
  check(await button.evaluate(el=>document.activeElement===el),width+'px same-file retry keeps picker focus');
  await zoom.focus();await page.keyboard.press('ArrowRight');await dialog.getByRole('button',{name:'重置裁剪',exact:true}).focus();await page.keyboard.press('Space');
  check(Number(await zoom.inputValue())===1,width+'px keyboard reset restores default crop');
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),width+'px crop geometry no horizontal overflow');
  await page.screenshot({path:path.join(screenshotDirectory,'avatar-crop-'+width+'.png'),fullPage:true,animations:'disabled'});
 }finally{await context.close();}
}

async function main(){
 fs.mkdirSync(screenshotDirectory,{recursive:true});
 const browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
 try{
  await verifyProfileShortcut(browser,1440,900,false);
  await verifyProfileShortcut(browser,393,852,true);
  await verifyLayout(browser,1920,1080,false);
  await verifyLayout(browser,2560,1440,false);
  await verifyLayout(browser,393,852,true);
  await verifyAvatarGestures(browser);
  for(const width of [320,390,1440])await verifyAvatarPickerGeometry(browser,width);
  console.log('[result] '+checks+' checks passed');
 }finally{await browser.close();}
}

main().catch(error=>{console.error(error);process.exitCode=1;});
