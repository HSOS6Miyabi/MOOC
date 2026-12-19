import test from 'node:test';
import assert from 'node:assert/strict';
import {compileCourseBlocks,courseDraftBlocks,makeCourseBlock,moveCourseBlock,validCourseCodeFilename,videoLink} from '../src/lib/courseBlocks.ts';

const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const nextId=()=>{let i=0;return ()=>id(++i);};
const txt={id:id(1),kind:'markdown',markdown:'# 原始正文'};
const doc={id:id(2),kind:'document',asset_id:id(100)};
const vid={id:id(3),kind:'video',url:'https://example.invalid/demo.mp4'};
const code={id:id(4),kind:'code',files:[{name:'Main.java',content:'class Main {}'},{name:'helpers/Fn.kt',content:'class Fn'}],entrypoint:'Main.java'};

test('moves retain identity and support four kinds, another block of the same kind, and code files',()=>{
 const prior=[txt,vid,doc,code,{...txt,id:id(5)}];
 const ordered=moveCourseBlock(prior,code.id,txt.id);
 assert.deepEqual(ordered.map(x=>x.id),[id(4),id(1),id(3),id(2),id(5)]);
 assert.deepEqual(prior.map(x=>x.id),[id(1),id(3),id(2),id(4),id(5)]);
 assert.equal(ordered[0],code);
 assert.deepEqual(compileCourseBlocks(ordered),{ok:true,blocks:ordered});
});
test('legacy Markdown and generic attachment or video with subtitles are not lost',()=>{
 assert.deepEqual(courseDraftBlocks({kind:'file',body_markdown:txt.markdown,asset_id:doc.asset_id},nextId()),[txt,doc]);
 assert.deepEqual(courseDraftBlocks({kind:'video',body_markdown:txt.markdown,asset_id:id(100),subtitle_asset_id:id(101)},nextId()),
  [txt,{id:id(2),kind:'video',asset_id:id(100),subtitle_asset_id:id(101)}]);
});
test('author draft prioritizes structured content and sanitization remains server-owned',()=>{
 const restored=courseDraftBlocks({body_markdown:'旧正文',asset_id:id(100),blocks:[{...txt,html:'<h1>Rendered</h1>'},code]},nextId());
 assert.equal(restored[0].markdown,txt.markdown);
 assert.equal('html' in restored[0],false);
 assert.equal(restored[1].entrypoint,code.entrypoint);
 assert.notStrictEqual(restored[1].files,code.files);
 assert.equal(compileCourseBlocks([code]).ok,true);
 assert.equal(compileCourseBlocks([vid]).ok,true);
});
test('invalid and contradictory sources stop before saving, with an actionable block id',()=>{
 const bad=[
  [{...vid,asset_id:id(100)},/任选其一|只能/],
  [{...vid,url:'https://name:secret@example.invalid/video'},/链接/],
  [{...vid,url:'javascript:alert(1)'},/链接/],
  [{...doc,asset_id:undefined},/文档/],
  [{...txt,markdown:'  '},/请输入正文/],
  [{...code,entrypoint:'Missing.java'},/入口/],
  [{...code,files:[{name:'../unsafe.java',content:''}]},/文件名/],
  [{...code,files:[{name:'Main.java',content:''},{name:'main.JAVA',content:''}],entrypoint:undefined},/重复/],
 ];
 for(const [block,expected] of bad){
  const result=compileCourseBlocks([block]);assert.equal(result.ok,false);
  assert.equal(result.id,block.id);assert.match(result.message,expected);
 }
 assert.equal(compileCourseBlocks([txt,txt]).ok,false);
 assert.equal(compileCourseBlocks([]).ok,false);
 assert.equal(compileCourseBlocks([makeCourseBlock('document',nextId())]).ok,false);
});
test('UTF-8 per-block and aggregate limits use bytes, and names are canonical relative paths',()=>{
 assert.equal(compileCourseBlocks([{...txt,markdown:'文'.repeat(333334)}]).ok,false);
 assert.equal(compileCourseBlocks([{...code,files:[{name:'Main.java',content:'例'.repeat(87382)}]}]).ok,false);
 assert.equal(compileCourseBlocks([{...txt,markdown:'a'.repeat(750001)},{...txt,id:id(2),markdown:'b'.repeat(750000)}]).ok,false);
 for(const name of ['','/Main.java','folder//Main.java','../Main.java','folder/./Main.java','C:/private.java','x\\y.java']){
  assert.equal(validCourseCodeFilename(name),false,name);
 }
 assert.equal(validCourseCodeFilename('示例/Main_2.java'),true);
 assert.equal(videoLink('//example.invalid/demo.mp4'),undefined);
 assert.equal(videoLink('http://example.invalid/demo.mp4'),'http://example.invalid/demo.mp4');
});
