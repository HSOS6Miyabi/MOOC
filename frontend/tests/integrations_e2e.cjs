'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const {createCapture}=require('./visual_capture.cjs');

async function main(){
 const config=JSON.parse(fs.readFileSync(process.env.SMARTCOURSE_UI_CONFIG,'utf8'));
 const capture=createCapture('integrations');
 const browser=await chromium.launch({headless:true});
 try{
  for(const role of ['admin','teacher','student']){
   const context=await browser.newContext({viewport:{width:1440,height:900}});
   await context.addCookies([{name:'smartcourse_session',value:config.users[role].session,url:config.origin,httpOnly:true,sameSite:'Lax'}]);
   const page=await context.newPage();
   await page.goto(config.origin);await page.locator('.shell').waitFor();
   const entry=page.getByRole('button',{name:'外部接入',exact:true});
   if(role==='student'){
    assert.equal(await entry.count(),0);
    const denied=await page.request.get(config.origin+'/api/v1/openapi.json');assert.equal(denied.status(),403);
    await capture(page,'student-navigation');
    await context.close();continue;
   }
   await entry.click();await page.getByRole('heading',{name:'外部接入',exact:true}).waitFor();
   await page.getByLabel('令牌名称').fill('Playwright '+role);
   await capture(page,role+'-desktop');
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   await page.setViewportSize({width:390,height:720});
   await page.evaluate(()=>window.scrollTo(0,0));
   assert.ok(await page.getByRole('button',{name:'创建令牌',exact:true}).evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight),'mobile token creation is visible without scrolling');
   await capture(page,role+'-mobile-create');
   await page.setViewportSize({width:1440,height:900});
   await page.getByRole('button',{name:'创建令牌',exact:true}).click();
   await page.getByRole('heading',{name:'请保存新令牌'}).waitFor();
   const token=await page.getByLabel('令牌',{exact:true}).inputValue();
   assert.match(token,/^sc_[a-f0-9]{64}$/);
   assert.ok(await page.getByRole('button',{name:'创建令牌',exact:true}).isDisabled(),'unsaved token cannot be replaced');
   await page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='刷新')?.disabled);
   await page.evaluate(()=>{const confirm=window.confirm;window.confirm=()=>{window.confirm=confirm;return false;};});
   await page.getByRole('button',{name:'个人资料',exact:true}).click();
   assert.equal(await page.getByLabel('令牌',{exact:true}).inputValue(),token,'canceling navigation retains the issued token');
   assert.equal(await page.locator('.integration-config[open]').count(),0);
   await page.getByText('查看客户端配置示例',{exact:true}).click();
   assert.match(await page.getByLabel('客户端配置示例').inputValue(),/YOUR_TOKEN/);
   await page.getByText('查看客户端配置示例',{exact:true}).click();
   const spec=await page.request.get(config.origin+'/api/v1/openapi.json',{headers:{Authorization:'Bearer '+token}});
   assert.equal(spec.status(),200);
   assert.equal(Boolean((await spec.json()).paths['/admin/users']),role==='admin');
   await page.getByRole('button',{name:'已保存',exact:true}).click();
   assert.equal(await page.getByLabel('令牌',{exact:true}).count(),0);
   await page.setViewportSize({width:390,height:720});
   await page.getByRole('heading',{name:'我的令牌'}).scrollIntoViewIfNeeded();
   await capture(page,role+'-mobile');
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   const row=page.getByRole('row').filter({hasText:'Playwright '+role});
   page.once('dialog',dialog=>dialog.accept());
   await row.getByRole('button',{name:'撤销',exact:true}).click();
   await page.getByText('已撤销接入令牌。',{exact:true}).waitFor();
   assert.equal((await page.request.get(config.origin+'/api/v1/openapi.json',{headers:{Authorization:'Bearer '+token}})).status(),401);
   await context.close();
  }
 }finally{await browser.close();}
 console.log('PASS three-role integration UI and desktop/mobile screenshots');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
