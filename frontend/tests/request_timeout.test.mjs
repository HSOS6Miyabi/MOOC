import test from 'node:test';
import assert from 'node:assert/strict';
import {withRequestTimeout} from '../src/lib/requestTimeout.ts';
import {LearningResume} from '../src/lib/learningResume.ts';
import {LearningEvents} from '../src/lib/learningEvents.ts';

const flush=async()=>{for(let i=0;i<10;i++)await Promise.resolve();};

test('a hung request times out, aborts its signal and ignores a late response',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let requestSignal,finish;
 const result=withRequestTimeout(signal=>{requestSignal=signal;return new Promise(resolve=>finish=resolve);},{timeoutMs:100,message:'读取超时'});
 const rejected=assert.rejects(result,/读取超时/);
 await flush();t.mock.timers.tick(100);await rejected;
 assert.equal(requestSignal.aborted,true);
 finish('late');await flush();
 assert.equal(await withRequestTimeout(async()=>42,{timeoutMs:100}),42);
});

test('navigation aborts the request immediately and does not wait for the timeout',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const parent=new AbortController();let signal;
 const result=withRequestTimeout(inner=>{signal=inner;return new Promise(()=>{});},{signal:parent.signal});
 const rejected=assert.rejects(result,{name:'AbortError'});
 await flush();parent.abort();await rejected;assert.equal(signal.aborted,true);
});

test('already cancelled requests never start and successful requests clear the timer',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const parent=new AbortController();parent.abort();
 await assert.rejects(withRequestTimeout(()=>assert.fail('request started'),{signal:parent.signal}),{name:'AbortError'});
 let active;
 assert.equal(await withRequestTimeout(async signal=>{active=signal;return 'ready';},{timeoutMs:10}),'ready');
 t.mock.timers.tick(100);assert.equal(active.aborted,false);
});

test('saved position is restored once when metadata is available',()=>{
 const resume=new LearningResume();
 assert.equal(resume.prepare(42,0),true);assert.equal(resume.pending,42);
 assert.equal(resume.restore(100),42);assert.equal(resume.pending,null);assert.equal(resume.restore(100),null);
});

test('playback or seeking before the progress response prevents a stale seek',()=>{
 const resume=new LearningResume();resume.beginPlayback();
 assert.equal(resume.prepare(42,0),false);assert.equal(resume.pending,null);
 const alreadyPlaying=new LearningResume();assert.equal(alreadyPlaying.prepare(42,5),false);
});

test('starting playback while waiting for metadata cancels the pending restore',()=>{
 const resume=new LearningResume();resume.prepare(42,0);resume.beginPlayback();
 assert.equal(resume.restore(100),null);assert.equal(resume.pending,null);
});

test('invalid and out-of-range positions do not seek',()=>{
 const resume=new LearningResume();assert.equal(resume.prepare(NaN,0),false);
 assert.equal(resume.prepare(0,0),false);assert.equal(resume.prepare(100,0),true);
 assert.equal(resume.restore(100),null);assert.equal(resume.pending,null);
});

test('a timed-out learning save releases the writer and retries the same event before saving new activity',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const sent=[];let identifier=0;
 const queue=new LearningEvents(3,event=>withRequestTimeout(async signal=>{
  sent.push(structuredClone(event));
  if(sent.length===1)return new Promise(()=>{});
 },{timeoutMs:100}),()=>`event-${++identifier}`);
 queue.addSeconds(10);queue.addRange(0,10);
 const rejected=assert.rejects(queue.flush(10),/请求超时/);
 await flush();t.mock.timers.tick(100);await rejected;
 queue.addSeconds(5);queue.addRange(10,15);await queue.flush(15);
 assert.deepEqual(sent[0],sent[1]);
 assert.equal(sent[2].event_id,'event-2');assert.equal(sent[2].active_seconds,5);
 assert.deepEqual(sent[2].ranges,[[10,15]]);
});
