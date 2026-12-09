import test from 'node:test';
import assert from 'node:assert/strict';
import {compareDiscussionComments,discussionQuery,mergeDiscussionAttachments,mergeDiscussionComments} from '../src/lib/discussionPage.ts';

const row=(id,created_at,body=id)=>({id,created_at,body});

test('older pages merge chronologically and retain database timestamp precision',()=>{
 const newest=[row('c','2026-12-09T00:00:00.000002+00:00'),row('b','2026-12-09T00:00:00.000001+00:00')];
 const oldest=[row('a','2026-12-09T09:00:00.000001+09:00'),row('z','2026-12-08T23:59:59.999999Z')];
 assert.deepEqual(mergeDiscussionComments(newest,oldest).map(x=>x.id),['z','a','b','c']);
});

test('refreshing one comment replaces only that comment and preserves loaded pages',()=>{
 const previous=Array.from({length:205},(_,i)=>row(String(i).padStart(3,'0'),new Date(1000*i).toISOString()));
 const changed=row('001',previous[1].created_at,'edited');
 const latest=row('205',new Date(205000).toISOString());
 const merged=mergeDiscussionComments(previous,[changed,latest,previous[204]]);
 assert.equal(merged.length,206);
 assert.equal(merged[1].body,'edited');
 assert.equal(merged[0],previous[0]);
 assert.equal(merged.at(-1),latest);
 assert.equal(previous[1].body,'001');
});

test('discussion query preserves precise cursor values and discussion context',()=>{
 const cursor={time:'2026-12-09T12:30:05.123456+00:00',id:'comment-id'};
 const params=new URLSearchParams(discussionQuery('course','item',cursor));
 assert.equal(params.get('target_kind'),'course');
 assert.equal(params.get('item_id'),'item');
 assert.equal(params.get('newest'),'true');
 assert.equal(params.get('before_time'),cursor.time);
 assert.equal(params.get('before_id'),cursor.id);
 const target=new URLSearchParams(discussionQuery('class',undefined,undefined,'old-comment'));
 assert.equal(target.get('comment_id'),'old-comment');
 assert.equal(target.has('before_id'),false);
 assert.equal(target.has('item_id'),false);
});

test('deduplicated uploads update existing attachments without duplicate identifiers',()=>{
 const first={id:'a',name:'first'},second={id:'b',name:'second'};
 assert.deepEqual(mergeDiscussionAttachments([first,second],[{id:'a',name:'updated'}]),[{id:'a',name:'updated'},second]);
});

test('newest refresh compares precise boundaries even when the boundary record disappears',()=>{
 const boundary=row('b','2026-12-09T12:30:05.123456+00:00');
 assert.ok(compareDiscussionComments(row('a','2026-12-09T12:30:05.123456Z'),boundary)<0);
 assert.ok(compareDiscussionComments(row('a','2026-12-09T12:30:05.123457Z'),boundary)>0);
 assert.equal(compareDiscussionComments(row('b','2026-12-09T21:30:05.123456+09:00'),boundary),0);
});
