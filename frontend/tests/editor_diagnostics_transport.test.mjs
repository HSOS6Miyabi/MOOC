import assert from 'node:assert/strict';
import test from 'node:test';
import {EditorSession} from '../src/lib/editorSession.ts';
const text='class Main { Missing symbol; }';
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
function open(t,cap=true){
 const e=new EditorSession({kind:'attempts',id:'one',question:'q'},()=>{}),s=Socket.latest;
 t.after(()=>e.close());
 s.emit({type:'ready',role:'writer',...(cap?{capabilities:{diagnostics:true}}:{})});
 e.set('Main.java',text);s.emit({type:'state',name:'Main.java',text,rev:3});return {e,s};
}
const ask=(e,source=text,signal)=>e.ask('Main.java',source,0,'diagnostics',undefined,signal);
test('only explicit capability offers diagnostics and cannot create or edit a snapshot',async t=>{
 const {e,s}=open(t,false);
 assert.equal(e.supportsDiagnostics,false);
 await ask(e);assert.equal(s.last('diagnostics'),undefined);
 s.emit({type:'role',role:'writer',capabilities:{diagnostics:true}});
 assert.equal(e.supportsDiagnostics,true);
 const count=s.sent.length;
 assert.equal(await ask(e,text+'changed'),undefined);
 assert.equal(s.sent.length,count);
 s.emit({type:'state',name:'Main.java',text,rev:4});
 const good=ask(e);const r=s.last('diagnostics');
 assert.equal(r.rev,4);
 assert.equal(s.sent.at(-1).op,'diagnostics');assert.equal(s.sent.length,count+1);
 s.emit({type:'result',id:r.id,rev:4,data:[]});assert.deepEqual(await good,[]);
});
test('late, unavailable or null responses do not clear or mark the main editor unavailable',async t=>{
 const {e,s}=open(t);
 for(const detail of [{type:'result',rev:2,data:[{message:'stale'}]},{type:'result',rev:3,data:null},{type:'unavailable',reason:'analysis'}]){
  const d=ask(e);s.emit({id:s.last('diagnostics').id,...detail});
  assert.equal(await d,undefined);assert.equal(e.analysisUnavailable,false);
 }
 const next=ask(e);const id=s.last('diagnostics').id;
 s.emit({type:'role',role:'reader',capabilities:{diagnostics:true}});
 assert.deepEqual(s.last('cancel'),{op:'cancel',id});
 s.emit({type:'result',id,rev:3,data:[{message:'late'}]});
 assert.equal(await next,undefined);assert.equal(e.supportsDiagnostics,false);
});
test('completion preempts background diagnostic; no more diagnostic traffic until it finishes',async t=>{
 const {e,s}=open(t);
 const diag=ask(e);const id=s.last('diagnostics').id;
 const completion=e.ask('Main.java',text,0,'completion');
 const request=s.last('completion');
 assert.deepEqual(s.sent.slice(-2).map(({op})=>op),['cancel','completion']);
 assert.deepEqual(s.last('cancel'),{op:'cancel',id});assert.equal(await diag,undefined);
 const before=s.sent.length;assert.equal(await ask(e),undefined);assert.equal(s.sent.length,before);
 s.emit({type:'result',id:request.id,data:[{label:'class'}]});
 assert.deepEqual(await completion,[{label:'class'}]);
 const newDiag=ask(e);const newId=s.last('diagnostics').id;
 s.emit({type:'result',id:newId,rev:3,data:[{message:'real synthetic result'}]});
 assert.deepEqual(await newDiag,[{message:'real synthetic result'}]);
});
test('same-file edits, sibling changes and AbortSignal cancel exactly one current request',async t=>{
 const {e,s}=open(t);
 const ctl=new AbortController(),a=ask(e,text,ctl.signal);const idA=s.last('diagnostics').id;
 ctl.abort();assert.deepEqual(s.last('cancel'),{op:'cancel',id:idA});assert.equal(await a,undefined);
 const b=ask(e),idB=s.last('diagnostics').id;
 e.context([{name:'Other.java',content:'class Other{}'}]);
 assert.deepEqual(s.last('cancel'),{op:'cancel',id:idB});assert.equal(await b,undefined);
 const c=ask(e),idC=s.last('diagnostics').id;
 e.set('Main.java',text+' edit');assert.deepEqual(s.last('cancel'),{op:'cancel',id:idC});
 assert.equal(await c,undefined);
 s.emit({type:'result',id:idC,rev:3,data:[]});
 assert.equal(e.analysisUnavailable,false);
});
