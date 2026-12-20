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
test('preempted current snapshot resumes once, no diagnostics while foreground is in flight',async t=>{
 const {e,s}=open(t);
 const diag=ask(e),id=s.last('diagnostics').id;
 const primary=e.ask('Main.java',text,0,'completion'),completionID=s.last('completion').id;
 assert.deepEqual(s.sent.slice(-2).map(({op})=>op),['cancel','completion']);
 assert.deepEqual(s.last('cancel'),{op:'cancel',id});
 s.emit({type:'result',id,rev:3,data:[{message:'late old'}]});
 const requests=()=>s.sent.filter(x=>x.op==='diagnostics');
 assert.equal(requests().length,1);
 s.emit({type:'result',id:completionID,data:[{label:'class'}]});
 assert.deepEqual(await primary,[{label:'class'}]);await Promise.resolve();
 assert.equal(requests().length,2);const resumed=s.last('diagnostics');
 assert.equal(resumed.rev,3);assert.notEqual(resumed.id,id);
 s.emit({type:'result',id:resumed.id,rev:3,data:[{message:'current'}]});
 assert.deepEqual(await diag,[{message:'current'}]);assert.equal(requests().length,2);
});
test('new request replaces a waiting intent, then second foreground win does not schedule another retry',async t=>{
 const {e,s}=open(t); const original=ask(e);
 const foreground=e.ask('Main.java',text,0,'completion'),first=s.last('completion').id;
 const before=s.sent.length;const latest=ask(e);
 assert.equal(s.sent.length,before,'no emit while busy');
 s.emit({type:'result',id:first,data:[]});await foreground;assert.equal(await original,undefined);
 const requests=()=>s.sent.filter(x=>x.op==='diagnostics');
 assert.equal(requests().length,2);
 const next=e.ask('Main.java',text,0,'completion'),second=s.last('completion').id;
 assert.equal(await latest,undefined,'the deferred request has used its one foreground resume');
 s.emit({type:'result',id:second,data:[]});await next;await Promise.resolve();
 assert.equal(requests().length,2);
});
test('abort or auth/socket change while waiting cannot resume an old snapshot',async t=>{
 const {e,s}=open(t);const ctl=new AbortController(),diag=ask(e,text,ctl.signal);
 const pending=e.ask('Main.java',text,0,'completion'),completionID=s.last('completion').id;
 ctl.abort();assert.equal(await diag,undefined);
 s.emit({type:'role',role:'reader',capabilities:{diagnostics:true}});assert.equal(await pending,undefined);
 assert.equal(s.sent.filter(x=>x.op==='diagnostics').length,1);
 assert.equal(s.last('completion').id,completionID);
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
