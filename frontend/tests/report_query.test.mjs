import test from 'node:test';
import assert from 'node:assert/strict';
import {ReportQuery} from '../src/lib/reportQuery.ts';

function section(){
 const query=new ReportQuery();
 const state={value:null,error:'',loading:false};
 const load=read=>query.load(read,value=>state.value=value,error=>state.error=error,loading=>state.loading=loading);
 return {query,state,load};
}

test('report and schedule requests have independent results and errors',async()=>{
 const reports=section(),schedules=section();
 await Promise.all([reports.load(async()=>{throw new Error('reports unavailable');}),schedules.load(async()=>['weekly'])]);
 assert.deepEqual(reports.state,{value:null,error:'reports unavailable',loading:false});
 assert.deepEqual(schedules.state,{value:['weekly'],error:'',loading:false});
 await reports.load(async()=>['report']);
 assert.deepEqual(reports.state,{value:['report'],error:'',loading:false});
 assert.deepEqual(schedules.state,{value:['weekly'],error:'',loading:false});
});

test('an obsolete page response cannot overwrite the latest page',async()=>{
 const reports=section();let resolve,signal;
 const old=reports.load(s=>{signal=s;return new Promise(r=>resolve=r);});
 await reports.load(async()=>['latest']);
 assert.equal(signal.aborted,true);resolve(['old']);await old;
 assert.deepEqual(reports.state,{value:['latest'],error:'',loading:false});
});

test('an obsolete failure cannot clear another active request loading state',async()=>{
 const reports=section();let reject,resolve;
 const old=reports.load(()=>new Promise((_,r)=>reject=r));
 const next=reports.load(()=>new Promise(r=>resolve=r));
 reject(new Error('obsolete'));await old;
 assert.deepEqual(reports.state,{value:null,error:'',loading:true});
 resolve(['latest']);await next;
 assert.deepEqual(reports.state,{value:['latest'],error:'',loading:false});
});

test('cancelling a section prevents late results without interrupting another section',async()=>{
 const reports=section(),schedules=section();let resolve,signal;
 const pending=reports.load(s=>{signal=s;return new Promise(r=>resolve=r);});
 reports.query.cancel();
 await schedules.load(async()=>['monthly']);
 assert.equal(signal.aborted,true);resolve(['old']);await pending;
 assert.equal(reports.state.value,null);assert.equal(reports.state.error,'');
 assert.deepEqual(schedules.state,{value:['monthly'],error:'',loading:false});
});
