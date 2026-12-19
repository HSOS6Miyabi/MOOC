import test from 'node:test';
import assert from 'node:assert/strict';
import {judgeProgress,terminalJob} from '../src/lib/jobStatus.ts';
import {readTrial,teacherTrial} from '../src/lib/teacherTrial.ts';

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

test('a resumed teacher ticket does not claim queued, and compile error remains a terminal result',async t=>{
 const requests=[],labels=[],phases=[];
 t.mock.method(globalThis,'fetch',async(path,init)=>{
  requests.push([path,init.method]);
  return Response.json(init.method==='POST'?{job_id:'test-ticket'}:{status:'completed',result:{status:'compile_error'}});
 });
 const result=await teacherTrial('fixture-assessment',{revision:1,run_question:'q1'},state=>labels.push(state),stage=>phases.push(stage.phase));
 assert.deepEqual(labels,['已收到试运行编号，正在查询状态']);
 assert.deepEqual(phases,['checking','finished']);
 assert.deepEqual(result,{status:'compile_error'});
 assert.deepEqual(requests,[['/api/v1/assessments/fixture-assessment/trial','POST'],['/api/v1/jobs/test-ticket','GET']]);
});

test('teacher polling reports actual queue and worker states, and ignores a spurious compile phase or percentage',async t=>{
 const statuses=[{status:'queued',progress:0},{status:'running',progress:0},
  {status:'compiling',progress:.85},{status:'completed',updated_at:'2026-12-19T07:18:00Z',result:{status:'completed'}}];
 const labels=[],phases=[],completed=[];
 t.mock.method(globalThis,'fetch',async(path,init)=>{
  assert.deepEqual([path,init.method],['/api/v1/jobs/readonly-ticket','GET']);
  return Response.json(statuses.shift());
 });
 assert.deepEqual(await readTrial('readonly-ticket',state=>labels.push(state),timestamp=>completed.push(timestamp),stage=>phases.push(stage.phase)),{status:'completed'});
 assert.deepEqual(labels,['排队中，等待判题节点','判题节点已接单，等待结果','任务状态暂不可用']);
 assert.deepEqual(phases,['queued','worker_claimed','unavailable','finished']);
 assert.deepEqual(completed,['2026-12-19T07:18:00Z']);
 assert.equal(statuses.length,0);
});

test('teacher polling does not relabel worker failure or cancellation as compiler errors',async t=>{
 const responses=[{status:'failed'},{status:'cancelled',error:'已取消此任务'}];
 t.mock.method(globalThis,'fetch',async()=>Response.json(responses.shift()));
 await assert.rejects(()=>readTrial('job-failed',()=>assert.fail('unexpected running state')),/运行任务未完成/);
 await assert.rejects(()=>readTrial('job-cancelled',()=>assert.fail('unexpected running state')),/已取消此任务/);
});
