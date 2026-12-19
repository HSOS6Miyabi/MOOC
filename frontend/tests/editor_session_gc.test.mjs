import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';

const text=readFileSync(new URL('../src/lib/editorSession.ts',import.meta.url),'utf8');
const js=ts.transpileModule(text,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {EditorSession}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
const scope={kind:'attempts',id:'synthetic-attempt',question:'coding'};
const filename='Main.java',textValue='class Main {}';

function rig(t){
 let clock=100,seq=0;
 const timers=new Map(),listeners=new Map(),sockets=[],storage=new Map();
 const override=(name,value)=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,name);
  Object.defineProperty(globalThis,name,{value,writable:true,configurable:true});
  t.after(()=>previous?Object.defineProperty(globalThis,name,previous):delete globalThis[name]);
 };
 const originalNow=Date.now;Date.now=()=>clock;t.after(()=>{Date.now=originalNow;});
 const set=(callback,delay)=>{const id=++seq;timers.set(id,{callback,due:clock+delay});return id;};
 const clear=id=>timers.delete(id);
 override('setTimeout',set);override('clearTimeout',clear);override('window',{setTimeout:set,clearTimeout:clear});
 override('location',{protocol:'http:',host:'127.0.0.1'});
 override('sessionStorage',{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)});
 override('addEventListener',(name,fn)=>{if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn);});
 override('removeEventListener',(name,fn)=>listeners.get(name)?.delete(fn));
 class Socket{
  static OPEN=1;
  readyState=0; messages=[]; closes=0;
  constructor(){sockets.push(this);}
  send(raw){assert.equal(this.readyState,1);this.messages.push(JSON.parse(raw));}
  ready(role='writer'){
   this.readyState=1;this.onopen?.();
   this.receive({type:'ready',role,ticket:'resume-synthetic',capabilities:{diagnostics:true}});
  }
  receive(message){this.onmessage?.({data:JSON.stringify(message)});}
  drop(code=1006){this.readyState=3;this.onclose?.({code});}
  close(){this.closes++;this.drop(1000);}
 }
 override('WebSocket',Socket);
 function advance(delta){
  const deadline=clock+delta;
  while(timers.size){
   const next=[...timers].sort((a,b)=>a[1].due-b[1].due)[0];
   if(next[1].due>deadline)break;
   timers.delete(next[0]);clock=next[1].due;next[1].callback();
  }
  clock=deadline;
 }
 const dispatch=(name,event={})=>{for(const fn of [...(listeners.get(name)??[])])fn(event);};
 const session=new EditorSession(scope,()=>{});
 t.after(()=>session.close());
 function acknowledged(){
  const socket=sockets.at(-1);
  socket.ready();
  session.set(filename,textValue);
  socket.receive({type:'state',name:filename,rev:1,text:textValue});
  return socket;
 }
 return {session,advance,timers,listeners,sockets,dispatch,storage,acknowledged};
}

test('an explicit close settles pending work and removes source, timers, callbacks and listeners',async t=>{
 const r=rig(t),socket=r.acknowledged();
 const work=r.session.ask(filename,textValue,0,'hover');
 assert.equal(socket.messages.at(-1).op,'hover');
 r.session.close();
 assert.equal(await work,undefined);
 assert.equal(r.session.state(filename),undefined);
 assert.equal(socket.onclose,null);
 assert.equal(r.timers.size,0);
 assert.ok([...r.listeners.values()].every(group=>!group.size));
 r.dispatch('online');r.advance(90_000);
 assert.equal(r.sockets.length,1);
});

test('unanswered handshakes stop within a bounded reconnect window',t=>{
 const r=rig(t);
 r.advance(30_000);
 assert.ok(r.sockets.length>1&&r.sockets.length<6);
 assert.ok(r.sockets.every(s=>s.closes===1));
 const calls=r.sockets.length;
 r.advance(120_000);assert.equal(r.sockets.length,calls);assert.equal(r.timers.size,0);
 r.dispatch('online');assert.equal(r.sockets.length,calls+1);
});

test('policy close drops pending diagnostics and refuses automated reconnect',async t=>{
 const r=rig(t),socket=r.acknowledged();
 const diagnostics=r.session.ask(filename,textValue,0,'diagnostics');
 assert.equal(socket.messages.at(-1).op,'diagnostics');
 socket.drop(1008);
 assert.equal(await diagnostics,undefined);
 assert.equal(r.session.supportsDiagnostics,false);
 assert.equal(r.storage.size,0);
 r.dispatch('online');r.advance(60_000);
 assert.equal(r.sockets.length,1);assert.equal(r.timers.size,0);
});

test('pagehide suspends a cached page and pageshow opens a single fresh socket',async t=>{
 const r=rig(t),socket=r.acknowledged();
 const work=r.session.ask(filename,textValue,0,'hover');
 r.dispatch('pagehide',{persisted:true});
 assert.equal(await work,undefined);
 r.dispatch('online');r.advance(60_000);
 assert.equal(r.sockets.length,1);
 assert.equal(socket.closes,1);
 assert.equal(r.timers.size,0);
 r.dispatch('pageshow',{persisted:true});r.dispatch('pageshow',{persisted:true});
 assert.equal(r.sockets.length,2);
 assert.ok(r.session.state(filename));
 r.dispatch('pagehide',{persisted:false});
 r.dispatch('pageshow',{persisted:true});r.advance(60_000);
 assert.equal(r.sockets.length,2);
 assert.equal(r.session.state(filename),undefined);
});

test('writer downgrade settles in-flight RPCs and discards old results',async t=>{
 const r=rig(t),socket=r.acknowledged();
 const work=r.session.ask(filename,textValue,0,'hover');
 const id=socket.messages.at(-1).id;
 socket.receive({type:'role',role:'reader',capabilities:{diagnostics:true}});
 socket.receive({type:'result',id,rev:1,data:'stale'});
 assert.equal(await work,undefined);
 assert.equal(r.session.role,'reader');
 assert.equal(r.session.supportsDiagnostics,false);
});
