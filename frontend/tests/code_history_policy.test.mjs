import test from 'node:test';
import assert from 'node:assert/strict';
import {historyMayAccess,historyWorkspaceLocked,makeCodeHistory,readCodeHistory,writeCodeVersion,replaceCodeFromHistory} from '../src/lib/codeHistory.ts';

const scope=['synthetic-assessment','same-question','java'];
const original={files:[{name:'Main.java',content:'class Main {}'}]};
const changed={files:[{name:'Work.java',content:'// synthetic current'}]};
const history=(account,restricted=false)=>makeCodeHistory('attempt',account,scope,original,'Synthetic',restricted);
const writer={readOnly:false,active:true,busy:false,role:'writer',connecting:false,conflict:false};

test('logout/no identity and protected mode do not select a persistent namespace; a new actor cannot select the old namespace',()=>{
 const memory=new Map(),storage={getItem:key=>memory.get(key)??null,setItem:(key,raw)=>memory.set(key,raw)};
 const own=history('synthetic-user-a');
 writeCodeVersion(storage,own.key,changed,'auto');
 assert.ok(memory.has(own.key));
 for(const account of [null,undefined,''])assert.equal(history(account).key,null);
 assert.equal(history('synthetic-user-a',true).key,null);
 assert.deepEqual(readCodeHistory(storage,history('synthetic-user-b').key),[]);
 assert.equal(memory.size,1);
});

test('remote reader, any file conflict, and submit/lock keep all restoration actions from checkpointing or writing',()=>{
 const lockedStates=[{role:'reader'},{conflict:true},{readOnly:true},{connecting:true},{role:'connecting'},{active:false},{busy:true}];
 for(const state of lockedStates){
  const locked=historyWorkspaceLocked({...writer,...state});
  assert.equal(locked,true);
  assert.equal(replaceCodeFromHistory({current:changed,openedFrom:changed,requested:original,disabled:locked,
   checkpoint(){assert.fail('locked history must not checkpoint');},apply(){assert.fail('locked history must not restore');}}),'locked');
 }
 assert.equal(historyWorkspaceLocked(writer),false);
 assert.equal(historyWorkspaceLocked({...writer,role:'offline'}),false);
});

test('a closing, revoked, or not-yet-mounted editor fails the same gate used before storage and actions',()=>{
 assert.equal(historyMayAccess(false,false),false);
 assert.equal(historyMayAccess(false,true),false);
 assert.equal(historyMayAccess(true,true),false);
 assert.equal(historyMayAccess(true,false),true);
});
