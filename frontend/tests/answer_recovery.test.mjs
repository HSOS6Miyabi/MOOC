import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeAnswers,resolveAnswers} from '../src/lib/answerRecovery.ts';

test('a lost save response does not discard edits made while saving',()=>{
 const base={q:'first',r:['a']},sent={q:'second',r:['a']},local={q:'third',r:['a']};
 assert.deepEqual(mergeAnswers(base,local,{...sent},sent),{answers:local,conflicts:[],dirty:true});
 assert.deepEqual(mergeAnswers(base,sent,{...sent},sent),{answers:sent,conflicts:[],dirty:false});
});
test('independent question changes merge and concurrent changes need a decision',()=>{
 const base={a:'old',b:'old',c:'old'},local={a:'local',b:'old',c:'local'},remote={a:'old',b:'remote',c:'remote'};
 const result=mergeAnswers(base,local,remote);
 assert.deepEqual(result,{answers:{a:'local',b:'remote',c:'local'},conflicts:['c'],dirty:true});
 assert.deepEqual(resolveAnswers(result.answers,remote,result.conflicts,false),{a:'local',b:'remote',c:'remote'});
 assert.deepEqual(resolveAnswers(result.answers,remote,result.conflicts,true),result.answers);
});
test('Java answer object key order does not create a conflict',()=>{
 const base={q:{files:[{name:'Main.java',content:'old'}]}};
 const local={q:{files:[{name:'Main.java',content:'new'}]}};
 const remote={q:{files:[{content:'new',name:'Main.java'}]}};
 assert.deepEqual(mergeAnswers(base,local,remote),{answers:local,conflicts:[],dirty:false});
});
