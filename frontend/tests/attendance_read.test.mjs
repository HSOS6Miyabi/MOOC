import test from 'node:test';
import assert from 'node:assert/strict';
import {AttendanceReadTimeout,withAttendanceReadTimeout} from '../src/lib/attendanceRead.ts';

test('successful reads return their value and release the timeout',async()=>{
 const parent=new AbortController();let child;
 assert.equal(await withAttendanceReadTimeout(parent.signal,async signal=>{child=signal;return 42;},20),42);
 await new Promise(resolve=>setTimeout(resolve,30));
 assert.equal(child.aborted,false);
});

test('a stalled read times out even when the transport does not settle',async()=>{
 const parent=new AbortController();let child;
 await assert.rejects(withAttendanceReadTimeout(parent.signal,signal=>{child=signal;return new Promise(()=>{});},10),AttendanceReadTimeout);
 assert.equal(child.aborted,true);
 assert.equal(parent.signal.aborted,false);
});

test('cancellation aborts the read without reporting a timeout',async()=>{
 const parent=new AbortController();let child,started;
 const ready=new Promise(resolve=>{started=resolve;});
 const reading=withAttendanceReadTimeout(parent.signal,signal=>{child=signal;started();return new Promise(()=>{});},1000);
 await ready;
 parent.abort();
 await assert.rejects(reading,error=>error.name==='AbortError');
 assert.equal(child.aborted,true);
});

test('an already cancelled operation never starts a read',async()=>{
 const parent=new AbortController();parent.abort();
 let calls=0;
 await assert.rejects(withAttendanceReadTimeout(parent.signal,async()=>{calls++;return true;}),error=>error.name==='AbortError');
 assert.equal(calls,0);
});
