'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
(async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const context=await browser.newContext({viewport:{width:1440,height:900},httpCredentials:{username:'maintenance',password:'maintenance-integration-test-only'}});
  const page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:18310');
  await page.getByText('服务已连接',{exact:true}).waitFor();
  await page.locator('#backups .record').first().waitFor();
  await page.getByRole('button',{name:'选择此备份'}).first().click();
  assert.equal(await page.getByRole('checkbox',{name:'数据库',exact:true}).isChecked(),true);
  await page.getByRole('checkbox',{name:'数据库',exact:true}).uncheck();
  await page.getByRole('checkbox',{name:'S3 对象',exact:true}).uncheck();
  await page.locator('#confirm').fill('RESTORE');
  assert.equal(await page.locator('#restore-button').isEnabled(),true);
  const output=path.join('tests','.local','backup-restore-validation','maintenance-ui');
  fs.mkdirSync(output,{recursive:true});
  for(const [width,height] of [[1440,900],[390,844]]){
   await page.setViewportSize({width,height});
   const geometry=await page.evaluate(()=>({width:document.documentElement.scrollWidth,viewport:innerWidth}));
   assert(geometry.width<=width+1,JSON.stringify(geometry));
   await page.screenshot({path:path.join(output,'maintenance-'+width+'.jpg'),type:'jpeg',quality:88,fullPage:true});
  }
  const response=page.waitForResponse(r=>r.url().endsWith('/api/jobs')&&r.request().method()==='POST');
  await page.locator('#restore-button').click();
  const result=await (await response).json();
  assert.deepEqual(result.components,['local']);
  await page.locator('#jobs .record').filter({hasText:result.id}).getByText('已完成',{exact:true}).waitFor({timeout:60000});
  assert.deepEqual(errors,[]);
  console.log('PASS maintenance desktop and mobile controls, authenticated selective restore and screenshots');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
