import assert from 'node:assert/strict';
import test from 'node:test';
import {readyVideoSource,synchronizedTrialTime,TrialPositionSync} from '../src/lib/videoSource.ts';

const processing={id:'original',state:'processing'};
const ready={...processing,state:'ready'};
const unexpected=()=>assert.fail('unexpected extra upload, check, or subscription');

test('ordinary readiness failure retains the upload; a cross-instance terminal check prevents another upload/stream',async()=>{
 const cache={current:null};let uploads=0,lookups=0,subscriptions=0;
 const upload=async()=>{uploads++;return processing;};
 await assert.rejects(readyVideoSource(cache,upload,unexpected,async()=>{subscriptions++;throw new Error('temporary network failure');}),/temporary network failure/);
 assert.deepEqual(cache.current,processing);
 assert.deepEqual(await readyVideoSource(cache,upload,async asset=>{lookups++;assert.equal(asset.id,processing.id);return ready;},unexpected),ready);
 assert.equal(uploads,1);assert.equal(lookups,1);assert.equal(subscriptions,1);
});

test('cancellation during the asset subscription preserves the original asset',async()=>{
 const cache={current:null};
 const abort=new DOMException('Aborted','AbortError');
 await assert.rejects(readyVideoSource(cache,async()=>processing,unexpected,async()=>{throw abort;}),error=>error===abort);
 assert.deepEqual(cache.current,processing);
 assert.deepEqual(await readyVideoSource(cache,unexpected,async()=>ready,unexpected),ready);
});

test('a terminal failure clears the source so it can be uploaded again',async()=>{
 const cache={current:null};
 await assert.rejects(readyVideoSource(cache,async()=>processing,unexpected,async()=>({...processing,state:'failed'})),/视频信息读取失败/);
 assert.equal(cache.current,null);
 const replacement={id:'replacement',state:'ready'};
 assert.deepEqual(await readyVideoSource(cache,async()=>replacement,unexpected,unexpected),replacement);
});

test('a missing or recycled cached source is uploaded again on the same operation',async()=>{
 const cache={current:ready};
 const replacement={id:'replacement',state:'ready'};
 let reads=0,uploads=0;
 assert.deepEqual(await readyVideoSource(cache,async()=>{uploads++;return replacement;},async asset=>{reads++;assert.equal(asset.id,ready.id);return null;},unexpected),replacement);
 assert.equal(reads,1);assert.equal(uploads,1);assert.deepEqual(cache.current,replacement);
});

test('a transient check failure for a ready source never causes a duplicate upload',async()=>{
 const cache={current:ready};
 await assert.rejects(readyVideoSource(cache,unexpected,async()=>{throw new Error('network unavailable');},unexpected),/network unavailable/);
 assert.deepEqual(cache.current,ready);
});

test('a source that disappears while processing clears the cache for retry',async()=>{
 const cache={current:null};
 await assert.rejects(readyVideoSource(cache,async()=>processing,unexpected,async()=>null),/原视频已不可用/);
 assert.equal(cache.current,null);
});

test('a malformed nonterminal callback cannot become another wait loop',async()=>{
 const cache={current:processing};let waits=0;
 await assert.rejects(readyVideoSource(cache,unexpected,async()=>processing,async()=>{waits++;return processing;}),/视频信息读取失败/);
 assert.equal(waits,1);
});

test('trial synchronization only uses positions within the shared duration',()=>{
 assert.equal(synchronizedTrialTime(4,10),4);
 assert.equal(synchronizedTrialTime(10,10),10);
 for(const [position,duration] of [[12,10],[-1,10],[4,0],[4,NaN],[Infinity,10]])assert.equal(synchronizedTrialTime(position,duration),null);
});

test('programmatic seeking never resets the source outside the trial duration',()=>{
 const sync=new TrialPositionSync();
 const source={currentTime:4,duration:60},trial={currentTime:0,duration:10};
 sync.sync(source,trial);
 assert.equal(trial.currentTime,4);
 source.currentTime=12;
 sync.sync(source,trial);
 sync.sync(trial,source); // Events emitted by the earlier programmatic seek.
 assert.equal(source.currentTime,12);
 assert.equal(trial.currentTime,4);
 trial.currentTime=6;
 sync.sync(trial,source);
 assert.equal(source.currentTime,6);
 sync.sync(source,trial);
 assert.equal(trial.currentTime,6);
 source.currentTime=9;
 sync.sync(source,trial);
 assert.equal(trial.currentTime,9);
});
