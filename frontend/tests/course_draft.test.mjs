import test from 'node:test';
import assert from 'node:assert/strict';
import {archivedDraftKey,draftChanged,draftHistory} from '../src/lib/courseDraft.ts';
test('opening an unchanged course does not create an autosave',()=>{
 const original={title:'服务器版本',body_markdown:'正文'};
 assert.equal(draftChanged(original,{...original}),false);
 assert.equal(draftChanged(original,{...original,body_markdown:'草稿'}),true);
 assert.equal(draftChanged(null,original),false);
});
test('history records are isolated from active drafts and other courses',()=>{
 const key='user:collection:item',first='2026-12-01T10:00:00.000Z',second='2026-12-02T10:00:00.000Z';
 const data=new Map([[key,'{}'],[archivedDraftKey(key,first),JSON.stringify({updated_at:first})],[archivedDraftKey(key,second),JSON.stringify({updated_at:second})],[archivedDraftKey('another',second),JSON.stringify({updated_at:second})]]);
 const storage={length:data.size,key:i=>[...data.keys()][i],getItem:k=>data.get(k)};
 assert.deepEqual(draftHistory(storage,key),[{key:archivedDraftKey(key,second),updated_at:second},{key:archivedDraftKey(key,first),updated_at:first}]);
});
