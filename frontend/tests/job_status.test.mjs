import test from 'node:test';
import assert from 'node:assert/strict';
import {judgeProgress,connectJobEvents,waitForJobEvents,watchJobStatus} from '../src/lib/jobStatus.ts';

const waits=[250,750,1500,3000,6000];
const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
function fixture(t,read=async()=>({status:'completed'}),options={}){
 t.mock.timers.enable({apis:['setTimeout']});
 const values=[],errors=[],signals=[],links=[];
 const stop=watchJobStatus({
  read:signal=>{signals.push(signal);return read(signal);},
  connect:(push,breakLink)=>{
   const link={job:value=>push(JSON.stringify(value)),raw:push,breakLink,closed:0};
   links.push(link);
   return()=>link.closed++;
  },
  onValue:v=>values.push(v),onUnavailable:e=>errors.push(e),
  permanentError:e=>e?.status===418,streamTimeoutMs:15000,readTimeoutMs:5000,...options
 });
 t.after(stop);
 const f={values,errors,signals,links,stop,current:()=>links.at(-1), statuses:()=>values.map(v=>v.status)};
 f.exhaust=async()=>{
  for(const ms of waits){f.current().breakLink();t.mock.timers.tick(ms);await flush();}
  f.current().breakLink();await flush();
 };
 return f;
}

test('healthy SSE can be silent after the first job; elapsed counters are not changes',async t=>{
 const f=fixture(t);
 t.mock.timers.tick(14000);
 f.current().job({status:'running',progress:0,execution_ms:1000});
 t.mock.timers.tick(42000);
 f.current().job({progress:0,status:'running',execution_ms:5000});
 f.current().job({status:'running',progress:.5,execution_ms:7000});
 assert.equal(f.links.length,1);assert.equal(f.signals.length,0);
 f.current().job({status:'completed',result:{done:true}});
 f.current().job({status:'running'});f.current().breakLink();
 t.mock.timers.tick(30000);await flush();
 assert.deepEqual(f.statuses(),['running','running','completed']);
 assert.equal(f.links[0].closed,1);assert.equal(f.signals.length,0);
});

test('invalid handshake reconnects, old events are ignored, and completion needs no GET',async t=>{
 const f=fixture(t);const old=f.current();
 old.raw('{invalid');old.job({status:'unknown'});
 t.mock.timers.tick(15000);
 assert.equal(old.closed,1);
 t.mock.timers.tick(249);assert.equal(f.links.length,1);
 t.mock.timers.tick(1);assert.equal(f.links.length,2);
 old.job({status:'failed'});old.breakLink();
 f.current().job({status:'queued',queue_ms:0});
 f.current().job({status:'completed'});
 assert.deepEqual(f.statuses(),['queued','completed']);
 assert.equal(f.signals.length,0);
});

test('temporary disconnect closes native source and deduplicates refreshed initial snapshot',async t=>{
 const f=fixture(t);const old=f.current();
 old.job({status:'queued',progress:0,queue_ms:2});
 old.breakLink();old.breakLink();
 t.mock.timers.tick(250);
 f.current().job({status:'queued',progress:0,queue_ms:2000});
 old.job({status:'cancelled'});
 f.current().job({status:'running',progress:.5});
 f.current().job({status:'completed',progress:1});
 assert.deepEqual(f.statuses(),['queued','running','completed']);
 assert.deepEqual(f.links.map(l=>l.closed),[1,1]);assert.equal(f.signals.length,0);
});

test('exhausted reconnect budget can discover terminal status by exactly one GET',async t=>{
 const f=fixture(t,async()=>({status:'completed',result:{finished:true}}));
 await f.exhaust();t.mock.timers.tick(60000);await flush();
 assert.equal(f.links.length,6);assert(f.links.every(l=>l.closed===1));
 assert.deepEqual(f.statuses(),['completed']);assert.equal(f.signals.length,1);
 assert.equal(f.errors.length,0);
});

test('nonterminal recovery is visible as unavailable, never repeated polling',async t=>{
 const f=fixture(t,async()=>({status:'running'}));
 await f.exhaust();
 assert.deepEqual(f.statuses(),[]);assert.equal(f.errors[0].name,'TimeoutError');
 t.mock.timers.tick(60000);await flush();
 assert.equal(f.links.length,6);assert.equal(f.signals.length,1);assert.equal(f.errors.length,1);
});

test('known 403/404 in the single GET preserve the original error',async t=>{
 const missing=Object.assign(new Error('missing'),{status:404});
 const f=fixture(t,async()=>{throw missing;});
 await f.exhaust();
 assert.equal(f.signals.length,1);assert.deepEqual(f.errors,[missing]);
});

test('explicit streamed access denial is terminal without SSE retries or recovery GET',async t=>{
 const f=fixture(t);
 const locked=Object.assign(new Error('locked'),{status:423});
 f.current().breakLink(locked);
 t.mock.timers.tick(60000);await flush();
 assert.equal(f.links.length,1);assert.deepEqual(f.errors,[locked]);assert.equal(f.signals.length,0);
});

test('recovery read has a deadline and aborts without repeated reads',async t=>{
 const f=fixture(t,()=>new Promise(()=>{}));
 await f.exhaust();t.mock.timers.tick(5000);await flush();
 assert.equal(f.signals.length,1);assert.equal(f.signals[0].aborted,true);
 assert.equal(f.errors.length,1);assert.match(f.errors[0].message,/超时/);
 t.mock.timers.tick(100000);await flush();assert.equal(f.signals.length,1);
});

test('watcher cleanup disposes a pending read and ignores its late result',async t=>{
 let finish;
 const f=fixture(t,()=>new Promise(resolve=>{finish=resolve;}));
 await f.exhaust();f.stop();
 assert.equal(f.signals[0].aborted,true);
 finish({status:'completed'});t.mock.timers.tick(60000);await flush();
 assert.deepEqual(f.statuses(),[]);assert.deepEqual(f.errors,[]);
});

test('configured total deadline ends a healthy unchanged wait without polling',async t=>{
 const f=fixture(t,undefined,{timeoutMs:1000});
 f.current().job({status:'queued'});t.mock.timers.tick(1000);await flush();
 assert.equal(f.errors[0].name,'TimeoutError');assert.equal(f.signals.length,0);assert.equal(f.links[0].closed,1);
});

function native(t){
 const sources=[];
 class Source extends EventTarget{
  constructor(url){super();this.url=url;this.closed=0;sources.push(this);}
  close(){this.closed++;}
  job(value){this.dispatchEvent(new MessageEvent('job',{data:JSON.stringify(value)}));}
  error(value){this.dispatchEvent(value?new MessageEvent('error',{data:JSON.stringify(value)}):new Event('error'));}
 }
 const old=globalThis.EventSource;globalThis.EventSource=Source;
 t.after(()=>{globalThis.EventSource=old;});
 return sources;
}
test('Promise decodes native events, preserves the query after /events and returns parsed terminal job',async t=>{
 const s=native(t),seen=[];
 const p=waitForJobEvents('/jobs/id?ticket=synthetic%2Btoken',{onValue:v=>seen.push(v.status),read:()=>assert.fail('unexpected GET')});
 assert.equal(s[0].url,'/api/v1/jobs/id/events?ticket=synthetic%2Btoken');
 s[0].job({status:'running'});s[0].job({status:'failed',error:'synthetic'});
 assert.deepEqual(await p,{status:'failed',error:'synthetic'});
 assert.deepEqual(seen,['running','failed']);assert.equal(s[0].closed,1);
});
test('Promise aborts before or after opening; native source removes old event listeners',async t=>{
 const s=native(t),controller=new AbortController(),seen=[];
 const active=waitForJobEvents('/jobs/id',{signal:controller.signal,onValue:v=>seen.push(v.status),read:()=>assert.fail('unexpected GET')});
 controller.abort('synthetic external reason');
 await assert.rejects(active,{name:'AbortError'});
 assert.equal(s[0].closed,1);
 s[0].job({status:'completed'});assert.deepEqual(seen,[]);
 await assert.rejects(waitForJobEvents('/jobs/id',{signal:controller.signal}),{name:'AbortError'});
 assert.equal(s.length,1);
});
test('named exam safety error is explicit and cannot be followed by recovery GET',t=>{
 const s=native(t),errs=[];
 const close=connectJobEvents('/jobs/id',()=>{},e=>errs.push(e));t.after(close);
 s[0].error({error:'安全考试期间任务状态推送已停止'});
 assert.equal(errs[0].status,423);
 assert.match(errs[0].message,/安全考试/);
});

test('labels only confirmed server judge phases and never invents compiler stages',()=>{
 assert.equal(judgeProgress('queued','preparing','java_run').phase,'queued');
 assert.equal(judgeProgress('running','preparing','java_run').phase,'preparing');
 assert.equal(judgeProgress('running','provider_requested','java_run').phase,'provider_requested');
 assert.equal(judgeProgress('running','scoring','judge').phase,'scoring');
 for(const phase of ['scoring','queued','compiling','running_tests',null,[]])
  assert.equal(judgeProgress('running',phase,'java_run').phase,'worker_claimed');
 assert.equal(judgeProgress('running','provider_requested','teacher_trial').phase,'worker_claimed');
 assert.equal(judgeProgress('completed','scoring','judge').phase,'finished');
 assert.equal(judgeProgress('cancelled','provider_requested','java_run').phase,'cancelled');
 assert.equal(judgeProgress('new-state','scoring','judge').phase,'unavailable');
});

test('same status with distinct server phase advances the SSE progress without polling',t=>{
 const f=fixture(t), link=f.current();
 link.job({status:'queued',kind:'judge',judge_phase:'queued'});
 link.job({status:'running',kind:'judge',judge_phase:'preparing'});
 link.job({status:'running',kind:'judge',judge_phase:'preparing',execution_ms:50});
 link.job({status:'running',kind:'judge',judge_phase:'provider_requested'});
 link.job({status:'running',kind:'judge',judge_phase:'scoring'});
 link.job({status:'completed',kind:'judge'});
 link.job({status:'running',kind:'judge',judge_phase:'provider_requested'});
 assert.deepEqual(f.values.map(v=>judgeProgress(v.status,v.judge_phase,v.kind).phase),
  ['queued','preparing','provider_requested','scoring','finished']);
 assert.equal(f.signals.length,0);
 assert.equal(link.closed,1);
});
