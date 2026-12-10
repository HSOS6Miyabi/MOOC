import test from 'node:test';
import assert from 'node:assert/strict';
import {watchJobStatus} from '../src/lib/jobStatus.ts';

const flush=async()=>{for(let i=0;i<10;i++)await Promise.resolve();};
function fixture(t,read=async()=>({status:'completed'}),options={}){
 t.mock.timers.enable({apis:['setTimeout']});
 const values=[],errors=[],signals=[];
 let job,error,closed=0;
 const stop=watchJobStatus({
  read:signal=>{signals.push(signal);return read(signal);},
  connect:(onJob,onError)=>{job=onJob;error=onError;return()=>closed++;},
  onValue:value=>values.push(value.status),onUnavailable:e=>errors.push(e),
  permanentError:e=>e?.status===404,pollMs:1000,streamTimeoutMs:15000,readTimeoutMs:5000,...options
 });
 t.after(stop);
 return {values,errors,signals,stop,job:status=>job(JSON.stringify({status})),raw:data=>job(data),error:()=>error(),closed:()=>closed};
}

test('valid server events reset the silence timer and terminal status stops all requests',async t=>{
 const f=fixture(t);
 t.mock.timers.tick(14000);f.job('running');
 t.mock.timers.tick(14000);await flush();
 assert.equal(f.signals.length,0);
 f.job('completed');f.job('running');f.error();
 t.mock.timers.tick(30000);await flush();
 assert.deepEqual(f.values,['running','completed']);assert.equal(f.closed(),1);assert.equal(f.signals.length,0);
});
test('silent or malformed server events fall back to one HTTP reader',async t=>{
 const f=fixture(t);
 f.raw('{invalid');f.job('unknown');
 t.mock.timers.tick(15000);f.error();t.mock.timers.tick(1);await flush();
 assert.deepEqual(f.values,['completed']);assert.equal(f.signals.length,1);assert.equal(f.closed(),1);
});
test('connection errors switch to polling and late stream events are ignored',async t=>{
 let calls=0;
 const f=fixture(t,async()=>({status:++calls===1?'running':'completed'}));
 f.error();f.error();f.job('failed');t.mock.timers.tick(1);await flush();
 assert.deepEqual(f.values,['running']);
 t.mock.timers.tick(1000);await flush();
 assert.deepEqual(f.values,['running','completed']);assert.equal(calls,2);
});
test('three timed-out reads abort their requests and expose recovery',async t=>{
 const f=fixture(t,()=>new Promise(()=>{}));
 f.error();t.mock.timers.tick(1);await flush();
 for(let i=0;i<3;i++){
  t.mock.timers.tick(5000);await flush();
  assert.equal(f.signals[i].aborted,true);
  if(i<2){t.mock.timers.tick(1000);await flush();}
 }
 assert.equal(f.errors.length,1);assert.match(f.errors[0].message,/超时/);
 t.mock.timers.tick(30000);await flush();assert.equal(f.signals.length,3);
});
test('permanent HTTP errors stop immediately',async t=>{
 const missing=Object.assign(new Error('missing'),{status:404});
 const f=fixture(t,async()=>{throw missing;});
 f.error();t.mock.timers.tick(1);await flush();
 assert.deepEqual(f.errors,[missing]);assert.equal(f.signals.length,1);
});
test('disposing the watcher aborts a read and ignores its late result',async t=>{
 let resolve;
 const f=fixture(t,()=>new Promise(r=>{resolve=r;}));
 f.error();t.mock.timers.tick(1);await flush();
 f.stop();assert.equal(f.signals[0].aborted,true);resolve({status:'completed'});await flush();
 t.mock.timers.tick(30000);await flush();
 assert.deepEqual(f.values,[]);assert.deepEqual(f.errors,[]);assert.equal(f.signals.length,1);
});
test('an unavailable EventSource constructor also falls back to HTTP',async t=>{
 const f=fixture(t,undefined,{connect:()=>{throw new Error('unsupported');}});
 t.mock.timers.tick(1);await flush();assert.deepEqual(f.values,['completed']);assert.equal(f.signals.length,1);
});
