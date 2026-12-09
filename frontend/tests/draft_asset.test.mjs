import test from 'node:test';
import assert from 'node:assert/strict';
import {watchDraftAsset} from '../src/lib/draftAsset.ts';

test('draft attachment is checked immediately and processing requests are serialized',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const values=[],requests=[];
 const stop=watchDraftAsset('a',(id,signal)=>new Promise(resolve=>requests.push({id,signal,resolve})),v=>values.push(v.state),assert.fail);
 t.after(stop);
 assert.equal(requests.length,1);
 t.mock.timers.tick(10000);
 assert.equal(requests.length,1);
 requests[0].resolve({id:'a',state:'processing'});
 await Promise.resolve();
 assert.deepEqual(values,['processing']);
 t.mock.timers.tick(2000);
 assert.equal(requests.length,2);
 t.mock.timers.tick(10000);
 assert.equal(requests.length,2);
 requests[1].resolve({id:'a',state:'ready'});
 await Promise.resolve();
 t.mock.timers.tick(10000);
 assert.deepEqual(values,['processing','ready']);
 assert.equal(requests.length,2);
});

test('leaving the editor or changing the attachment cancels stale responses',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let resolve,signal;
 const stop=watchDraftAsset('old',(_id,s)=>{signal=s;return new Promise(r=>{resolve=r;});},()=>assert.fail('stale status'),assert.fail);
 stop();
 assert.equal(signal.aborted,true);
 resolve({id:'old',state:'processing'});
 await Promise.resolve();
 t.mock.timers.tick(10000);
});

test('a read failure stops polling and can be retried with a fresh watcher',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const errors=[],values=[];let calls=0;
 const read=async id=>{calls++;if(calls===1)throw new Error('offline');return {id,state:'failed'};};
 const stop=watchDraftAsset('a',read,v=>values.push(v.state),e=>errors.push(e.message));
 t.after(stop);
 await Promise.resolve();
 t.mock.timers.tick(10000);
 assert.deepEqual(errors,['offline']);
 assert.equal(calls,1);
 const retry=watchDraftAsset('a',read,v=>values.push(v.state),assert.fail);
 t.after(retry);
 await Promise.resolve();
 t.mock.timers.tick(10000);
 assert.equal(calls,2);
 assert.deepEqual(values,['failed']);
});
