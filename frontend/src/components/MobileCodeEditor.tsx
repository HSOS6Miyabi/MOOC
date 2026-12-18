import {memo,useCallback,useLayoutEffect,useMemo,useEffect,useState} from 'react';
import CodeMirror,{type EditorState,type EditorView} from '@uiw/react-codemirror';
import {java,javaLanguage} from '@codemirror/lang-java';
import type {EngineProps} from './CodeEditor';

import {python,pythonLanguage} from '@codemirror/lang-python';
import {StreamLanguage} from '@codemirror/language';
import {kotlin} from '@codemirror/legacy-modes/mode/clike';
import {autocompletion,type CompletionContext} from '@codemirror/autocomplete';
import {hoverTooltip} from '@codemirror/view';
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

export default memo(function MobileCodeEditor({positions,semantic,filename,commands,value,onChange,readOnly=false,height=400,label='Java 源代码编辑器',language='java',documentKey='source'}:EngineProps){
 const [signature,setSignature]=useState('');
 useEffect(()=>{setSignature('')},[documentKey]);
 const extensions=useMemo(()=>{
  if(!semantic||!filename||language==='plaintext')return modes[language];
  return [...modes[language],autocompletion({override:[async (ctx:CompletionContext)=>{
   if(ctx.state.readOnly)return null;
   const line=ctx.state.doc.lineAt(ctx.pos),raw=ctx.state.doc.toString(),ac=new AbortController();ctx.addEventListener('abort',()=>ac.abort());
   const items=await semantic.ask(filename,raw,ctx.pos,'completion',undefined,ac.signal);
   if(ctx.aborted)return null;
   if(Array.isArray(items)){
    const word=ctx.matchBefore(/[\w$]*/);
    return {from:word?.from??ctx.pos,options:items.map(i=>({label:i.label,apply:i.insertText||i.label,detail:i.detail||'',type:i.kind===2?'method':'variable',info:async()=>{
      const v=i.token?await semantic.ask(filename,raw,ctx.pos,'resolve',i.token):null;const n=document.createElement('pre');n.style.whiteSpace='pre-wrap';n.textContent=v?.documentation||v?.detail||i.detail||i.label;return n;
    }}))};
   }
   const local=sourceCompletions(language,line.text,ctx.pos-line.from,ctx.explicit);return local?{from:line.from+local.from,to:line.from+local.to,options:local.options.map(i=>({label:i.label,type:i.kind}))}:null;
  }]}),hoverTooltip(async(view,pos)=>{const text=await semantic.ask(filename,view.state.doc.toString(),pos,'hover');return text?{pos,create:()=>{const dom=document.createElement('div');dom.textContent=text;return {dom}}}:null;})]
 },[semantic,filename,language]);
 useLayoutEffect(()=>()=>{commands.current=null;},[commands]);
 const bind=useCallback((view:EditorView)=>{
  if(positions&&filename&&positions.has(filename))view.dispatch({selection:{anchor:Math.min(view.state.doc.length,positions.get(filename)!)}});
  commands.current={
   focus:()=>view.focus(),
   selectAll:()=>view.dispatch({selection:{anchor:0,head:view.state.doc.length}}),
   selection:()=>{const {from,to}=view.state.selection.main;return view.state.sliceDoc(from,to);},
   location:()=>view.state,
   replace:text=>{if(!view.state.readOnly)view.dispatch({...view.state.replaceSelection(text),userEvent:'input.paste',scrollIntoView:true});}
  };
 },[commands,positions,filename]);
 return <><CodeMirror onUpdate={u=>{if(u.selectionSet&&positions&&filename)positions.set(filename,u.state.selection.main.head)}} onCreateEditor={bind} key={documentKey} value={value} height={height+'px'} extensions={extensions} editable={!readOnly} readOnly={readOnly} onChange={(v,update)=>{onChange(v);setSignature('');const pos=update.state.selection.main.head;
  if(semantic&&filename&&['(',','].includes(v[pos-1])){const view=update.view;void semantic.ask(filename,v,pos,'signature').then(info=>{if(info&&view.state.doc.toString()===v)setSignature(info.signatures[info.activeSignature??0]?.label||'')});}
 }} basicSetup={SETUP} aria-label={label}/>{signature&&<small role="status">{signature}</small>}</>;
});
