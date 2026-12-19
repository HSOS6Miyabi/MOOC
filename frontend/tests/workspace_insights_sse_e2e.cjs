'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require(process.env.SMARTCOURSE_PLAYWRIGHT_PACKAGE||'playwright');

const moduleSource=`
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import TaskWorkspace from '/src/screens/TaskWorkspace';
import LearningInsights from '/src/screens/LearningInsights';
import {defaultWorkspacePreferences} from '/src/lib/taskWorkspace';
function Fixture() {
 const [show,setShow]=useState(true),[preferences,setPreferences]=useState(defaultWorkspacePreferences);
 return <><button type="button" onClick={()=>setShow(false)}>离开页面</button>{show&&<>
  <section id="task-fixture"><TaskWorkspace onOpen={()=>{}} preferences={preferences} setPreferences={setPreferences}/></section>
  <section id="insight-fixture"><LearningInsights classId="fixture-class"/></section>
 </>}</>;
}
createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><Fixture/></QueryClientProvider>);
`;
const html=`<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/__workspace_sse_fixture.tsx"></script></html>`;
const event=(kind,data={})=>'event: '+kind+'\ndata: '+JSON.stringify(data)+'\n\n';
const start=Date.parse('2026-12-20T10:00:00Z');
const group={id:'fixture-class',owner_id:'fixture-owner',name:'演示班',my_role:'student',description:'',archived:false,pending_members:0,pending_alerts:0};
const task={id:'job',class_id:group.id,title:'自动提交任务',mode:'homework',published:true,my_role:'student',opens_at:null,closes_at:null,allow_late:false,late_until:null,max_attempts:2,evaluation_started:false,attempt_count:1,pending_grading:0,graded_count:0,submitted_count:0,working_count:1,submitted_students:0,working_deadline:new Date(start+5000).toISOString()};
const profile={id:'synthetic-student',name:'本班学生',student_no:'synthetic',observed_days:2,expected:1,completed:0,completion_pct:0,activity_minutes:4,resources:0,comments:0,submitted:0,last_activity:null,inactive_days:0,graded:0,grade_pct:null,missed:0,topics:[]};

(async()=>{
 const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
 const root=path.resolve(__dirname,'..'),dependencies=fs.realpathSync(path.join(root,'node_modules'));
 const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'smartcourse-workspace-sse-')),modulePath=path.join(root,'tests','__workspace_sse_fixture.tsx');
 const counts={workspace:0,insight:0},connections={workspace:0,insight:0};
 const streams=new Map();
 const holdReady=new Set(['workspace','insight']);
 let committed=false,minutes=4;
 const fixture={name:'workspace-scoped-event-fixture',
  resolveId(id){if(id==='/__workspace_sse_fixture.tsx')return modulePath;},
  load(id){if(id.split('?')[0].replaceAll(path.sep,'/')===modulePath.replaceAll(path.sep,'/'))return moduleSource;},
  configureServer(server){
   server.middlewares.use(async(req,res,next)=>{
    const pathname=new URL(req.url,'http://127.0.0.1').pathname;
    if(pathname==='/__workspace_sse_fixture.html'){
     res.writeHead(200,{'Content-Type':'text/html'});
     res.end(await server.transformIndexHtml(pathname,html));return;
    }
    if(!pathname.startsWith('/api/v1/'))return next();
    const json=(body,code=200)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(body));};
    if(pathname==='/api/v1/workspace/tasks'){
     counts.workspace++;
     return json({server_time:new Date(start).toISOString(),classes:[group],items:[
      committed?{...task,working_count:0,pending_grading:1,submitted_count:1}:task,
     ]});
    }
    if(pathname==='/api/v1/classes/fixture-class/insights'){
     counts.insight++;
     return json({can_manage:false,profiles:[{...profile,activity_minutes:minutes}],alerts:[],trends:[],courses:[],teachers:[],observation_days:7,enabled:true,last_scan_at:null});
    }
    const scope=pathname==='/api/v1/workspace/tasks/events'?'workspace':pathname==='/api/v1/classes/fixture-class/insights/events'?'insight':null;
    if(scope){
     assert.match(req.headers.accept||'',/text\/event-stream/);
     connections[scope]++;streams.set(scope,res);
     res.on('close',()=>{if(streams.get(scope)===res)streams.delete(scope);});
     res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
     res.flushHeaders();
     if(!holdReady.has(scope))res.write(event('ready'));
     return;
    }
    if(pathname==='/api/v1/auth/branding')return json({});
    return json({},404);
   });
  },
 };
 const vite=await createServer({configFile:false,root,cacheDir,plugins:[fixture,react()],
  server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[root,dependencies]}}});
 let browser;
 try{
  await vite.listen();const base='http://127.0.0.1:'+vite.httpServer.address().port;
  browser=await chromium.launch({headless:true,...(process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE?
   {executablePath:process.env.SMARTCOURSE_CHROMIUM_EXECUTABLE}:{})});
  const page=await browser.newPage({viewport:{width:390,height:800},isMobile:true,hasTouch:true});
  const errors=[];page.on('pageerror',err=>errors.push(err.message));
  await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  await page.clock.install({time:new Date(start)});
  await page.goto(base+'/__workspace_sse_fixture.html');
  const workspace=page.locator('#task-fixture'),insight=page.locator('#insight-fixture');
  const deadline=Date.now()+10000;
  while(streams.size!==2&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(streams.size,2);
  assert.deepEqual(counts,{workspace:0,insight:0},'no first read before the subscription is ready');
  // A commit while connections are starting will be in the first snapshot.
  minutes=5;
  holdReady.clear();
  streams.get('workspace').write(event('ready'));streams.get('insight').write(event('ready'));
  await workspace.getByText('作答中',{exact:true}).waitFor();
  await insight.getByText('5.0',{exact:true}).waitFor();
  assert.deepEqual(counts,{workspace:1,insight:1},'the normal handshake produces one initial GET per view');
  await page.clock.runFor(65000);
  await workspace.getByText('等待系统提交',{exact:true}).waitFor();
  assert.deepEqual(counts,{workspace:1,insight:1},'neither finalizing tasks nor the insights idle timer triggers a network read');

  committed=true;
  streams.get('workspace').write(event('refresh'));
  await workspace.getByText('已提交',{exact:true}).waitFor();
  assert.deepEqual(counts,{workspace:2,insight:1},'task commits invalidate workspace only');

  minutes=9;
  streams.get('insight').write(event('refresh'));
  await insight.getByText('9.0',{exact:true}).waitFor();
  assert.deepEqual(counts,{workspace:2,insight:2},'class progress invalidates insights only');

  minutes=11;
  streams.get('insight').destroy();
  await insight.getByText('11.0',{exact:true}).waitFor();
  assert.equal(connections.insight,2,'insights reconnects on actual stream interruption');
  assert.deepEqual(counts,{workspace:2,insight:3},'reconnection catches up exactly once');

  streams.get('workspace').end(event('session'));
  await workspace.getByText('当前会话或访问权限已变更，请重新进入事务中心。',{exact:true}).waitFor();
  assert.equal(await workspace.getByText('自动提交任务',{exact:true}).count(),0,'revoked access clears existing workspace content');
  assert.deepEqual(counts,{workspace:2,insight:3});
  await page.getByRole('button',{name:'离开页面',exact:true}).click();
  const closedBy=Date.now()+5000;
  while(streams.size&&Date.now()<closedBy)await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(streams.size,0,'unmount closes remaining stream');
  assert.deepEqual(errors,[]);
  console.log('PASS Chromium scoped SSE: first ready precedes exactly one initial read per view; 65s quiet, local deadline, commit, class activity, one reconnect catch-up, session clear, unmount');

  holdReady.add('insight');
  const fallback=await browser.newPage({viewport:{width:1440,height:850}});
  fallback.on('pageerror',err=>errors.push(err.message));
  await fallback.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  await fallback.clock.install({time:new Date(start)});
  await fallback.goto(base+'/__workspace_sse_fixture.html');
  await fallback.locator('#task-fixture').getByText('已提交',{exact:true}).waitFor();
  const initialConnect=Date.now()+10000;
  while(!streams.get('insight')&&Date.now()<initialConnect)await new Promise(resolve=>setTimeout(resolve,20));
  assert(streams.get('insight'),'the first insight connection is open, but no ready was sent');
  assert.deepEqual(counts,{workspace:3,insight:3},'insight initial GET is still waiting for ready');
  await fallback.clock.runFor(12001);
  await fallback.locator('#insight-fixture').getByText('11.0',{exact:true}).waitFor();
  assert.deepEqual(counts,{workspace:3,insight:4},'missing ready permits exactly one initial fallback read');
  minutes=13;holdReady.delete('insight');
  await fallback.clock.runFor(400);
  await fallback.locator('#insight-fixture').getByText('13.0',{exact:true}).waitFor();
  await fallback.clock.runFor(65000);
  assert.deepEqual(counts,{workspace:3,insight:5},'late ready reconciles once, then no timer reads');
  await fallback.close();
  assert.deepEqual(errors,[]);
  console.log('PASS Chromium delayed first ready: one fallback read, one reconciliation after reconnect, no polling');
 }finally{for(const stream of streams.values())stream.end();await browser?.close();await vite.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
