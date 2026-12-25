'use strict';
const assert=require('node:assert/strict');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const origin=new URL(process.env.SMARTCOURSE_MFA_LAYOUT_ORIGIN||'http://127.0.0.1:5178');
assert.equal(origin.hostname,'127.0.0.1','fixture requires dedicated loopback Vite');
assert.equal(origin.pathname,'/');
(async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  for(const width of [320,768,1440])for(const recent of [true,false]){
   const ctx=await browser.newContext({viewport:{width,height:900}});
   const page=await ctx.newPage();let writes=0, unexpected=0;
   await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin.origin){unexpected++;return route.abort();}
    if(req.method()!=='GET'){writes++;return route.abort();}
    const mocked={required:false,verified:false,fresh:false,primary_recent:recent,factors:[],recovery_remaining:0,admin_enrollment_token_required:false,enrollment_configured:true,totp_available:true,passkey_available:true};
    if(url.pathname==='/api/v1/me/mfa')return route.fulfill({json:mocked});
    if(url.pathname==='/api/v1/me/mfa/login-passkeys')return route.fulfill({json:{eligible:true,can_change:recent,keys:[]}});
    if(url.pathname.startsWith('/api/')){unexpected++;return route.abort();}
    return route.continue();
   });
   await page.goto(origin.origin+'/tests/mfa_enrollment_layout_mock.html');
   const mfa=page.locator('.mfa-content');
   await mfa.getByText('尚未登记认证方式',{exact:true}).waitFor();
   const later=page.getByRole('heading',{name:'登录通行密钥',exact:true});await later.waitFor();
   const button=mfa.getByRole('button',{name:'添加动态验证码',exact:true});
   if(recent){
    const heading=mfa.getByRole('heading',{name:'登记认证方式',exact:true});
    const label=mfa.locator('label').filter({hasText:'认证方式名称（可选）'});
    await label.waitFor();assert.ok(await button.isEnabled());
    const h=await heading.boundingBox(),l=await label.boundingBox(),b=await button.boundingBox(),n=await later.boundingBox();
    assert.ok(l.y-(h.y+h.height)>=0&&l.y-(h.y+h.height)<=16,'heading-to-label gap');
    assert.ok(n.y-(b.y+b.height)>=20,'next section visual separation');
    assert.ok(b.height>=44,'touch target');
   }else{
    assert.ok(await mfa.getByText('首次登记认证方式需要在登录后的 10 分钟内完成；请重新登录后继续。',{exact:true}).isVisible());
    assert.equal(await button.count(),0);
   }
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'no horizontal overflow');
   assert.equal(writes,0);assert.equal(unexpected,0);await ctx.close();
   console.log('PASS',width,recent?'fresh':'expired');
  }
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
