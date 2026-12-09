import test from 'node:test';
import assert from 'node:assert/strict';
import {mediaRetryPosition} from '../src/lib/assetMedia.ts';

test('an initial media load failure does not replace a pending resume position with zero',()=>{
 assert.equal(mediaRetryPosition(null,{currentTime:0,readyState:0}),null);
 assert.equal(mediaRetryPosition(42,{currentTime:0,readyState:0}),42);
});

test('media retries retain a known playback position including a deliberate seek to zero',()=>{
 assert.equal(mediaRetryPosition(null,{currentTime:23,readyState:2}),23);
 assert.equal(mediaRetryPosition(null,{currentTime:23,readyState:0}),23);
 assert.equal(mediaRetryPosition(null,{currentTime:0,readyState:1}),0);
 assert.equal(mediaRetryPosition(23,{currentTime:0,readyState:1}),23);
 assert.equal(mediaRetryPosition(null,{currentTime:NaN,readyState:1}),null);
});
