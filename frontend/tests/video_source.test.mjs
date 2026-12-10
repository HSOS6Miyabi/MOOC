import assert from 'node:assert/strict';
import test from 'node:test';
import {readyVideoSource,synchronizedTrialTime,TrialPositionSync} from '../src/lib/videoSource.ts';

const processing={id:'original',state:'processing'};
const ready={...processing,state:'ready'};

test('a failed metadata request retains the uploaded video for retry',async()=>{
 const cache={current:null};let uploads=0;
 const upload=async()=>{uploads++;return processing;};
 await assert.rejects(readyVideoSource(cache,upload,async()=>{throw new Error('temporary network failure');}),/temporary network failure/);
 assert.deepEqual(cache.current,processing);
 assert.deepEqual(await readyVideoSource(cache,upload,async asset=>{assert.equal(asset.id,processing.id);return ready;}),ready);
 assert.equal(uploads,1);
 assert.deepEqual(await readyVideoSource(cache,upload,async asset=>{assert.equal(asset.id,ready.id);return ready;}),ready);
 assert.equal(uploads,1);
});

test('cancellation during metadata polling preserves the original asset',async()=>{
 const cache={current:null};
 const abort=new DOMException('Aborted','AbortError');
 await assert.rejects(readyVideoSource(cache,async()=>processing,async()=>{throw abort;}),error=>error===abort);
 assert.deepEqual(cache.current,processing);
 assert.deepEqual(await readyVideoSource(cache,async()=>assert.fail('unexpected duplicate upload'),async()=>ready),ready);
});

test('a terminal metadata failure clears the source so it can be uploaded again',async()=>{
 const cache={current:null};
 await assert.rejects(readyVideoSource(cache,async()=>processing,async()=>({...processing,state:'failed'})),/视频信息读取失败/);
 assert.equal(cache.current,null);
 const replacement={id:'replacement',state:'ready'};
 assert.deepEqual(await readyVideoSource(cache,async()=>replacement,async()=>assert.fail('unexpected metadata request')),replacement);
});

test('a missing or recycled cached source is uploaded again on the same operation',async()=>{
 const cache={current:ready};
 const replacement={id:'replacement',state:'ready'};
 let reads=0,uploads=0;
 assert.deepEqual(await readyVideoSource(cache,async()=>{uploads++;return replacement;},async asset=>{reads++;assert.equal(asset.id,ready.id);return null;}),replacement);
 assert.equal(reads,1);assert.equal(uploads,1);assert.deepEqual(cache.current,replacement);
});

test('a transient metadata error for a ready source never causes a duplicate upload',async()=>{
 const cache={current:ready};
 await assert.rejects(readyVideoSource(cache,async()=>assert.fail('unexpected upload'),async()=>{throw new Error('network unavailable');}),/network unavailable/);
 assert.deepEqual(cache.current,ready);
});

test('a source that disappears while processing clears the cache for retry',async()=>{
 const cache={current:null};
 await assert.rejects(readyVideoSource(cache,async()=>processing,async()=>null),/原视频已不可用/);
 assert.equal(cache.current,null);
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
