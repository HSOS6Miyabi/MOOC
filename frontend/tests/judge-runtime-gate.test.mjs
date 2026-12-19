import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judgeQuestionOffered, offeredJudgeTargets } from '../src/components/programming.ts';

test('missing or invalid advertisement offers only legacy Java 21', () => {
 for (const advertised of [undefined, [], {java:true}, ['java', 'kotlin:24', true]]) {
  assert.deepEqual(offeredJudgeTargets(advertised, 'java'), [21]);
  assert.deepEqual(offeredJudgeTargets(advertised, 'kotlin'), []);
  assert.deepEqual(offeredJudgeTargets(advertised, 'python'), []);
 }
});

test('exact tuples expose only the specified JDK and do not imply other languages', () => {
 const available = ['java:25', 'kotlin:25', 'python:21', 'python:25'];
 assert.deepEqual(offeredJudgeTargets(available, 'java'), [21,25]);
 assert.deepEqual(offeredJudgeTargets(available, 'kotlin'), [25]);
 assert.deepEqual(offeredJudgeTargets(available, 'python'), [21]);
 assert.equal(judgeQuestionOffered({type:'java',language:'kotlin',jdk_target:21}, available),false);
 assert.equal(judgeQuestionOffered({type:'java',language:'python',jdk_target:25}, available),false);
});

test('history retains its own runtime; checking it never mutates the record', () => {
 const historical = Object.freeze({type:'java',language:'kotlin',jdk_target:25});
 assert.equal(judgeQuestionOffered(historical, []),false);
 assert.equal(judgeQuestionOffered(historical, ['kotlin:25']),true);
 assert.deepEqual(historical, {type:'java',language:'kotlin',jdk_target:25});
 assert.equal(judgeQuestionOffered({type:'open'}, []),true);
 assert.equal(judgeQuestionOffered({type:'java'}, []),true);
});
