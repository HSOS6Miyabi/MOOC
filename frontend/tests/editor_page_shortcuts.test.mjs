import assert from 'node:assert/strict';
import {test} from 'node:test';
import {classifyEditorBrowserShortcut as classify,registerCodeEditorPage,registerCodeEditorSave} from '../src/lib/editorPageShortcuts.ts';
const key=(s,mods={})=>({key:s,code:'',ctrlKey:false,metaKey:false,altKey:false,shiftKey:false,isComposing:false,...mods});
test('keyboard actions preserve editing and classify browser commands',()=>{
 assert.equal(classify(key('s',{ctrlKey:true,code:'KeyS'})),'save');
 assert.equal(classify(key('s',{metaKey:true})),'save');
 assert.equal(classify(key('s',{ctrlKey:true,shiftKey:true})),'block');
 assert.equal(classify(key('s',{ctrlKey:true,isComposing:true})),undefined);
 assert.equal(classify(key('s',{ctrlKey:true,altKey:true})),undefined);
 assert.equal(classify(key('w',{ctrlKey:true})),'block');
 assert.equal(classify(key('F4',{ctrlKey:true})),'block');
 assert.equal(classify(key('ArrowLeft',{altKey:true})),'block');
 assert.equal(classify(key('F5')),'block');
 assert.equal(classify(key('p',{ctrlKey:true})),'signature');
 assert.equal(classify(key('f',{ctrlKey:true})),'find');
 for(const k of ['a','c','x','v','z','y',' '])assert.equal(classify(key(k,{ctrlKey:true})),undefined,k);
 for(const k of ['n','t','r','o','l','u','h','j','0'])assert.equal(classify(key(k,{ctrlKey:true})),'block',k);
});
test('one capture listener intercepts outside-editor Ctrl+S and removes itself',()=>{
 let listener=null,count=0,registered=0,removed=0,prevented=0;
 const original=globalThis.window;
 globalThis.window={addEventListener(t,f,c){assert.equal(t,'keydown');assert.equal(c,true);listener=f;registered++;},
  removeEventListener(t,f,c){assert.equal(listener,f);assert.equal(c,true);removed++;listener=null;}};
 try{
  const a=registerCodeEditorPage({root:{}}),b=registerCodeEditorPage({root:{}});
  const save=registerCodeEditorSave(()=>count++);
  function dispatch(repeat){listener({...key('s',{ctrlKey:true}),composedPath:()=>[],repeat,defaultPrevented:false,
   preventDefault(){prevented++;},stopImmediatePropagation(){}});}
  assert.equal(registered,1);
  dispatch(false);dispatch(true);assert.equal(prevented,2);assert.equal(count,1);
  a();assert.equal(removed,0);save();dispatch(false);assert.equal(count,1);
  b();assert.equal(removed,1);
 }finally{globalThis.window=original;}
});
