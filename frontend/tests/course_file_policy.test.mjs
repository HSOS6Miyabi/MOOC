import test from 'node:test';
import assert from 'node:assert/strict';
import {compileCourseBlocks,courseCodeNamesConflict,courseCodeSyntax} from '../src/lib/courseBlocks.ts';
import {courseCodeDraftKey,readCourseCodeDraft,saveCourseCodeDraft} from '../src/lib/courseReaderDraft.ts';

const file=(name,language)=>({name,content:'',...(language?{language}:{})});
const code=files=>({id:'00000000-0000-4000-8000-000000000001',kind:'code',files});

test('author and reader agree on relative course path conflicts in both directions',()=>{
 for(const [a,b,expected] of [
  ['Src/Main.java','src/main.JAVA',true],['pkg','pkg/Main.kt',true],
  ['pkg/Main.kt','PKG',true],['pkg','pkg2/Main.java',false],
  ['pkg/A.kt','pkg/B.kt',false],['Main.kt','Main.kts',false],
 ]){
  assert.equal(courseCodeNamesConflict(a,b),expected);
  assert.equal(compileCourseBlocks([code([file(a),file(b)])]).ok,!expected);
  const storage={getItem:()=>JSON.stringify({files:[file(a),file(b)]})};
  assert.equal(readCourseCodeDraft(storage,'fixture')!==null,!expected);
 }
});

test('shared course syntax respects metadata, Kotlin scripts and extensionless default',()=>{
 for(const [f,d,expected] of [
  [file('Main.java','KOTLIN'),undefined,'kotlin'],[file('Main.java','rust'),undefined,'plaintext'],
  [file('build.KTS'),undefined,'kotlin'],[file('Main.kt'),undefined,'kotlin'],
  [file('folder/Main.JAVA'),undefined,'java'],[file('main.py'),undefined,'python'],
  [file('Main'),'java','java'],[file('dir.with.dot/Main'),'kotlin','kotlin'],
  [file('README.txt'),'java','plaintext'],[file('README'),'other','plaintext'],[file('README'),undefined,'plaintext']
 ])assert.equal(courseCodeSyntax(f,d),expected);
});

test('reader draft remains local and separated by user and revision',()=>{
 const data=new Map(),storage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
 const identity={userId:'synthetic-user',courseId:'synthetic-course',contentRevision:1,blockId:'synthetic-block'};
 const a=courseCodeDraftKey(identity),b=courseCodeDraftKey({...identity,contentRevision:2}),c=courseCodeDraftKey({...identity,userId:'other-synthetic-user'});
 const origin=[file('Main.kt')],edited=[{...origin[0],content:'// local draft'}];
 saveCourseCodeDraft(storage,a,edited,origin);
 assert.deepEqual(readCourseCodeDraft(storage,a),edited);
 assert.equal(readCourseCodeDraft(storage,b),null);
 assert.equal(readCourseCodeDraft(storage,c),null);
 assert.equal(courseCodeDraftKey({...identity,userId:null}),null);
 assert.equal(origin[0].content,'');
});
