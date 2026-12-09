import test from 'node:test';
import assert from 'node:assert/strict';
import {RECYCLE_SELECTION_LIMIT,updateRecycleSelection} from '../src/lib/recycleSelection.ts';
const rows=Array.from({length:110},(_,id)=>({id:String(id)}));
const key=row=>row.id;

test('selection across pages respects the server limit and retains previously selected rows',()=>{
 const first=updateRecycleSelection({},rows.slice(0,70),key,true);
 const second=updateRecycleSelection(first,rows.slice(70),key,true);
 assert.equal(Object.keys(second).length,RECYCLE_SELECTION_LIMIT);
 assert.deepEqual(Object.keys(second),rows.slice(0,100).map(key));
 assert.equal(Object.keys(first).length,70);
 assert.deepEqual(updateRecycleSelection(second,rows.slice(100),key,true),second);
});

test('deselecting frees capacity and duplicate rows do not count twice',()=>{
 const full=updateRecycleSelection({},rows,key,true);
 const reduced=updateRecycleSelection(full,[rows[0],rows[0],rows[1]],key,false);
 assert.equal(Object.keys(reduced).length,98);
 const next=updateRecycleSelection(reduced,[rows[2],rows[100],rows[100],rows[101]],key,true);
 assert.equal(Object.keys(next).length,100);
 assert.ok(next['100']&&next['101']);
 assert.ok(!next['0']&&!next['1']);
});
