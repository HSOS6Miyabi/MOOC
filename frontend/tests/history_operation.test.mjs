import test from 'node:test';
import assert from 'node:assert/strict';
import {HistoryOperation} from '../src/lib/historyOperation.ts';

test('history actions exclude concurrent operations until completion',()=>{
 const operation=new HistoryOperation();
 const first=operation.begin();
 assert(first);
 assert(operation.active);
 assert.equal(operation.begin(),null);
 assert(operation.isCurrent(first));
 assert(operation.finish(first));
 assert(!operation.active);
 const second=operation.begin();
 assert(second&&second!==first);
 assert(!operation.finish(first));
 assert(operation.isCurrent(second));
 assert(operation.finish(second));
 assert(!operation.active);
});

test('leaving a conversation cancels its operation and late completion cannot release a newer operation',()=>{
 const operation=new HistoryOperation();
 const first=operation.begin();
 assert(first);
 assert(operation.cancel());
 assert(first.signal.aborted);
 assert(!operation.isCurrent(first));
 const second=operation.begin();
 assert(second);
 assert(!operation.finish(first));
 assert(operation.isCurrent(second));
 assert(operation.finish(second));
 assert(!operation.cancel());
});
