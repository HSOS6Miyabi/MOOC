import {memo,useCallback,useLayoutEffect,useMemo,useEffect,useRef,useState} from 'react';
import CodeMirror,{type EditorState,type EditorView} from '@uiw/react-codemirror';
import {java,javaLanguage} from '@codemirror/lang-java';
import type {EngineProps} from './CodeEditor';

import {python,pythonLanguage} from '@codemirror/lang-python';
import {StreamLanguage} from '@codemirror/language';
import {kotlin} from '@codemirror/legacy-modes/mode/clike';
import {autocompletion,type CompletionContext} from '@codemirror/autocomplete';
import {hoverTooltip} from '@codemirror/view';
import {sourceCompletions} from './javaCompletions';
import {parameterSpan,type EditorCompletion,type EditorSignatureHelp} from '../lib/editorHints';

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
 const [signature,setSignature]=useState<EditorSignatureHelp|null>(null);
 const signatureRequest=useRef<AbortController|null>(null);
 useEffect(()=>{setSignature(null);return()=>signatureRequest.current?.abort()},[documentKey]);
 const active=signature?.signatures[signature.activeSignature];
 const param=active&&signature?parameterSpan(active,signature.activeParameter):undefined;
 const paramDoc=active&&signature?active.parameters[signature.activeParameter]?.documentation:undefined;
 const extensions=useMemo(()=>{
  if(!semantic||!filename||language==='plaintext')return modes[language];
  return [...modes[language],autocompletion({override:[async (ctx:CompletionContext)=>{
   if(ctx.state.readOnly)return null;
   const line=ctx.state.doc.lineAt(ctx.pos),raw=ctx.state.doc.toString(),ac=new AbortController();ctx.addEventListener('abort',()=>ac.abort());
   const items:EditorCompletion[]|undefined=await semantic.ask(filename,raw,ctx.pos,'completion',undefined,ac.signal);
   if(ctx.aborted)return null;
   if(Array.isArray(items)){
    const word=ctx.matchBefore(/[\w$]*/);
    return {from:word?.from??ctx.pos,options:items.map(i=>({label:i.label,apply:i.insertText||i.label,detail:i.detail||'',type:i.kind===2?'method':'variable',info:async()=>{
      const v=i.token&&!i.documentation&&ctx.state.doc.eq(ctx.view?.state.doc??ctx.state.doc)?await semantic.ask(filename,raw,ctx.pos,'resolve',i.token):null;const n=document.createElement('pre');n.style.whiteSpace='pre-wrap';n.textContent=i.documentation||v?.documentation||v?.detail||i.detail||i.label;return n;
    }}))};
   }
   const local=sourceCompletions(language,line.text,ctx.pos-line.from,ctx.explicit);return local?{from:line.from+local.from,to:line.from+local.to,options:local.options.map(i=>({label:i.label,type:i.kind}))}:null;
  }]}),hoverTooltip(async(view,pos)=>{const snapshot=view.state.doc,text=await semantic.ask(filename,snapshot.toString(),pos,'hover');return text&&snapshot===view.state.doc?{pos,create:()=>{const dom=document.createElement('div');dom.textContent=text;return {dom}}}:null;})]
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
 return <><CodeMirror onUpdate={u=>{if(u.selectionSet&&positions&&filename)positions.set(filename,u.state.selection.main.head)}} onCreateEditor={bind} key={documentKey} value={value} height={height+'px'} extensions={extensions} editable={!readOnly} readOnly={readOnly} onChange={(v,update)=>{
  onChange(v);signatureRequest.current?.abort();setSignature(null);
  const pos=update.state.selection.main.head;
  if(semantic&&filename&&['(',',',')'].includes(v[pos-1])){
   const view=update.view,doc=update.state.doc,control=new AbortController();signatureRequest.current=control;
   void semantic.ask(filename,v,pos,'signature',undefined,control.signal).then(info=>{
    if(!control.signal.aborted&&view.state.doc===doc&&view.state.selection.main.head===pos&&info?.signatures?.length)setSignature(info);
   });
  }
 }} basicSetup={SETUP} aria-label={label}/>
 {active&&<div className="editor-signature-help" role="status" style={{padding:"6px 0",maxHeight:"9rem",overflow:"auto",overflowWrap:"anywhere"}}>
  <code style={{display:"block",marginBottom:4}}>{param?<>{active.label.slice(0,param[0])}<strong>{active.label.slice(param[0],param[1])}</strong>{active.label.slice(param[1])}</>:active.label}</code>
  {paramDoc&&<small style={{display:"block"}}>{paramDoc}</small>}{active.documentation&&<small style={{display:"block"}}>{active.documentation}</small>}
 </div>}</>;
});
