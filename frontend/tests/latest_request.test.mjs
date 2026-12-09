import test from 'node:test';
import assert from 'node:assert/strict';
import {LatestRequest,resolveRoster,SerialFlush} from '../src/lib/latestRequest.ts';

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

test('concurrent saves share one writer and drain changes made during an in-flight save',async()=>{
 const queue=new SerialFlush();
 let draft='first',dirty=true,version=1,inFlight=0,maxInFlight=0;
 const writes=[];
 let release,started;
 const gate=new Promise(resolve=>{release=resolve;});
 const ready=new Promise(resolve=>{started=resolve;});
 async function writeNext(){
  if(!dirty)return false;
  const snapshot=draft,expected=version;
  dirty=false;
  inFlight++;maxInFlight=Math.max(maxInFlight,inFlight);
  if(snapshot==='first'){started();await gate;}
  writes.push({snapshot,expected});version++;
  inFlight--;
  return true;
 }
 const auto=queue.flush(writeNext);
 await ready;
 assert.equal(queue.active,true);
 draft='second';dirty=true;
 const manual=queue.flush(writeNext),submit=queue.flush(writeNext);
 assert.equal(auto,manual);assert.equal(auto,submit);
 release();
 await Promise.all([auto,manual,submit]);
 assert.deepEqual(writes,[{snapshot:'first',expected:1},{snapshot:'second',expected:2}]);
 assert.equal(maxInFlight,1);
 assert.equal(dirty,false);
 assert.equal(queue.active,false);
});

test('a rejected save releases the queue and permits a later retry',async()=>{
 const queue=new SerialFlush();
 let dirty=true,attempts=0;
 const writeNext=async()=>{
  if(!dirty)return false;
  if(++attempts===1)throw new Error('network unavailable');
  dirty=false;return true;
 };
 const first=queue.flush(writeNext);
 const second=queue.flush(writeNext);
 assert.equal(first,second);
 await assert.rejects(first,/network unavailable/);
 assert.equal(queue.active,false);
 assert.equal(dirty,true);
 await queue.flush(writeNext);
 assert.equal(dirty,false);
 assert.equal(attempts,2);
});

test('a save requested as the writer becomes idle is drained',async()=>{
 const queue=new SerialFlush();
 let dirty=false,writes=0,joined;
 async function writeNext(){
  if(!dirty){
   if(!joined)queueMicrotask(()=>{dirty=true;joined=queue.flush(writeNext);});
   return false;
  }
  dirty=false;writes++;return true;
 }
 const first=queue.flush(writeNext);
 await first;
 assert.equal(joined,first);
 assert.equal(writes,1);
 assert.equal(dirty,false);
 assert.equal(queue.active,false);
});
