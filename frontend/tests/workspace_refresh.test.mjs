import test from 'node:test';
import assert from 'node:assert/strict';
import {scheduleWorkspaceRefresh} from '../src/lib/workspaceRefresh.ts';

const now=Date.parse('2026-12-10T10:00:00Z');
const task={id:'task',class_id:'class',title:'作业',mode:'homework',published:true,my_role:'student',opens_at:null,closes_at:null,allow_late:false,late_until:null,max_attempts:2,evaluation_started:false,attempt_count:1,pending_grading:0,graded_count:0,submitted_count:0,working_count:1,submitted_students:0,working_deadline:new Date(now+1000).toISOString()};

test('an expired working attempt schedules a refresh, an active attempt does not',t=>{
 t.mock.timers.enable({apis:['setTimeout']});let calls=0;
 const refresh=()=>calls++;
 assert.equal(scheduleWorkspaceRefresh([task],now,false,refresh),undefined);
 scheduleWorkspaceRefresh([task],now+1000,false,refresh);
 t.mock.timers.tick(4999);assert.equal(calls,0);t.mock.timers.tick(1);assert.equal(calls,1);
});

test('one refresh is scheduled for multiple finalizing attempts and stops when submitted',t=>{
 t.mock.timers.enable({apis:['setTimeout']});let calls=0;const refresh=()=>calls++;
 scheduleWorkspaceRefresh([task,{...task,id:'second'}],now+1000,false,refresh);
 t.mock.timers.tick(5000);assert.equal(calls,1);
 assert.equal(scheduleWorkspaceRefresh([{...task,working_count:0,submitted_count:1,pending_grading:1}],now+1000,false,refresh),undefined);
 assert.equal(scheduleWorkspaceRefresh([task],now+1000,true,refresh),undefined);
 t.mock.timers.tick(20000);assert.equal(calls,1);
});

test('cancelling the timer on navigation prevents a new request',t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const cancel=scheduleWorkspaceRefresh([task],now+1000,false,()=>assert.fail('unexpected refresh'));
 cancel();t.mock.timers.tick(5000);
});
