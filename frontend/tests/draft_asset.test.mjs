import test from 'node:test';
import assert from 'node:assert/strict';
import {waitForAssetReady,watchDraftAsset} from '../src/lib/draftAsset.ts';

const flush=async()=>{for(let i=0;i<16;i++)await Promise.resolve();};
const processing={id:'a',state:'processing'};
const ready={id:'a',state:'ready'};
const imposs=()=>assert.fail('unexpected extra read');
function source(t){
 const saved=globalThis.EventSource,s=[];
 globalThis.EventSource=class extends EventTarget{
  constructor(url){super();this.url=url;this.closed=0;s.push(this);}
  close(){this.closed++;}
  job(status,id='a'){this.dispatchEvent(new MessageEvent('job',{data:JSON.stringify({id,status})}));}
  broken(){this.dispatchEvent(new Event('error'));}
 };
 t.after(()=>{globalThis.EventSource=saved;});
 return s;
}

test('draft reads once now and once at terminal push, not on the old two-second interval',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const s=source(t),values=[],calls=[];
 const stop=watchDraftAsset('a',(id,signal)=>new Promise(resolve=>calls.push({id,signal,resolve})),v=>values.push(v.state),assert.fail);
 t.after(stop);
 await flush();assert.equal(calls.length,1);
 calls[0].resolve(processing);await flush();
 assert.deepEqual(values,['processing']);
 assert.equal(s[0].url,'/api/v1/assets/a/metadata/events');
 s[0].job('running');t.mock.timers.tick(25000);await flush();
 assert.equal(calls.length,1);
 s[0].job('completed');await flush();
 assert.equal(calls.length,2);
 calls[1].resolve(ready);await flush();
 t.mock.timers.tick(12000);await flush();
 assert.equal(calls.length,2);assert.equal(s[0].closed,1);
 assert.deepEqual(values,['processing','ready']);
});
test('changing the attachment aborts initial metadata and ignores late response',async t=>{
 const s=source(t);let resolve,signal;
 const stop=watchDraftAsset('old',(_id,v)=>{signal=v;return new Promise(r=>{resolve=r;});},()=>assert.fail('stale status'),assert.fail);
 await flush();assert(signal);
 stop();assert.equal(signal.aborted,true);
 resolve({id:'old',state:'processing'});await flush();
 assert.equal(s.length,0);
});
test('cancelling the active asset stream cannot open a metadata read',async t=>{
 const s=source(t),c=new AbortController();
 const value=waitForAssetReady(processing,c.signal,{read:imposs});
 s[0].job('running');c.abort();
 await assert.rejects(value,{name:'AbortError'});
 assert.equal(s[0].closed,1);s[0].job('completed');await flush();
});
test('exhausted retries stop without timed metadata or accidental source reuse',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const s=source(t),c=new AbortController();
 const value=waitForAssetReady(processing,c.signal,{read:imposs});
 const rejected=assert.rejects(value,{name:'TimeoutError'});
 for(const ms of [250,750,1500,3000,6000]){s.at(-1).broken();t.mock.timers.tick(ms);await flush();}
 s.at(-1).broken();await rejected;
 assert.equal(s.length,6);assert(s.every(w=>w.closed===1));
 t.mock.timers.tick(200000);assert.equal(s.length,6);
});
test('wrong asset ID on the authorized stream stops without changing or loading another asset',async t=>{
 const s=source(t),c=new AbortController();
 const value=waitForAssetReady(processing,c.signal,{read:imposs});
 s[0].job('running','unrelated');
 await assert.rejects(value,/编号/);
 assert.equal(s[0].closed,1);
});
test('an ordinary initial failure or finished asset never spins up a stream and can be retried',async t=>{
 const s=source(t),errors=[],values=[];let calls=0;
 const read=async id=>{calls++;if(calls===1)throw new Error('offline');return {id,state:'failed'};};
 t.after(watchDraftAsset('a',read,v=>values.push(v.state),e=>errors.push(e.message)));
 await flush();assert.deepEqual(errors,['offline']);assert.equal(calls,1);
 t.after(watchDraftAsset('a',read,v=>values.push(v.state),assert.fail));
 await flush();assert.deepEqual(values,['failed']);assert.equal(calls,2);
 assert.equal(s.length,0);
});
