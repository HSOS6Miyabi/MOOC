import assert from 'node:assert/strict';
import test from 'node:test';
import {subscribeAccessEvents} from '../src/lib/accessEvents.ts';

test('access SSE reconciles with events and frees every timer/listener', () => {
  const saved = Object.fromEntries(['window','document','navigator','EventSource'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  const window = new EventTarget(), document = new EventTarget(), navigator = {onLine:true};
  document.visibilityState='visible';
  const timers=new Map();let seq=0;
  window.setTimeout=(fn,ms)=>{const id=++seq;timers.set(id,{fn,ms});return id;};
  window.clearTimeout=id=>timers.delete(id);
  const connections=[];
  class MockEventSource extends EventTarget{
    constructor(url){super();this.url=url;this.closed=false;connections.push(this);}
    close(){this.closed=true;}
    access(value){this.dispatchEvent(new MessageEvent('access',{data:JSON.stringify(value)}));}
  }
  for(const [name,value] of Object.entries({window,document,navigator,EventSource:MockEventSource})){
    Object.defineProperty(globalThis,name,{value,configurable:true,writable:true});
  }
  function runTimer(){const [id,step]=timers.entries().next().value;timers.delete(id);step.fn();}
  function page(type,persisted){const ev=new Event(type);Object.defineProperty(ev,'persisted',{value:persisted});window.dispatchEvent(ev);}
  try{
    const snapshots=[],topics=[],reconnects=[];let ended=0;
    const stop=subscribeAccessEvents((raw,reconnected)=>{snapshots.push(JSON.parse(raw));reconnects.push(reconnected);},()=>ended++,undefined,topic=>topics.push(topic));
    assert.equal(connections.length,1);
    assert.equal(connections[0].url,'/api/v1/access-events?permissions=true&site=true');
    connections[0].access({access_mode:'normal'});
    connections[0].dispatchEvent(new MessageEvent('site',{data:'{"topic":"admin_knowledge"}'}));
    connections[0].dispatchEvent(new MessageEvent('site',{data:'{"topic":"unregistered"}'}));
    assert.deepEqual(topics,['admin_knowledge']);
    assert.equal(timers.size,0,'an idle live stream never starts an HTTP refresh timer');
    connections[0].dispatchEvent(new Event('error'));
    assert(connections[0].closed);
    runTimer();
    connections[1].access({access_mode:'exam'});
    assert.deepEqual(snapshots,[{access_mode:'normal'},{access_mode:'exam'}]);
    assert.deepEqual(reconnects,[false,true]);
    page('pagehide',true);
    assert(connections[1].closed);
    assert.equal(timers.size,0);
    page('pageshow',true);
    assert.equal(connections.length,3);
    connections[2].dispatchEvent(new MessageEvent('session',{data:'{}'}));
    assert.equal(ended,1);
    assert(connections[2].closed);
    window.dispatchEvent(new Event('online'));
    assert.equal(connections.length,3,'revoked subscribers do not reconnect');
    stop();assert.equal(timers.size,0);
  }finally{
    for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key];}
  }
});
