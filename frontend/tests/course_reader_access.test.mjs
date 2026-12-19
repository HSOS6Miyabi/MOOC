import test from 'node:test';
import assert from 'node:assert/strict';
import {courseReaderAccess,externalImagesForVerifiedCollection} from '../src/lib/courseReaderAccess.ts';
import {markdownImageUrl} from '../src/lib/markdownImageUrl.ts';

test('legacy directory hint triggers a refresh without authorizing external images',()=>{
 assert.equal(courseReaderAccess(null,'legacy-collection',true),'verify');
 assert.equal(courseReaderAccess(null,'legacy-collection',false),'managed-only');
 assert.equal(courseReaderAccess(null,undefined,true),'managed-only');
 assert.equal(courseReaderAccess(undefined,undefined,false),'managed-only');
 assert.equal(courseReaderAccess([],'block-collection',false),'verify');
 assert.equal(courseReaderAccess([],undefined,true),'unavailable');
});

test('only refreshed ordinary course kind permits a valid external image; managed routes remain usable',()=>{
 const external='https://static.example.org/course.png';
 const managed='/api/v1/assets/f9a9dfd0-a001-4000-8000-000000000009';
 for(const absentOrRestricted of [undefined,null,'resource','preview','exam']){
  const allowed=externalImagesForVerifiedCollection(absentOrRestricted);
  assert.equal(markdownImageUrl(external,allowed),null);
  assert.equal(markdownImageUrl(managed,allowed),managed);
 }
 assert.equal(markdownImageUrl(external,externalImagesForVerifiedCollection('course')),external);
});
