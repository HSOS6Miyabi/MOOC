const assert=require('node:assert/strict');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const day='2040-06-15',date=day+'T12:00:00Z',good='合成检索',bad='合成故障',empty='合成无命中';
const audit={id:'synthetic-audit',action:'fixture_action',actor:'合成操作人',created_at:date,details:{}};
const job={id:'synthetic-job',kind:'document',status:'completed',priority:0,progress:1,tries:1,created_at:date,updated_at:date};
const login={id:'synthetic-login',username:'合成账号',created_at:date,method:'local',outcome:'failure',status:401};
const alert={id:'synthetic-alert',kind:'server_error',message:'合成告警',occurrences:2,created_at:date,last_seen:date};
const ai={id:'synthetic-ai',feature:'teaching',provider_name:'合成提供方',model:'合成模型',created_at:date,display_status:'failed'};
const modes={
 audit:{path:'/api/v1/admin/audit',row:audit,extra:[['操作标识','fixture_action','secondary_filter','fill']]},
 scoped:{path:'/api/v1/admin/audit',row:audit,extra:[['操作标识','fixture_action','secondary_filter','fill']],live:true},
 jobs:{path:'/api/v1/admin/jobs',row:job,extra:[['筛选','completed','filter'],['任务类型','document','secondary_filter'],['优先级筛选','0','priority']]},
 logins:{path:'/api/v1/admin/security/records/logins',row:login,extra:[['筛选','failure','filter']]},
 alerts:{path:'/api/v1/admin/security/records/alerts',row:alert,extra:[['筛选','unread','filter']]},
 ai:{path:'/api/v1/admin/ai-calls',row:ai,extra:[['状态','failed','status'],['业务类型','teaching','feature']]},
};
async function scenario(browser,origin,mode,width){
 const cfg=modes[mode],mobile=width<600,ctx=await browser.newContext({viewport:{width,height:800},hasTouch:mobile,isMobile:mobile,
  serviceWorkers:'block',timezoneId:'Asia/Shanghai'});
 const page=await ctx.newPage();page.setDefaultTimeout(8000);
 const out=[],writes=[],queries=[];
 try{
  await page.route('**/*',r=>{
   const req=r.request(),url=new URL(req.url());
   if(url.origin!==origin){out.push(url.origin);return r.abort();}
   if(!url.pathname.startsWith('/api/v1/'))return req.method()==='GET'?r.continue():r.abort();
   if(req.method()!=='GET'){writes.push(req.method()+url.pathname);return r.abort();}
   if(url.pathname!==cfg.path)return r.fulfill({json:{items:[],total:0,modules:[],paused_kinds:[]}});
   const p=Object.fromEntries(url.searchParams);queries.push(p);
   if(p.search===bad)return r.fulfill({status:503,json:{error:'合成日志读取失败'}});
   const items=p.search===empty?[]:[cfg.row];
   return r.fulfill({json:{items,total:items.length,unread:items.length,page:1}});
  });
  await page.goto(origin+'/tests/admin_log_filter_ui_mock.html?mode='+mode);
  const search=page.getByLabel('搜索',{exact:true});await search.waitFor();
  const wait=async (predicate,fn)=>{
   const [response]=await Promise.all([page.waitForResponse(v=>new URL(v.url()).pathname===cfg.path&&predicate(Object.fromEntries(new URL(v.url()).searchParams))),fn()]);
   await response.finished();
  };
  await page.getByRole('table').waitFor();
  for(const [label,v,key,method] of cfg.extra) {
   const control=(mode==='logins'||mode==='alerts')&&key==='filter'?page.locator('.admin-filter-fields select').first():page.getByLabel(label,{exact:true});
   await wait(p=>p[key]===v,()=>method==='fill'?control.fill(v):control.selectOption(v));
  }
  if(mode==='ai')await page.getByLabel('时间范围',{exact:true}).selectOption('custom');
  const start=page.getByLabel('开始日期（UTC）',{exact:true}),finish=page.getByLabel('结束日期（UTC）',{exact:true});
  if(mode==='ai')await start.fill(day);else await wait(p=>p.date_from===day&&!p.date_to,()=>start.fill(day));
  await wait(p=>p.date_to===day&&p.date_from===day,()=>finish.fill(day));
  const composite=p=>p.search===good&&p.date_from===day&&p.date_to===day&&cfg.extra.every(([,v,key])=>p[key]===v);
  async function searchFor(v){
   return wait(p=>p.search===v,async()=>{await search.fill(v);if(!cfg.live){const go=page.getByRole('button',{name:'查询',exact:true});await go.press('Enter');}});
  }
  await searchFor(good);assert(queries.some(composite));
  await page.getByRole('table').waitFor();
  const geometry=await page.evaluate(()=>{
   return {viewport:innerWidth,scroll:document.documentElement.scrollWidth,fields:[...document.querySelectorAll('.admin-filter-fields input[type=date]')].map(el=>{const r=el.getBoundingClientRect();return [r.x,r.right,r.height]})};
  });
  assert.equal(geometry.viewport,width);
  assert(geometry.scroll<=width+1&&geometry.fields.length===2&&geometry.fields.every(([x,right,h])=>x>=0&&right<=width+1&&h>=44),JSON.stringify(geometry));
  await searchFor(empty);
  assert.equal(await page.getByText('合成日志读取失败',{exact:true}).count(),0);
  await page.getByText(/暂无符合条件|没有符合条件|没有调用记录|未找到调用记录/).first().waitFor();
  await searchFor(bad);
  await page.getByRole('alert').filter({hasText:'合成日志读取失败'}).first().waitFor();
  const emptyOnError=await page.getByText(/暂无符合条件|没有符合条件|没有调用记录|未找到调用记录/).first().isVisible();
  const reset=page.getByRole('button',{name:cfg.live?'清除筛选':'重置筛选',exact:true});
  await reset.focus();await wait(p=>!p.date_from&&!p.date_to&&!p.search,()=>reset.press('Enter'));
  assert.equal(await search.inputValue(),'');
  await page.getByRole('table').waitFor();
  if(mode!=='ai') {assert.equal(await start.inputValue(),'');assert.equal(await finish.inputValue(),'');}
  else {assert.equal(await start.count(),0);assert.notEqual(await page.getByLabel('时间范围',{exact:true}).inputValue(),'custom');}
  const focus=await page.evaluate(()=>document.activeElement?.matches('.admin-filter-fields input')?'search':document.activeElement?.closest('.admin-filter-actions')?'actions':document.activeElement?.tagName);
  console.log(JSON.stringify({mode,width,geometry,emptyOnError,focus}));
  assert.equal(focus,mode==='ai'?'actions':'search','键盘重置后停在仍可见的筛选控件');
  assert.equal(emptyOnError,false,'错误响应不应同时显示没有命中');
  assert.deepEqual(writes,[]);assert.deepEqual(out,[]);
 }finally{await ctx.close();}
}
(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const root=path.resolve(__dirname,'..'),cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'sc-log-ui-vite-'));
 const server=await createServer({configFile:false,root,cacheDir,plugins:[react()],optimizeDeps:{entries:['tests/admin_log_filter_ui_mock.html']},
  server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[root,fs.realpathSync(path.join(root,'node_modules'))]}}});
 let browser;let failures=0;
 try{
  await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE,
   args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--no-proxy-server']});
  for(const width of [320,390,1440])for(const mode of Object.keys(modes)){
   try{await scenario(browser,origin,mode,width);console.log('PASS',mode,width);}
   catch(e){failures++;console.error('FAIL',mode,width,e.message);}
  }
 }finally{await browser?.close();await server.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
 if(failures)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1;});
