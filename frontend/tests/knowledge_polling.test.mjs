import test from 'node:test';
import assert from 'node:assert/strict';
import {scheduleIndexRefresh} from '../src/lib/knowledgePolling.ts';

const queued={queued:1};

test('automatic refresh waits until the previous request has finished',t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let count=0;
 const refresh=()=>count++;
 const cleanup=scheduleIndexRefresh('local',false,false,queued,refresh);
 t.mock.timers.tick(4999);
 assert.equal(count,0);
 t.mock.timers.tick(1);
 assert.equal(count,1);
 cleanup();
 assert.equal(scheduleIndexRefresh('local',true,false,queued,refresh),undefined);
 t.mock.timers.tick(20000);
 assert.equal(count,1);
 scheduleIndexRefresh('local',false,false,{running:1},refresh);
 t.mock.timers.tick(5000);
 assert.equal(count,2);
});

test('refresh stops on navigation, while saving, or when indexing completes',t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const refresh=()=>assert.fail('unexpected refresh');
 const cleanup=scheduleIndexRefresh('local',false,false,queued,refresh);
 cleanup();
 assert.equal(scheduleIndexRefresh('dify',false,false,queued,refresh),undefined);
 assert.equal(scheduleIndexRefresh('local',false,true,queued,refresh),undefined);
 assert.equal(scheduleIndexRefresh('local',false,false,{ready:50,queued:0,running:0},refresh),undefined);
 assert.equal(scheduleIndexRefresh('local',false,false,{},refresh),undefined);
 assert.equal(scheduleIndexRefresh('local',false,false,undefined,refresh),undefined);
 t.mock.timers.tick(30000);
});

test('global indexing counts refresh even when the current page contains only ready files',t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let count=0;
 const page={items:[{index_status:'ready'}],summary:{ready:50,queued:2,running:1}};
 scheduleIndexRefresh('local',false,false,page.summary,()=>count++);
 t.mock.timers.tick(5000);
 assert.equal(count,1);
});
