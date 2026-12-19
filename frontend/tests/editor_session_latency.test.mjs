import assert from 'node:assert/strict';
import test from 'node:test';
import {EditorSession} from '../src/lib/editorSession.ts';
const source='class Main { void f() { java.util.Arrays. } }';
const doc={detail:'asList(T[])',documentation:'Synthetic documentation for this exact selection.'};
class Socket{
 static OPEN=1;
 static latest;
 readyState=Socket.OPEN;
 sent=[];
 constructor(){Socket.latest=this}
 send(value){this.sent.push(JSON.parse(value))}
 close(){this.readyState=3}
 emit(value){this.onmessage({data:JSON.stringify(value)})}
 last(op){return this.sent.findLast(x=>x.op===op)}
}
globalThis.location={protocol:'http:',host:'example.invalid'};
globalThis.window=globalThis;
globalThis.WebSocket=Socket;
function open(t,id='one'){
 const e=new EditorSession({kind:'attempts',id,question:'q'},()=>{}),s=Socket.latest;
 t.after(()=>e.close());
 s.emit({type:'ready',role:'writer'});
 e.set('Main.java',source);
 s.emit({type:'state',name:'Main.java',text:source,rev:3});
 return {e,s};
}
function ask(e,text=source,token='a'){return e.ask('Main.java',text,text.length,'resolve',token)}
function reply(s,value=doc){s.emit({type:'result',id:s.last('resolve').id,data:value})}
function cached(e,text=source){return e.cachedResolution('Main.java',text,text.length,'a')}
test('exact ACK resumes completion on the next microtask without a poll',async t=>{
 const {e,s}=open(t),typed=source+'a';
 const request=e.ask('Main.java',typed,typed.length,'completion');
 assert.equal(s.last('completion'),undefined);assert.equal(s.last('update')?.text,typed);
 s.emit({type:'ack',name:'Main.java',rev:4});
 await Promise.resolve();
 const call=s.last('completion');assert.equal(call.rev,4);
 s.emit({type:'result',id:call.id,data:[{label:'asList'}]});
 assert.deepEqual(await request,[{label:'asList'}]);
});
test('genuine docs on the same exact active snapshot avoid a second resolve',async t=>{
 const {e,s}=open(t),p=ask(e);reply(s);assert.deepEqual(await p,doc);
 assert.deepEqual(cached(e),doc);assert.deepEqual(await ask(e),doc);
 assert.equal(s.sent.filter(p=>p.op==='resolve').length,1);
 assert.equal(e.cachedResolution('Main.java',source,source.length,'another'),undefined);
 assert.equal(e.cachedResolution('Main.java',source,source.length-1,'a'),undefined);
 assert.equal(e.cachedResolution('Other.java',source,source.length,'a'),undefined);
});
test('different sibling, revision, permission or session cannot reuse cached docs',async t=>{
 const {e,s}=open(t);
 e.context([{name:'Helper.java',content:'class Helper {}'}]);
 const p=ask(e);reply(s);await p;
 e.context([{name:'Helper.java',content:'class Helper { int n; }'}]);assert.equal(cached(e),undefined);
 e.context([{name:'Helper.java',content:'class Helper {}'}]);
 s.emit({type:'state',name:'Main.java',text:source,rev:4});assert.equal(cached(e),undefined);
 const p2=ask(e);reply(s);await p2;assert.deepEqual(cached(e),doc);
 assert.equal(cached(open(t,'two').e),undefined);
 s.emit({type:'role',role:'reader'});assert.equal(cached(e),undefined);assert.equal(await ask(e),undefined);
});
test('late response after relinquish/rejoin or edit never shows or warms docs',async t=>{
 const {e,s}=open(t),p=ask(e);
 s.emit({type:'role',role:'reader'});s.emit({type:'role',role:'writer'});
 s.emit({type:'state',name:'Main.java',text:source,rev:3});
 reply(s);assert.equal(await p,undefined);assert.equal(cached(e),undefined);
 const p2=ask(e);e.set('Main.java',source+' edit');reply(s);
 assert.equal(await p2,undefined);assert.equal(cached(e),undefined);
});
test('abort before ACK sends no completion and unavailable docs are not cached',async t=>{
 const {e,s}=open(t),ctl=new AbortController(),typed=source+'x';
 const p=e.ask('Main.java',typed,typed.length,'completion',undefined,ctl.signal);
 ctl.abort();assert.equal(await p,undefined);assert.equal(s.last('completion'),undefined);
 s.emit({type:'ack',name:'Main.java',rev:4});
 const p2=ask(e,typed);s.emit({type:'unavailable',id:s.last('resolve').id,reason:'analysis'});
 assert.equal(await p2,undefined);assert.equal(cached(e,typed),undefined);
});
