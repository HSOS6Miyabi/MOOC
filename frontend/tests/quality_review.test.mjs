import assert from 'node:assert/strict';
import test from 'node:test';
import {normalizeQualityBudget} from '../src/lib/qualityReview.ts';

test('quality review budgets respect every supported server cap',()=>{
 for(let cap=1;cap<=50;cap++){
  for(const rounds of [1,3,5]){
   for(const calls of [0,1,3,5,20,60,2.7,NaN,Infinity]){
    const result=normalizeQualityBudget(rounds,calls,cap);
    assert.equal(result.cap,cap);
    assert.ok([1,3,5].includes(result.rounds));
    assert.ok(result.rounds<=rounds&&result.rounds<=cap);
    assert.ok(Number.isInteger(result.maxCalls));
    assert.ok(result.rounds<=result.maxCalls&&result.maxCalls<=cap);
   }
  }
 }
});
test('quality review reduces rounds and calls when the server cap changes',()=>{
 assert.deepEqual(normalizeQualityBudget(5,20,3),{rounds:3,maxCalls:3,cap:3});
 assert.deepEqual(normalizeQualityBudget(3,2,2),{rounds:1,maxCalls:2,cap:2});
 assert.deepEqual(normalizeQualityBudget(5,2,4),{rounds:3,maxCalls:3,cap:4});
 assert.deepEqual(normalizeQualityBudget(1,20),{rounds:1,maxCalls:20,cap:20});
});
