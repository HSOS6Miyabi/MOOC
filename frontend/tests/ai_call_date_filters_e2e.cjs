'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const day='2000-06-15',start=day+'T00:00:00Z',last=day+'T23:59:59.999Z';
const call=(id,created_at,feature='assistant',display_status='success')=>({id,created_at,finished_at:created_at,feature,display_status,provider_name:'fixture-ai',model:'fixture-model',elapsed_ms:25,total_tokens:12});
const rows=[call('before','2000-06-14T23:59:59.999Z'),call('after','2000-06-16T00:00:00Z'),call('status',start,'assistant','failed'),call('feature',start,'teaching'),call('recent',new Date(Date.now()-86400000).toISOString()),...Array.from({length:103},(_,i)=>call('history-'+String(i).padStart(3,'0'),i===102?last:start))];
function filtered(p){const custom=p.has('date_from')||p.has('date_to'),lo=custom?Date.parse(p.get('date_from')+'T00:00:00Z'):Date.now()-86400000*Number(p.get('days')||30),hi=custom?Date.parse(p.get('date_to')+'T00:00:00Z')+86400000:Infinity;
 return rows.filter(r=>Date.parse(r.created_at)>=lo&&Date.parse(r.created_at)<hi&&(!p.get('feature')||r.feature===p.get('feature'))&&(!p.get('status')||r.display_status===p.get('status'))&&(!p.get('search')||(r.provider_name+' '+r.model).includes(p.get('search')))).sort((a,b)=>b.created_at.localeCompare(a.created_at)||b.id.localeCompare(a.id));}
async function scenario(browser,origin,width,output){
 const ctx=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'}),page=await ctx.newPage(),requests=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.route('**/api/v1/**',async route=>{const u=new URL(route.request().url());assert.equal(route.request().method(),'GET');
   if(u.pathname.endsWith('/ai-calls')){const p=u.searchParams;requests.push(Object.fromEntries(p));assert(!p.has('date_from')===!p.has('date_to'),'both custom bounds required');const list=filtered(p),pageNo=Number(p.get('page')||1),size=Number(p.get('page_size')||50);return route.fulfill({json:{items:list.slice((pageNo-1)*size,pageNo*size),total:list.length}});}
   if(u.pathname.includes('/ai-calls/')){const item=rows.find(r=>r.id===u.pathname.split('/').pop());return route.fulfill({json:{item,related:[]}});}
   return route.fulfill({status:404,json:{error:'unexpected fixture route'}});
  });
  const request=async(pred,action)=>{try{await Promise.all([page.waitForResponse(x=>{const u=new URL(x.url());return u.pathname.endsWith('/ai-calls')&&pred(u.searchParams);}),action()]);}catch(error){console.error('fixture requests',JSON.stringify(requests),'form controls',await page.locator('.admin-filter-fields label').allTextContents());throw error;}};
  await page.goto(origin+'/tests/ai_call_date_filters_mock.html');
  await page.getByText('共 1 次调用',{exact:true}).waitFor();assert.equal(requests[0].days,'30');
  await request(p=>p.get('feature')==='assistant',()=>page.getByLabel('业务类型',{exact:true}).selectOption('assistant'));
  await request(p=>p.get('status')==='success',()=>page.getByLabel('状态',{exact:true}).selectOption('success'));
  await page.getByLabel('搜索',{exact:true}).fill('fixture-ai');await request(p=>p.get('search')==='fixture-ai',()=>page.getByRole('button',{name:'查询',exact:true}).click());
  const count=requests.length;await page.getByLabel('时间范围',{exact:true}).selectOption('custom');
  const from=page.getByLabel('开始日期（UTC）',{exact:true}),to=page.getByLabel('结束日期（UTC）',{exact:true});
  await page.getByText('请填写开始和结束日期（UTC）',{exact:true}).first().waitFor();await from.fill(day);assert.equal(requests.length,count);
  await request(p=>p.get('date_from')===day&&p.get('date_to')===day&&!p.has('days'),()=>to.fill(day));
  await page.getByText('共 103 次调用',{exact:true}).waitFor();
  const geometry=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,fields:[...document.querySelectorAll('input[type=date]')].map(e=>{const b=e.getBoundingClientRect();return {x:b.x,right:b.right,height:b.height}})}));
  assert(geometry.scroll<=width+1&&geometry.fields.every(b=>b.x>=0&&b.right<=width+1&&b.height>=44),JSON.stringify(geometry));
  await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:path.join(output,'ai-call-dates-'+width+'.png')});
  await page.getByRole('button',{name:'查看详情',exact:true}).first().click();await page.getByRole('dialog',{name:'调用详情'}).waitFor();await page.getByText('history-102',{exact:true}).last().waitFor();await page.getByRole('button',{name:'关闭详情',exact:true}).click();
  await request(p=>p.get('page')==='2',()=>page.getByRole('button',{name:'下一页',exact:true}).click());
  await request(p=>p.get('page')==='1'&&p.get('date_to')==='2000-12-30',()=>to.fill('2000-12-30'));await request(p=>p.get('date_from')==='2000-01-01',()=>from.fill('2000-01-01'));
  const before=requests.length;await to.fill('2000-12-31');await page.getByText('自定义最多365个UTC日',{exact:true}).first().waitFor();assert.equal(requests.length,before);assert(await page.getByRole('button',{name:'查询',exact:true}).isDisabled());
  await to.fill('1999-12-31');await page.getByText('开始日期不能晚于结束日期',{exact:true}).first().waitFor();assert.equal(requests.length,before);
  await request(p=>p.get('days')==='30'&&!p.has('date_from')&&!p.get('status')&&!p.get('search'),()=>page.getByRole('button',{name:'重置筛选',exact:true}).click());await page.getByText('共 1 次调用',{exact:true}).waitFor();
  assert.deepEqual(errors,[]);console.log('PASS AI custom date',width,geometry);
 }finally{await ctx.close();}
}
(async()=>{const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-ai-date-'));const output=process.env.SMARTCOURSE_VISUAL_DIR||cacheDir;fs.mkdirSync(output,{recursive:true});const server=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,plugins:[react()],server:{host:'127.0.0.1',port:0,hmr:false}});let browser;
 try{await server.listen();browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});const origin='http://127.0.0.1:'+server.httpServer.address().port;for(const width of [1440,390,320])await scenario(browser,origin,width,output);}
 finally{await browser?.close();await server.close();}
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
