'use strict';
import test from 'node:test';
import assert from 'node:assert/strict';
import {judgeProgress,terminalJob} from '../src/lib/jobStatus.ts';
import {readTrial,teacherTrial} from '../src/lib/teacherTrial.ts';

function mockEvents(t,scenarios){
 const opened=[],saved=Object.getOwnPropertyDescriptor(globalThis,'EventSource');
 class FixtureEventSource extends EventTarget {
  constructor(url){
   super();
   opened.push(String(url));
   const values=scenarios.shift();
   assert(Array.isArray(values),'unexpected EventSource: '+url);
   this.closed=false;
   queueMicrotask(()=>{
    if(this.closed)return;
    const ready=new Event('open');
    this.onopen?.(ready);this.dispatchEvent(ready);
    for(const value of values){
     if(this.closed)return;
     if(value===null){
      const error=new Event('error');
      this.onerror?.(error);this.dispatchEvent(error);
     }else this.dispatchEvent(new MessageEvent('job',{data:JSON.stringify(value)}));
    }
   });
  }
  close(){this.closed=true;}
 }
 Object.defineProperty(globalThis,'EventSource',{value:FixtureEventSource,configurable:true,writable:true});
 t.after(()=>{if(saved)Object.defineProperty(globalThis,'EventSource',saved);else delete globalThis.EventSource;});
 return opened;
}

test('only a leased worker is inferred from running, and completion means a result, not a passing verdict',()=>{
 assert.equal(judgeProgress('queued').phase,'queued');
 assert.deepEqual(judgeProgress('running'),{phase:'worker_claimed',label:'判题节点已接单，等待结果',terminal:false});
 assert.deepEqual(judgeProgress('completed'),{phase:'finished',label:'已收到运行结果',terminal:true});
 assert.equal(judgeProgress('failed').phase,'failed');
 assert.equal(judgeProgress('cancelled').phase,'cancelled');
 for(const s of ['queued','running'])assert.equal(terminalJob(s),false);
 for(const s of ['completed','failed','cancelled'])assert.equal(terminalJob(s),true);
 for(const s of [undefined,null,'','compiling','executing','__proto__','constructor',{status:'running',progress:.5}]){
  assert.deepEqual(judgeProgress(s),{phase:'unavailable',label:'任务状态暂不可用',terminal:false});
 }
});

test('a teacher ticket does not claim queued, and compile error remains a terminal result',async t=>{
 const opened=mockEvents(t,[[{status:'completed',result:{status:'compile_error'}}]]);
 const requests=[],labels=[],phases=[];
 t.mock.method(globalThis,'fetch',async(path,init)=>{
  requests.push([path,init.method]);
  assert.equal(init.method,'POST');
  return Response.json({job_id:'test-ticket'});
 });
 const result=await teacherTrial('fixture-assessment',{revision:1,run_question:'q1'},state=>labels.push(state),stage=>phases.push(stage.phase));
 assert.deepEqual(labels,['已收到试运行编号，正在查询状态']);
 assert.deepEqual(phases,['checking','finished']);
 assert.deepEqual(result,{status:'compile_error'});
 assert.deepEqual(requests,[['/api/v1/assessments/fixture-assessment/trial','POST']]);
 assert.deepEqual(opened,['/api/v1/jobs/test-ticket/events']);
});

test('teacher SSE reports actual queue and worker states, ignoring a spurious compile phase or percentage',async t=>{
 const statuses=[{status:'queued',progress:0},{status:'running',progress:0},
  {status:'compiling',progress:.85},{status:'completed',updated_at:'2026-12-19T07:18:00Z',result:{status:'completed'}}];
 const opened=mockEvents(t,[statuses]);
 const labels=[],phases=[],completed=[];
 t.mock.method(globalThis,'fetch',async()=>assert.fail('healthy SSE must not poll job status'));
 assert.deepEqual(await readTrial('readonly-ticket',state=>labels.push(state),timestamp=>completed.push(timestamp),stage=>phases.push(stage.phase)),{status:'completed'});
 assert.deepEqual(labels,['排队中，等待判题节点','判题节点已接单，等待结果']);
 assert.deepEqual(phases,['queued','worker_claimed','finished']);
 assert.deepEqual(completed,['2026-12-19T07:18:00Z']);
 assert.deepEqual(opened,['/api/v1/jobs/readonly-ticket/events']);
});

test('teacher SSE does not relabel worker failure or cancellation as compiler errors',async t=>{
 const opened=mockEvents(t,[[{status:'failed'}],[{status:'cancelled',error:'已取消此任务'}]]);
 t.mock.method(globalThis,'fetch',async()=>assert.fail('terminal stream state must not need GET'));
 await assert.rejects(()=>readTrial('job-failed',()=>assert.fail('unexpected running state')),/运行任务未完成/);
 await assert.rejects(()=>readTrial('job-cancelled',()=>assert.fail('unexpected running state')),/已取消此任务/);
 assert.deepEqual(opened,['/api/v1/jobs/job-failed/events','/api/v1/jobs/job-cancelled/events']);
});

test('explicit retry after a disconnected teacher stream reuses the known ticket instead of a second POST',async t=>{
 const opened=mockEvents(t,[...Array.from({length:6},()=>[null]),[{status:'completed',result:{status:'accepted'}}]]);
 const requests=[];
 t.mock.method(globalThis,'fetch',async(path,init)=>{
  requests.push([path,init.method]);
  return init.method==='POST'?Response.json({job_id:'retry-known-ticket'}):
   Response.json({error:'本次暂时无权限读取任务'}, {status:403});
 });
 const body={revision:1,run_question:'same-source'};
 await assert.rejects(()=>teacherTrial('fixture-retry',body,()=>{}),/本次暂时无权限读取任务/);
 assert.deepEqual(await teacherTrial('fixture-retry',body,()=>{}),{status:'accepted'});
 assert.deepEqual(opened,Array(7).fill('/api/v1/jobs/retry-known-ticket/events'));
 assert.deepEqual(requests,[['/api/v1/assessments/fixture-retry/trial','POST'],['/api/v1/jobs/retry-known-ticket','GET']]);
});
