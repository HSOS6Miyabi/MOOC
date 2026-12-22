import assert from 'node:assert/strict';
import test from 'node:test';
// The existing CI entry runs both access-stream suites.
import './access_events.test.mjs';
import {subscribeAccessEvents} from '../src/lib/accessEvents.ts';
import {subscribeAttemptGradeEvents} from '../src/lib/attemptGradeEvents.ts';

function fixture(t){
 let time=0,id=0;
 const timers=new Map(),sources=[];
 const win=new EventTarget(),doc=new EventTarget(),network={onLine:true};
 doc.visibilityState='visible';
 const before=Object.getOwnPropertyDescriptors(globalThis),now=Date.now;
 const element={window:win,document:doc,navigator:network,EventSource:class extends EventTarget{
  constructor(url){super();this.url=url;this.closed=false;sources.push(this);}
  close(){this.closed=true;}
  emit(type){this.dispatchEvent(new MessageEvent(type,{data:'{}'}));}
 }};
 for(const [key,value] of Object.entries(element))Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
 Date.now=()=>time;
 t.after(()=>{Date.now=now;for(const key of Object.keys(element)){if(before[key])Object.defineProperty(globalThis,key,before[key]);else delete globalThis[key];}});
 win.setTimeout=(fn,ms)=>{timers.set(++id,{fn,at:time+ms});return id;};
 win.clearTimeout=token=>timers.delete(token);
 function advance(ms){
  const end=time+ms;
  while(true){
   const next=[...timers.entries()].sort((a,b)=>a[1].at-b[1].at)[0];
   if(!next||next[1].at>end)break;
   timers.delete(next[0]);time=next[1].at;next[1].fn();
  }
  time=end;
 }
 return {win,network,sources,timers,advance,last:()=>sources.at(-1)};
}

test('access short successful-looking flaps exhaust the budget; explicit online recovers but session revoke wins',t=>{
 const f=fixture(t);let updates=0,ended=0;
 const stop=subscribeAccessEvents(()=>updates++,()=>ended++);
 const delays=[350,1000,2500,5000,8000];
 for(let i=0;i<6;i++){
  const stream=f.last();
  stream.emit('permissions');stream.emit('error');
  assert(stream.closed);
  stream.emit('access');
  if(i<delays.length){const before=f.sources.length;f.advance(delays[i]);assert.equal(f.sources.length,before+1);}
 }
 assert.equal(updates,6);
 f.advance(60_000);assert.equal(f.sources.length,6);assert.equal(f.timers.size,0);
 f.win.dispatchEvent(new Event('online'));
 assert.equal(f.sources.length,7);
 f.last().emit('access');f.last().emit('session');f.last().emit('access');
 f.win.dispatchEvent(new Event('online'));f.advance(60_000);
 assert.equal(updates,7);assert.equal(ended,1);assert.equal(f.sources.length,7);
 stop();assert.equal(f.timers.size,0);
});

test('grade recovers across repeated long stable connections and has immediate cleanup',t=>{
 const f=fixture(t);let updated=0,unavailable=0;
 const feed=subscribeAttemptGradeEvents('q',()=>updated++,()=>assert.fail('unexpected revoke'),()=>unavailable++);
 for(let i=0;i<5;i++){
  const previous=f.last();
  previous.emit('attempt');f.advance(31_000);previous.emit('error');previous.emit('attempt');
  const count=f.sources.length;
  f.advance(349);assert.equal(f.sources.length,count);
  f.advance(1);assert.equal(f.sources.length,count+1);
 }
 assert.equal(updated,5);assert.equal(unavailable,0);
 feed.stop();f.advance(60_000);assert.equal(f.sources.length,6);assert.equal(f.timers.size,0);
});

test('grade bounded flap exhaustion recovers with online or manual, never after revoke',t=>{
 const f=fixture(t);let updated=0,revoked=0,unavailable=0,ready=0;
 const feed=subscribeAttemptGradeEvents('q',()=>updated++,()=>revoked++,()=>unavailable++,()=>ready++);
 const delays=[350,1000,2500];
 for(const method of ['online','manual']){
  const baseline=f.sources.length;
  for(let i=0;i<4;i++){
   const stream=f.last();
   stream.emit('attempt');stream.emit('error');stream.emit('attempt');
   if(i<delays.length)f.advance(delays[i]);
  }
  f.advance(60_000);assert.equal(f.sources.length,baseline+3);
  if(method==='online')f.win.dispatchEvent(new Event('online'));
  else assert.equal(feed.reconnect(),true);
  assert.equal(f.sources.length,baseline+4);
 }
 const current=f.last();current.emit('attempt');current.emit('revoked');current.emit('attempt');
 assert.equal(feed.reconnect(),false);f.win.dispatchEvent(new Event('online'));f.advance(60_000);
 assert.equal(updated,9);assert.equal(ready,9);assert.equal(revoked,1);assert.equal(unavailable,2);
 assert.equal(f.timers.size,0);assert.equal(f.sources.length,9);assert(current.closed);
});

test('access rechecks once after a failed replacement, not on initial loss or every retry',t=>{
 const f=fixture(t);let interrupted=0,ended=0;
 const stop=subscribeAccessEvents(()=>{},()=>ended++,undefined,undefined,()=>interrupted++);
 const current=f.last();current.emit('access');current.emit('error');current.emit('error');
 assert.equal(interrupted,0,'an ordinary first loss can recover with a snapshot');
 f.advance(350);const failed=f.last();failed.emit('error');failed.emit('error');
 assert.equal(interrupted,1,'one /me check after a real replacement failure');
 f.advance(1_000);f.last().emit('error');f.advance(2_500);f.last().emit('error');
 assert.equal(interrupted,1,'more failed transport attempts do not recheck again');
 f.advance(5_000);f.last().emit('access');f.advance(31_000);
 f.last().emit('error');f.advance(350);f.last().emit('access');
 assert.equal(interrupted,1,'a healthy replacement requires no additional check');
 f.last().emit('error');f.advance(1_000);f.last().emit('error');
 assert.equal(interrupted,2,'a later independent outage gets a new budget of one');
 f.advance(2_500);f.last().emit('session');f.last().emit('error');f.advance(60_000);
 assert.equal(ended,1);assert.equal(interrupted,2);assert.equal(f.timers.size,0);
 stop();
});
