import {memo,useLayoutEffect,useRef} from 'react';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import 'monaco-editor/esm/vs/basic-languages/java/java.contribution';
import 'monaco-editor/esm/vs/editor/contrib/find/browser/findController';
import 'monaco-editor/esm/vs/editor/contrib/folding/browser/folding';
import 'monaco-editor/esm/vs/editor/contrib/bracketMatching/browser/bracketMatching';
import 'monaco-editor/esm/vs/editor/contrib/comment/browser/comment';
import 'monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.css';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import type {EngineProps} from './CodeEditor';

(globalThis as typeof globalThis&{MonacoEnvironment?:{getWorker:()=>Worker}}).MonacoEnvironment={getWorker:()=>new EditorWorker()};

const MODEL_LIMIT=8;
type ModelRecord={model:monaco.editor.ITextModel;view:monaco.editor.ICodeEditorViewState|null};

export default memo(function DesktopCodeEditor({value,onChange,readOnly=false,height=560,label='Java 源代码编辑器',language='java',documentKey='source'}:EngineProps){
 const host=useRef<HTMLDivElement>(null);
 const editor=useRef<monaco.editor.IStandaloneCodeEditor|null>(null);
 const models=useRef(new Map<string,ModelRecord>());
 const active=useRef<string|null>(null);
 const syncing=useRef(false);
 const latest=useRef({onChange,readOnly,documentKey});
 latest.current={onChange,readOnly,documentKey};

 useLayoutEffect(()=>{
  if(!host.current)return;
  const instance=monaco.editor.create(host.current,{
   model:null,theme:'vs',automaticLayout:true,minimap:{enabled:false},fontSize:14,
   scrollBeyondLastLine:false,tabSize:4,insertSpaces:true,wordWrap:'on',
   padding:{top:12,bottom:12},bracketPairColorization:{enabled:true},
   folding:true,renderLineHighlight:'line',largeFileOptimizations:true,contextmenu:true,
   readOnly:latest.current.readOnly
  });
  editor.current=instance;
  const listener=instance.onDidChangeModelContent(()=>{
   if(!syncing.current&&!latest.current.readOnly&&active.current===latest.current.documentKey){
    const model=instance.getModel();
    if(model)latest.current.onChange(model.getValue());
   }
  });
  return()=>{
   listener.dispose();
   instance.dispose();
   for(const record of models.current.values())record.model.dispose();
   models.current.clear();
   active.current=null;
   editor.current=null;
  };
 },[]);

 useLayoutEffect(()=>{
  const instance=editor.current;
  if(!instance)return;
  syncing.current=true;
  try{
   if(active.current!==documentKey){
    const previous=active.current===null?undefined:models.current.get(active.current);
    if(previous)previous.view=instance.saveViewState();
    let record=models.current.get(documentKey);
    if(!record)record={model:monaco.editor.createModel(value,language),view:null};
    models.current.delete(documentKey);
    models.current.set(documentKey,record);
    active.current=documentKey;
    instance.setModel(record.model);
    if(record.view)instance.restoreViewState(record.view);
    while(models.current.size>MODEL_LIMIT){
     const oldest=models.current.keys().next().value;
     if(oldest===undefined||oldest===documentKey)break;
     models.current.get(oldest)?.model.dispose();
     models.current.delete(oldest);
    }
   }
   const model=instance.getModel();
   if(model&&model.getLanguageId()!==language)monaco.editor.setModelLanguage(model,language);
   if(model&&model.getValue()!==value)model.setValue(value);
  }finally{syncing.current=false;}
 },[documentKey,value,language]);
 useLayoutEffect(()=>editor.current?.updateOptions({readOnly,ariaLabel:label}),[readOnly,label]);

 return <div ref={host} className="desktop-code-editor" style={{width:'100%',height}}/>;
});
