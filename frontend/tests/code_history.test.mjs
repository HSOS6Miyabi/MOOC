import assert from 'node:assert/strict';
import test from 'node:test';
import {appendCodeVersion,historyLimit,historyMaxBytes,makeCodeHistory,readCodeHistory,replaceCodeFromHistory,sameHistoryStructure,writeCodeVersion} from '../src/lib/codeHistory.ts';

const main={name:'src/Main.java',content:'class Main {}',language:'java'};
const previous={files:[main,{name:'helper.txt',content:'old fixture'}],entrypoint:main.name};
const next={files:[{name:'Renamed.java',content:'class Renamed {}'},{name:'extra.txt',content:'other fixture'}],entrypoint:'Renamed.java'};
const user='fixture-actor-a',at=1_700_000_000_000;
const memory=()=>{const cache=new Map();return {getItem:key=>cache.get(key)??null,setItem:(key,value)=>cache.set(key,value)};};
const key=(purpose='attempt',actor=user,ids=['attempt-a','question-1','java'])=>makeCodeHistory(purpose,actor,ids,previous,'恢复题目初始化代码').key;

test('scopes separate account, assignment, editor purpose, language, group and published revision',()=>{
 const keys=[key(),key('attempt','fixture-actor-b'),key('attempt',user,['attempt-b','question-1','java']),key('trial'),
  key('attempt',user,['attempt-a','question-1','kotlin']),key('author',user,['course-a','block-1']),
  key('reader',user,['course-a','1','block-1']),key('reader',user,['course-a','2','block-1']),
  key('question',user,['assignment-a','question-1','starter_files']),key('question',user,['assignment-a','question-1','junit'])];
 assert.equal(new Set(keys).size,keys.length);
 assert.equal(makeCodeHistory('author',undefined,['course-a','','block-1'],previous,'reset').key,null);
 assert.equal(makeCodeHistory('attempt',user,['attempt-a'],previous,'reset',true).key,null);
 const store=memory();
 writeCodeVersion(store,keys[0],previous,'auto',at,'fixture-v1');
 keys.slice(1).forEach(k=>assert.deepEqual(readCodeHistory(store,k,at),[]));
});

test('two writers merge fresh same-scope state without changing other scopes; reopening reads persisted history',()=>{
 const store=memory(),a=key(),b=key('trial');
 writeCodeVersion(store,a,previous,'auto',at,'tab-left');
 const priorRight=readCodeHistory(store,a,at);
 writeCodeVersion(store,b,next,'auto',at,'different-use');
 writeCodeVersion(store,a,next,'auto',at+1,'tab-right');
 assert.deepEqual(priorRight.map(x=>x.id),['tab-left']);
 assert.deepEqual(readCodeHistory(store,a,at+2).map(x=>[x.id,x.snapshot]),[['tab-right',next],['tab-left',previous]]);
 assert.deepEqual(readCodeHistory({...store},b,at+2).map(x=>x.id),['different-use']);
});

test('whole file group including rename, deletion, addition and entrypoint restores without a partial application',()=>{
 const store=memory(),events=[];
 const outcome=replaceCodeFromHistory({current:next,openedFrom:next,requested:previous,disabled:false,
  checkpoint:before=>{events.push('checkpoint');assert.deepEqual(before,next);return !!writeCodeVersion(store,key(),before,'before-restore',at,'before');},
  apply:chosen=>{events.push('apply');assert.deepEqual(chosen,previous);assert.notEqual(chosen.files,previous.files);}});
 assert.equal(outcome,'applied');
 assert.deepEqual(events,['checkpoint','apply']);
 assert.equal(readCodeHistory(store,key(),at)[0].reason,'before-restore');
});

test('quota failure, lock, invalid limits, and externally changed current buffer never apply',()=>{
 const failure={getItem:()=>null,setItem(){throw new Error('synthetic quota');}};
 let applied=0,captured=0;
 const options={current:next,openedFrom:next,requested:previous,disabled:false,
  checkpoint:before=>{captured++;try{return !!writeCodeVersion(failure,key(),before,'before-reset',at,'checkpoint');}catch{return false;}},
  apply:()=>{applied++;}};
 assert.equal(replaceCodeFromHistory(options),'checkpoint-failed');
 assert.equal(replaceCodeFromHistory({...options,disabled:true}),'locked');
 assert.equal(replaceCodeFromHistory({...options,openedFrom:previous}),'changed');
 assert.equal(replaceCodeFromHistory({...options,validate:()=>false}),'invalid');
 assert.equal(captured,1);assert.equal(applied,0);
});

test('caps history, clips by UTF-8 bytes and ages out old rows, never stores a partial large snapshot',()=>{
 const store=memory();
 for(let i=0;i<25;i++)writeCodeVersion(store,key(),{files:[{name:'Main.java',content:'// '+i}]},'auto',at+i,'v'+i);
 const rows=readCodeHistory(store,key(),at+26);
 assert.equal(rows.length,historyLimit);
 assert.equal(rows[0].id,'v24');
 assert.deepEqual(readCodeHistory(store,key(),at+31*24*60*60*1000),[]);
 const tooLarge={files:[{name:'Main.java',content:'界'.repeat(Math.ceil(historyMaxBytes/3))}]};
 assert.equal(appendCodeVersion([],tooLarge,'auto',at,'large'),null);
 assert.equal(writeCodeVersion(store,key(),tooLarge,'before-reset',at+26,'large'),null);
 assert.equal(readCodeHistory(store,key(),at+26)[0].id,'v24');
});

test('corrupt, path-traversal, bad entrypoint and duplicate file snapshots do not become restorable',()=>{
 const store=memory();
 for(const raw of ['not JSON', '{"unexpected":true}', JSON.stringify([{id:'bad',at,reason:'auto',snapshot:{files:[{name:'../outside',content:'salt'}]}}])]){
  store.setItem(key(),raw);assert.deepEqual(readCodeHistory(store,key(),at),[]);
 }
 assert.equal(appendCodeVersion([],{files:[main,main]},'auto',at,'dup'),null);
 assert.equal(appendCodeVersion([],{files:[main],entrypoint:'absent.java'},'auto',at,'entry'),null);
});

test('structural checkpoints distinguish renames, order, deletions and entrypoint without treating typing as structural',()=>{
 assert.equal(sameHistoryStructure(previous,next),false);
 assert.equal(sameHistoryStructure(previous,{...previous,files:[{...main,content:'changed'},previous.files[1]]}),true);
 assert.equal(sameHistoryStructure(previous,{...previous,files:[...previous.files].reverse()}),false);
 assert.equal(sameHistoryStructure(previous,{...previous,files:[main]}),false);
 assert.equal(sameHistoryStructure(previous,{...previous,entrypoint:'helper.txt'}),false);
});
