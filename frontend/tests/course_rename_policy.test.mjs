import test from 'node:test';
import assert from 'node:assert/strict';
import {courseRenameKeyAllowed,courseRenameContextAllowed,renameCourseCodeFile} from '../src/lib/courseBlocks.ts';

test('course rename keyboard and context guard respects read-only, IME and consumed events',()=>{
 const key={key:'F2',defaultPrevented:false,nativeEvent:{isComposing:false},keyCode:113};
 assert.equal(courseRenameKeyAllowed(key,false),true);
 assert.equal(courseRenameKeyAllowed(key,true),false);
 assert.equal(courseRenameKeyAllowed({...key,key:'Escape'},false),false);
 assert.equal(courseRenameKeyAllowed({...key,defaultPrevented:true},false),false);
 assert.equal(courseRenameKeyAllowed({...key,nativeEvent:{isComposing:true}},false),false);
 assert.equal(courseRenameKeyAllowed({...key,keyCode:229},false),false);
 assert.equal(courseRenameContextAllowed({defaultPrevented:true},false),false);
 assert.equal(courseRenameContextAllowed({defaultPrevented:false},true),false);
 assert.equal(courseRenameContextAllowed({defaultPrevented:false},false),true);
});

test('rename returns one author snapshot with entrypoint and leaves original files intact',()=>{
 const original=[{name:'folder/Main.java',content:'// synthetic'}, {name:'Helper.kt',content:'// source',language:'kotlin'}];
 assert.deepEqual(renameCourseCodeFile(original,'Helper.kt','HelperRenamed.kt','Helper.kt'),{
  files:[original[0],{...original[1],name:'HelperRenamed.kt'}],entrypoint:'HelperRenamed.kt'});
 assert.equal(renameCourseCodeFile(original,'Helper.kt','folder','Helper.kt'),undefined);
 assert.equal(renameCourseCodeFile(original,'Helper.kt','FOLDER/Main.JAVA','Helper.kt'),undefined);
 assert.equal(renameCourseCodeFile(original,'Stale.kt','New.kt','Helper.kt'),undefined);
 assert.equal(renameCourseCodeFile(original,'Helper.kt','New.kt','folder/Main.java')?.entrypoint,'folder/Main.java');
 assert.equal(renameCourseCodeFile(original,'Helper.kt','New.kt')?.entrypoint,undefined);
 assert.equal(original[1].name,'Helper.kt');
});
