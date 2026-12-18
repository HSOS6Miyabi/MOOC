import {memo,useCallback,useLayoutEffect} from 'react';
import CodeMirror,{type EditorState,type EditorView} from '@uiw/react-codemirror';
import {java,javaLanguage} from '@codemirror/lang-java';
import type {EngineProps} from './CodeEditor';

import {python,pythonLanguage} from '@codemirror/lang-python';
import {StreamLanguage} from '@codemirror/language';
import {kotlin} from '@codemirror/legacy-modes/mode/clike';
import {sourceCompletions} from './javaCompletions';

const completion=(lang:'java'|'python'|'kotlin')=>({
 autocomplete:({state,pos,explicit}:{state:EditorState;pos:number;explicit:boolean})=>{
  if(state.readOnly)return null;
  const line=state.doc.lineAt(pos);
  const result=sourceCompletions(lang,line.text,pos-line.from,explicit);
  if(!result)return null;
  return {from:line.from+result.from,to:line.from+result.to,options:result.options.map(({label,kind})=>({label,type:kind}))};
 }
});
const kt=StreamLanguage.define(kotlin);
const modes={java:[java(),javaLanguage.data.of(completion('java'))], python:[python(),pythonLanguage.data.of(completion('python'))],kotlin:[kt,kt.data.of(completion('kotlin'))],plaintext:[]};
const SETUP={lineNumbers:true,foldGutter:true,bracketMatching:true,closeBrackets:true,indentOnInput:true,history:true,autocompletion:true};

export default memo(function MobileCodeEditor({commands,value,onChange,readOnly=false,height=400,label='Java 源代码编辑器',language='java',documentKey='source'}:EngineProps){
 useLayoutEffect(()=>()=>{commands.current=null;},[commands]);
 const bind=useCallback((view:EditorView)=>{
  commands.current={
   focus:()=>view.focus(),
   selectAll:()=>view.dispatch({selection:{anchor:0,head:view.state.doc.length}}),
   selection:()=>{const {from,to}=view.state.selection.main;return view.state.sliceDoc(from,to);},
   location:()=>view.state,
   replace:text=>{if(!view.state.readOnly)view.dispatch({...view.state.replaceSelection(text),userEvent:'input.paste',scrollIntoView:true});}
  };
 },[commands]);
 return <CodeMirror onCreateEditor={bind} key={documentKey} value={value} height={height+'px'} extensions={modes[language]} editable={!readOnly} readOnly={readOnly} onChange={onChange} basicSetup={SETUP} aria-label={label}/>;
});
