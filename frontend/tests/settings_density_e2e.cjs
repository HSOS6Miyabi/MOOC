'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const schema=JSON.parse(fs.readFileSync(path.join(__dirname,'../../backend/src/runtime_settings.json'),'utf8'));
const runtime={fields:schema.map(row=>({...row,value:row.kind==='secret'?null:row.default??'',source:'default',configured:false})),public_url:'https://synthetic.example.test'};
const storage={providers:[],default_provider_id:null,local_asset_count:0,local_logical_bytes:0,local_stored_bytes:0,local_recycled_bytes:0,history:[]};

async function geometry(locator){
 const rect=await locator.boundingBox();
 return {top:Math.round(rect.y),bottom:Math.round(rect.y+rect.height),height:Math.round(rect.height),width:Math.round(rect.width)};
}
const named=(scope,role,name)=>scope.getByRole(role,{name,exact:true});
const label=(scope,name)=>scope.getByLabel(name,{exact:true});
const overflow=page=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
const identityNames=['CAS 单点登录','独立 CAS 认证源','LDAP 目录认证','OAuth 2.0 / OIDC / SAML / 独立 LDAP','登录按钮外观','资料同步','资料补全'];

async function category(page,label,title,index){
 const select=named(page,'combobox',label);
 if(await select.isVisible())await select.selectOption({index});
 else{
  const tab=named(page,'tab',title);
  await (await tab.isVisible()?tab:named(page,'button',title)).click();
 }
}
async function subnav(page,group){
 const select=named(page,'combobox',group);
 const tabs=named(page,'tablist',group+'选项卡');
 const chips=named(page,'group',group);
 if(await select.isVisible())return {type:'select',...(await geometry(select)),controlCount:1,optionCount:await select.locator('option').count()};
 const active=await tabs.isVisible()?tabs:chips;
 return {type:await tabs.isVisible()?'tabs':'chips',...(await geometry(active)),controlCount:await active.locator('button').count()};
}
async function install(page,origin){
 let providers=[],federation=[];
 const calls=[];
 await page.route('**/*',async route=>{
  const req=route.request(),u=new URL(req.url()),method=req.method();
  if(u.origin!==origin){await route.abort();return;}
  if(!u.pathname.startsWith('/api/v1/'))return route.continue();
  const name=u.pathname.replace('/api/v1','');
  const done=(body,status=200)=>route.fulfill({status,json:body});
  if(name==='/admin/runtime-settings'&&method==='GET')return done(runtime);
  if(name==='/admin/identity-providers'&&method==='GET')return done({items:federation});
  if(name==='/admin/identity-providers'&&method==='POST'){
   const data=req.postDataJSON();
   assert.equal(data.protocol,'oauth2');
   assert.equal(data.settings.authorization_endpoint,'https://identity.example.test/authorize');
   assert.equal(data.settings.client_secret,'fixture-only');
   assert.equal(data.settings.student_no_field,'username');
   calls.push('federation-create');
   federation=[{id:'synthetic-oauth',protocol:data.protocol,label:data.label,enabled:false,settings:{client_secret_configured:true,student_no_field:data.settings.student_no_field},callback_url:origin+'/synthetic-callback'}];
   return done({ok:true},201);
  }
  if(name==='/admin/storage'&&method==='GET')return done({...storage,providers});
  if(name==='/admin/storage'&&method==='POST'){
   const data=req.postDataJSON();
   assert.equal(data.endpoint,'https://storage.example.test');
   assert.equal(data.bucket,'synthetic');
   assert.equal(data.secret_key,'fixture-only');
   calls.push('storage-create');
   providers=[{id:'synthetic-s3',name:data.name,endpoint:data.endpoint,bucket:data.bucket,region:data.region,key_prefix:data.key_prefix,path_style:data.path_style,credentials_configured:true,session_token_configured:false,direct_upload:false,direct_download:false,student_direct_download:false,asset_count:0,logical_bytes:0,stored_bytes:0,recycled_bytes:0}];
   return done({ok:true},201);
  }
  throw new Error('Unexpected synthetic API request: '+method+' '+name);
 });
 return calls;
}
async function audit(browser,origin,width){
 const page=await browser.newPage({viewport:{width,height:width<=390?720:900}});
 page.setDefaultTimeout(10000);
 const calls=await install(page,origin);
 const errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 try{
  const url=origin+'/tests/settings_density_mock.html';
  await page.goto(url);
  const cas=label(page,'CAS 服务地址');await cas.waitFor();
  const identity=await subnav(page,'身份认证分类');
  const firstIdentityEditor=await geometry(cas);
  const casDraft='https://cas.example.test';
  await cas.fill(casDraft);
  await category(page,'身份认证分类',identityNames[2],2);
  await page.locator('#runtime-LDAP_URL').waitFor();
  await category(page,'身份认证分类',identityNames[0],0);
  assert.equal(await cas.inputValue(),casDraft,'Draft survives subsection switch');
  await named(page,'button','取消修改').click();
  await category(page,'身份认证分类',identityNames[3],3);
  await named(page,'button','添加认证源').press('Enter');
  const oauth=named(page,'dialog','添加认证源');await oauth.waitFor();
  await label(oauth,'认证协议').selectOption('oauth2');
  const oauthSave=named(oauth,'button','保存认证源');
  const oauthFooter=await geometry(oauthSave);
  const oauthFields=await oauth.locator('input, select').count();
  const oauthCanScroll=await oauth.locator('.federation-editor-fields').evaluate(e=>e.scrollHeight>e.clientHeight);
  await label(oauth,'认证源名称').fill('合成 OAuth');
  await label(oauth,'授权端点').fill('https://identity.example.test/authorize');
  await label(oauth,'令牌端点').fill('https://identity.example.test/token');
  await label(oauth,'用户信息端点').fill('https://identity.example.test/userinfo');
  await label(oauth,'客户端 ID').fill('fixture-client');
  await label(oauth,'客户端密钥').fill('fixture-only');
  assert.equal(await label(oauth,'学号或工号属性').inputValue(),'');
  await label(oauth,'学号或工号属性').fill('username');
  await oauthSave.press('Enter');
  await page.getByText('认证源已保存。请测试连接后启用。',{exact:true}).waitFor();
  await named(page.getByRole('region',{name:'认证源列表'}),'button','编辑').click();
  const existing=named(page,'dialog','编辑认证源');await existing.waitFor();
  assert.equal(await label(existing,'学号或工号属性').inputValue(),'username');
  await named(existing,'button','取消').click();
  await category(page,'运行配置分类','站点与品牌',1);
  await page.locator('#runtime-SITE_NAME').waitFor();
  const branding=await subnav(page,'站点与品牌分类');
  await category(page,'站点与品牌分类','登录页面',4);
  await page.locator('#runtime-SITE_LOGIN_TITLE').waitFor();
  const runtimeOverflow=await overflow(page);

  await page.goto(url+'?panel=storage');
  await named(page,'button','添加 S3 存储').press('Enter');
  const s3=named(page,'dialog','添加 S3 存储提供商');await s3.waitFor();
  const save=named(s3,'button','保存提供商');
  const storageFooter=await geometry(save);
  const storageFields=await s3.locator('input, select').count();
  const storageCanScroll=await s3.evaluate(e=>e.scrollHeight>e.clientHeight);
  await label(s3,'显示名称').fill('合成存储');
  await label(s3,'S3 服务地址').fill('https://storage.example.test');
  await label(s3,'Bucket').fill('synthetic');
  await label(s3,'Access Key ID').fill('fixture-access-id');
  await label(s3,'Secret Access Key').fill('fixture-only');
  await save.press('Enter');
  await page.getByText('存储提供商已保存。',{exact:true}).waitFor();
  assert.deepEqual(calls,['federation-create','storage-create']);
  assert.deepEqual(errors,[]);
  return {width,height:page.viewportSize().height,identity,firstIdentityEditor,branding,runtimeOverflow,oauthFooter,oauthFields,oauthCanScroll,storageFooter,storageFields,storageCanScroll,storageOverflow:await overflow(page)};
 }finally{await page.close();}
}
async function main(){
 const {createServer}=await import('vite');
 const server=await createServer({root:path.resolve(__dirname,'..'),server:{host:'127.0.0.1',port:0,strictPort:true}});
 let browser;
 try{
  await server.listen();
  const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});
  const rows=[];
  for(const width of [1440,390,320]){const row=await audit(browser,origin,width);rows.push(row);console.log(JSON.stringify(row));}
  assert(rows.every(r=>r.runtimeOverflow<=1&&r.storageOverflow<=1),'Runtime settings and storage do not overflow the entire viewport');
  assert(rows.every(r=>r.oauthFooter.bottom<=r.height),'OAuth save footer remains reachable without scrolling');
  if(process.argv.includes('--assert-density'))assert(rows.filter(r=>r.width<=390).every(r=>[r.identity,r.branding].every(x=>x.type==='select'&&x.height<=52&&x.optionCount===7)),'Mobile nested settings show a single compact chooser without removing any category');
  console.log('PASS synthetic Runtime/OAuth/storage at desktop and both mobile widths.');
 }finally{await browser?.close();await server.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
