import test from 'node:test';
import assert from 'node:assert/strict';
import {coalesceWorkspaceRefresh,subscribeWorkspaceRefresh} from '../src/lib/workspaceRefresh.ts';
import {taskStatus} from '../src/lib/taskWorkspace.ts';

const now=Date.parse('2026-12-10T10:00:00Z');
const task={id:'task',class_id:'class',title:'作业',mode:'homework',published:true,my_role:'student',opens_at:null,closes_at:null,allow_late:false,late_until:null,max_attempts:2,evaluation_started:false,attempt_count:1,pending_grading:0,graded_count:0,submitted_count:0,working_count:1,submitted_students:0,working_deadline:new Date(now+1000).toISOString()};
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function eventSourceFixture(t){
 const previous=Object.getOwnPropertyDescriptor(globalThis,'EventSource');
 const instances=[];
 class Mock extends EventTarget{
  constructor(url){super();this.url=url;this.closed=false;instances.push(this);}
  close(){this.closed=true;}
  emit(type){this.dispatchEvent(new MessageEvent(type,{data:'{}'}));}
 }
 Object.defineProperty(globalThis,'EventSource',{configurable:true,value:Mock});
 t.after(()=>{if(previous)Object.defineProperty(globalThis,'EventSource',previous);else delete globalThis.EventSource;});
 return instances;
}

test('the display clock distinguishes working, finalizing and committed submission; it does not schedule a network read',()=>{
 assert.equal(taskStatus(task,now),'working');
 assert.equal(taskStatus(task,now+1000),'finalizing');
 assert.equal(taskStatus({...task,working_count:0,submitted_count:1,pending_grading:1},now+1000),'submitted');
});

test('scoped SSE first ready is not a second GET; reconnect catches up once and session closes',t=>{
 const opened=eventSourceFixture(t);
 t.mock.timers.enable({apis:['setTimeout']});
 let updates=0,ended=0,ready=0,initial=0;
 const stop=subscribeWorkspaceRefresh('/workspace/tasks/events',{
  onInitialRead:()=>initial++,onRefresh:()=>updates++,onSessionEnd:()=>ended++,onReady:()=>ready++,
 });
 assert.equal(opened[0].url,'/api/v1/workspace/tasks/events');
 assert.equal(initial,0,'normal first read waits for the server subscription handshake');
 opened[0].emit('ready');opened[0].emit('ready');
 assert.equal(initial,1);assert.equal(ready,1);assert.equal(updates,0);
 t.mock.timers.tick(80000);assert.equal(updates,0);
 opened[0].emit('refresh');assert.equal(updates,1);
 opened[0].emit('error');assert(opened[0].closed);
 t.mock.timers.tick(350);assert.equal(opened.length,2);
 opened[0].emit('refresh');assert.equal(updates,1);
 opened[1].emit('ready');opened[1].emit('ready');assert.equal(updates,2);assert.equal(ready,2);
 opened[1].emit('session');assert.equal(ended,1);assert(opened[1].closed);
 opened[1].emit('refresh');opened[1].emit('error');t.mock.timers.tick(80000);
 assert.equal(initial,1);assert.equal(updates,2);assert.equal(opened.length,2);
 stop();
});

test('failed scope reconnects are bounded without polling or a guessed initial result',t=>{
 const opened=eventSourceFixture(t);
 t.mock.timers.enable({apis:['setTimeout']});
 let lost=0,initial=0;
 const stop=subscribeWorkspaceRefresh('/classes/only-class/insights/events',{
  onInitialRead:()=>initial++,
  onRefresh:()=>assert.fail('disconnection is not a refresh'),
  onSessionEnd:()=>assert.fail('network errors are not session logout'),
  onUnavailable:()=>lost++,
 });
 for(const delay of [350,1000,2500,5000,8000]){
  opened.at(-1).emit('error');t.mock.timers.tick(delay);
 }
 opened.at(-1).emit('error');
 t.mock.timers.tick(180000);
 assert.equal(opened.length,6);assert.equal(lost,1);assert.equal(initial,1,'failed reconnects never cause additional GETs');
 assert(opened.every(source=>source.closed));
 assert(opened.every(source=>source.url==='/api/v1/classes/only-class/insights/events'));
 stop();
});

test('handshake timeout permits one initial read and the next ready reconciles once',t=>{
 const opened=eventSourceFixture(t);
 t.mock.timers.enable({apis:['setTimeout']});
 let initial=0,updates=0;
 const stop=subscribeWorkspaceRefresh('/workspace/tasks/events',{
  onInitialRead:()=>initial++,onRefresh:()=>updates++,onSessionEnd:()=>assert.fail('unexpected session end'),
 });
 t.mock.timers.tick(11999);assert.equal(initial,0);
 t.mock.timers.tick(1);assert.equal(initial,1);assert(opened[0].closed);
 t.mock.timers.tick(350);assert.equal(opened.length,2);
 opened[1].emit('ready');opened[1].emit('ready');
 assert.equal(initial,1);assert.equal(updates,1);
 t.mock.timers.tick(65000);assert.equal(initial+updates,2);
 stop();
});

test('concurrent read and protected mutation coalesce invalidations; navigation discards queued work',async()=>{
 let blocked=true,reads=0,settle;
 const refresh=coalesceWorkspaceRefresh(()=>{reads++;return new Promise(resolve=>{settle=resolve;});},()=>blocked);
 refresh.request();refresh.request();await tick();assert.equal(reads,0);
 blocked=false;refresh.flush();await tick();assert.equal(reads,1);
 refresh.request();refresh.request();await tick();assert.equal(reads,1);
 settle();await tick();assert.equal(reads,2);
 refresh.request();refresh.stop();settle();await tick();
 assert.equal(reads,2);
});
