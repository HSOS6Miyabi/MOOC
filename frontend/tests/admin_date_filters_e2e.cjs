'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');
const day='2040-06-15',before='2040-06-14T23:59:59.999Z',start=day+'T00:00:00Z',last=day+'T23:59:59.999Z',after='2040-06-16T00:00:00Z';
const job=(id,updated_at,status='completed',kind='document',priority=0)=>({id,kind,status,priority,progress:1,tries:1,created_at:'2040-06-01T00:00:00Z',updated_at,error:null});
const jobs=[job('before',before),job('first',start),job('last',last),job('after',after),job('wrong-status',start,'queued'),job('wrong-kind',start,'completed','video'),job('wrong-priority',start,'completed','document',1)];
const audit=(id,created_at,action='fixture_action')=>({id,created_at,action,actor:'fixture operator',class_id:null,details:{}});
const audits=[audit('audit-before',before),audit('audit-after',after),audit('other-action',start,'unrelated'),...Array.from({length:503},(_,i)=>audit('audit-'+String(i).padStart(3,'0'),i===502?last:start))];
function expected(rows,p,mode){const from=p.get('date_from'),to=p.get('date_to'),lo=from?Date.parse(from+'T00:00:00Z'):-Infinity,hi=to?Date.parse(to+'T00:00:00Z')+86400000:Infinity,search=p.get('search')||'',secondary=p.get('secondary_filter')||'',status=p.get('filter')||'',prio=p.get('priority');
 return rows.filter(row=>{const time=Date.parse(mode==='jobs'?row.updated_at:row.created_at);return time>=lo&&time<hi&&(!search||String(mode==='jobs'?row.id+' '+row.kind:row.action+' '+row.actor).includes(search))&&(mode==='jobs'?(!status||row.status===status)&&(!secondary||row.kind===secondary)&&(prio===null||row.priority===Number(prio)):(!secondary||row.action.includes(secondary)));}).sort((a,b)=>String(a.id).localeCompare(String(b.id)));}
async function scenario(browser,origin,mode,width,output){
 const ctx=await browser.newContext({viewport:{width,height:900},acceptDownloads:true,serviceWorkers:'block'}),page=await ctx.newPage(),requests=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.route('**/api/v1/**',async route=>{const url=new URL(route.request().url()),p=url.searchParams;assert.equal(route.request().method(),'GET','read-only fixture');
   const endpoint=url.pathname.split('/').pop();if(endpoint==='features')return route.fulfill({json:{modules:[]}});
   if(endpoint==='scheduling')return route.fulfill({json:{paused_kinds:[]}});
   if(endpoint==='directory'){requests.push({endpoint,p:Object.fromEntries(p)});return route.fulfill({json:{items:[],total:0}})}
   if(endpoint!=='jobs'&&endpoint!=='audit')return route.fulfill({status:404,json:{error:'unexpected fixture endpoint'}});
   const rows=expected(endpoint==='jobs'?jobs:audits,p,endpoint);requests.push({endpoint,p:Object.fromEntries(p),total:rows.length});
   const pageNo=Number(p.get('page')||1),size=Number(p.get('page_size')||50);
   return route.fulfill({json:{items:rows.slice((pageNo-1)*size,pageNo*size),total:rows.length}});
  });
  await page.goto(origin+'/tests/admin_date_filters_mock.html?mode='+mode);
  const from=page.getByLabel('开始日期（UTC）',{exact:true}),to=page.getByLabel('结束日期（UTC）',{exact:true});
  await from.waitFor();await page.getByRole('navigation',{name:'列表分页'}).waitFor();
  const waitRequest=async(fn,action)=>{const endpoint=mode==='jobs'?'jobs':'audit';const response=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname.endsWith('/'+endpoint)&&fn(u.searchParams);});await action();await response;};
  if(mode==='jobs'){
   await waitRequest(p=>p.get('filter')==='completed',()=>page.getByLabel('筛选',{exact:true}).selectOption('completed'));
   await waitRequest(p=>p.get('secondary_filter')==='document',()=>page.getByLabel('任务类型',{exact:true}).selectOption('document'));
   await waitRequest(p=>p.get('priority')==='0',()=>page.getByLabel('优先级筛选',{exact:true}).selectOption('0'));
  }else{
   await waitRequest(p=>p.get('secondary_filter')==='fixture_action',()=>page.getByLabel('操作标识',{exact:true}).fill('fixture_action'));
  }
  await waitRequest(p=>p.get('date_from')===day&&!p.has('date_to'),()=>from.fill(day));
  await waitRequest(p=>p.get('date_from')===day&&p.get('date_to')===day,()=>to.fill(day));
  const total=mode==='jobs'?2:503;await page.getByRole('navigation',{name:'列表分页'}).getByText(new RegExp(total+' 条')).waitFor();
  const geometry=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,width:innerWidth,fields:[...document.querySelectorAll('input[type=date]')].map(e=>{const b=e.getBoundingClientRect();return {x:b.x,right:b.right,height:b.height};})}));
  assert(geometry.scroll<=width+1&&geometry.fields.length===2&&geometry.fields.every(b=>b.x>=0&&b.right<=width+1&&b.height>=44),JSON.stringify(geometry));
  await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:path.join(output,mode+'-'+width+'.png')});
  if(mode!=='jobs'){
   await waitRequest(p=>p.get('page')==='2',()=>page.getByRole('button',{name:'下一页',exact:true}).click());
   await waitRequest(p=>p.get('page')==='1'&&!p.has('date_to'),()=>to.fill(''));
   await waitRequest(p=>p.get('page')==='1'&&p.get('date_to')===day,()=>to.fill(day));
  }
  if(mode==='audit'){
   const d=page.waitForEvent('download');await page.getByRole('button',{name:'导出全部记录',exact:true}).click();const download=await d;
   const csv=fs.readFileSync(await download.path(),'utf8');assert(csv.includes('audit-000')&&csv.includes('audit-502')&&!csv.includes('audit-before')&&!csv.includes('audit-after'), 'CSV retains exact interval');
   assert(requests.filter(r=>r.p.page_size==='500'&&r.p.date_from===day&&r.p.date_to===day&&r.p.secondary_filter==='fixture_action').length>=2);
  }else if(mode==='scoped'){
   assert.equal(await page.getByRole('button',{name:'导出全部记录'}).count(),0);assert.equal(await page.getByRole('columnheader').count(),3);
  }
  const count=requests.length;await from.fill('2040-06-16');await page.getByText('开始日期不能晚于结束日期',{exact:true}).first().waitFor();
  assert.equal(requests.length,count,'no invalid range request');if(mode!=='scoped')assert(await page.getByRole('button',{name:'导出全部记录',exact:true}).isDisabled());
  if(mode==='scoped'){
   if(width<768)await page.getByLabel('授权管理页面',{exact:true}).selectOption('directory');
   else await page.getByRole('tab',{name:'用户管理',exact:true}).click();
   await page.waitForFunction(()=>!document.querySelector('input[type=date]'));
   assert(!requests.filter(r=>r.endpoint==='directory').some(r=>r.p.date_from||r.p.date_to||r.p.secondary_filter));
  }else{
   await page.getByRole('button',{name:'重置筛选',exact:true}).click();await page.waitForFunction(()=>[...document.querySelectorAll('input[type=date]')].every(e=>!e.value));
  }
  assert.deepEqual(errors,[]);console.log('PASS',mode,width,geometry);
 }finally{await ctx.close();}
}
(async()=>{const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-admin-date-'));const output=process.env.SMARTCOURSE_VISUAL_DIR||cacheDir;fs.mkdirSync(output,{recursive:true});const server=await createServer({configFile:false,root:path.resolve(__dirname,'..'),cacheDir,plugins:[react()],server:{host:'127.0.0.1',port:0,hmr:false}});let browser;
 try{await server.listen();browser=await chromium.launch({headless:true,executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE});const origin='http://127.0.0.1:'+server.httpServer.address().port;for(const width of [1440,390,320])for(const mode of ['jobs','audit','scoped'])await scenario(browser,origin,mode,width,output);}
 finally{await browser?.close();await server.close();}
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
