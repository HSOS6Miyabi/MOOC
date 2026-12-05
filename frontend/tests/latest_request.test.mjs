import test from 'node:test';
import assert from 'node:assert/strict';
import {LatestRequest,resolveRoster} from '../src/lib/latestRequest.ts';

test('a late response cannot commit after a newer navigation or close',async()=>{
 const requests=new LatestRequest();
 const older=requests.begin();
 let release;
 const delayed=new Promise(resolve=>{release=resolve;});
 let visible='initial';
 const first=delayed.then(()=>{if(requests.isCurrent(older))visible='old';});
 const newer=requests.begin();
 assert.equal(older.signal.aborted,true);
 if(requests.isCurrent(newer))visible='new';
 release();await first;
 assert.equal(visible,'new');
 requests.cancel();
 assert.equal(requests.isCurrent(newer),false);
 assert.equal(requests.current(),null);
});
test('roster resolves student numbers and case-insensitive account names without ambiguity',()=>{
 const members=[{id:'a',student_no:'01',username:'Alice'},{id:'b',student_no:'02',username:'Bob'},{id:'c',student_no:'02',username:'Other'}];
 assert.deepEqual(resolveRoster('01，ALICE; Other',members),{selected:['a','c'],unknown:[],ambiguous:[]});
 assert.deepEqual(resolveRoster('02 unknown',members),{selected:[],unknown:['unknown'],ambiguous:['02']});
});
test('1000 student identifiers resolve once with duplicate input deduplicated',()=>{
 const members=Array.from({length:1000},(_,i)=>({id:String(i),student_no:'s'+i,username:'User'+i}));
 const result=resolveRoster(members.flatMap(m=>[m.student_no,m.username]).join('\n'),members);
 assert.equal(result.selected.length,1000);assert.deepEqual(result.unknown,[]);assert.deepEqual(result.ambiguous,[]);
});
