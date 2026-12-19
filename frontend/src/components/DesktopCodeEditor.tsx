import {memo,useLayoutEffect,useRef} from 'react';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import 'monaco-editor/esm/vs/basic-languages/java/java.contribution';
import 'monaco-editor/esm/vs/basic-languages/kotlin/kotlin.contribution';
import 'monaco-editor/esm/vs/basic-languages/python/python.contribution';

import 'monaco-editor/esm/vs/editor/contrib/find/browser/findController';
import 'monaco-editor/esm/vs/editor/contrib/folding/browser/folding';
import 'monaco-editor/esm/vs/editor/contrib/bracketMatching/browser/bracketMatching';
import 'monaco-editor/esm/vs/editor/contrib/comment/browser/comment';
import 'monaco-editor/esm/vs/editor/contrib/suggest/browser/suggestController';
import 'monaco-editor/esm/vs/editor/contrib/hover/browser/hoverContribution';
import 'monaco-editor/esm/vs/editor/contrib/parameterHints/browser/parameterHints';
import type {EditorSession} from '../lib/editorSession';
import {parameterSpan,type EditorCompletion,type EditorSignatureHelp} from '../lib/editorHints';
// Monaco 0.52 exposes this preference only through its standalone profile storage.
// @ts-expect-error the pinned ESM internals have no declarations
import {StandaloneServices} from 'monaco-editor/esm/vs/editor/standalone/browser/standaloneServices';
// @ts-expect-error the pinned ESM internals have no declarations
import {IStorageService} from 'monaco-editor/esm/vs/platform/storage/common/storage';

import 'monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.css';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import type {EngineProps} from './CodeEditor';
import {sourceCompletions} from './javaCompletions';

const sessions=new WeakMap<monaco.editor.ITextModel,{s:EditorSession;name:string}>();
const resolves=new WeakMap<monaco.languages.CompletionItem,(signal:AbortSignal)=>Promise<{detail?:string;documentation?:string}|null>>();
const safeText=(s:string):monaco.IMarkdownString=>({value:s.replace(/[\\`*_{}\[\]()<>#!~|]/g,'\\$&'),isTrusted:false,supportHtml:false,supportThemeIcons:false});
const kinds=monaco.languages.CompletionItemKind;
const javaKinds={keyword:kinds.Keyword,class:kinds.Class,method:kinds.Method,property:kinds.Property,constant:kinds.Constant};
async function withCancellation<T>(cancel:monaco.CancellationToken,run:(signal:AbortSignal)=>Promise<T>){
 const control=new AbortController();
 if(cancel.isCancellationRequested)control.abort();
 const sub=cancel.onCancellationRequested(()=>control.abort());
 try{return await run(control.signal)}finally{sub.dispose()}
}
for(const lang of ['java','kotlin','python'] as const)monaco.languages.registerCompletionItemProvider(lang,{
 triggerCharacters:['.'],
 async provideCompletionItems(model,{lineNumber,column},_,cancel){
  const x=sessions.get(model),pos={lineNumber,column};
  if(x){
    const offset=model.getOffsetAt(pos),version=model.getVersionId(),raw=model.getValue();
    const items:EditorCompletion[]|undefined=await withCancellation(cancel,signal=>x.s.ask(x.name,raw,offset,'completion',undefined,signal));
    if(cancel.isCancellationRequested||version!==model.getVersionId())return {suggestions:[]};
    if(Array.isArray(items)){
      const word=model.getWordUntilPosition(pos),range=new monaco.Range(lineNumber,word.startColumn,lineNumber,column);
      return {suggestions:items.map(i=>{const c:monaco.languages.CompletionItem={label:i.label,detail:i.detail||'',documentation:i.documentation?safeText(i.documentation):undefined,kind:i.kind===2?kinds.Method:i.kind===7?kinds.Class:kinds.Text,range,insertText:i.insertText||i.label};
        if(i.token&&!i.documentation)resolves.set(c,signal=>model.isDisposed()||model.getVersionId()!==version?Promise.resolve(null):x.s.ask(x.name,raw,offset,'resolve',i.token,signal));return c})};
    }
  }
  const result=sourceCompletions(lang,model.getLineContent(lineNumber),column-1,true);
  if(!result)return {suggestions:[]};
  const range={startLineNumber:lineNumber,endLineNumber:lineNumber,startColumn:result.from+1,endColumn:result.to+1};
  return {suggestions:result.options.map(({label,kind})=>({label,insertText:label,kind:javaKinds[kind],range}))};
 },
 async resolveCompletionItem(item,cancel){const resolve=resolves.get(item);const r=resolve&&await withCancellation(cancel,resolve);if(r&&!cancel.isCancellationRequested){if(r.detail)item.detail=r.detail;if(r.documentation)item.documentation=safeText(r.documentation)}return item;}
});
for(const lang of ['python','java','kotlin']){
 monaco.languages.registerHoverProvider(lang,{async provideHover(model,pos,cancel){
  const x=sessions.get(model);if(!x)return null;const v=model.getVersionId();
  const hover=await withCancellation(cancel,signal=>x.s.ask(x.name,model.getValue(),model.getOffsetAt(pos),'hover',undefined,signal));
  return hover&&!cancel.isCancellationRequested&&v===model.getVersionId()?{contents:[safeText(hover)]}:null;
 }});
 monaco.languages.registerSignatureHelpProvider(lang,{signatureHelpTriggerCharacters:['(',','],signatureHelpRetriggerCharacters:[')'],async provideSignatureHelp(model,pos,cancel){
  const x=sessions.get(model);if(!x)return null;const v=model.getVersionId();
  const sig:EditorSignatureHelp|null=await withCancellation(cancel,signal=>x.s.ask(x.name,model.getValue(),model.getOffsetAt(pos),'signature',undefined,signal));
  if(!sig?.signatures.length||cancel.isCancellationRequested||v!==model.getVersionId())return null;
  return {value:{activeSignature:sig.activeSignature,activeParameter:sig.activeParameter,signatures:sig.signatures.map(i=>({
   label:i.label,documentation:i.documentation?safeText(i.documentation):undefined,
   parameters:i.parameters.map((p,index)=>({label:parameterSpan(i,index)??p.label,documentation:p.documentation?safeText(p.documentation):undefined}))
  }))},dispose(){}};
 }});
}
(globalThis as typeof globalThis&{MonacoEnvironment?:{getWorker:()=>Worker}}).MonacoEnvironment={getWorker:()=>new EditorWorker()};

const MODEL_LIMIT=8;
type ModelRecord={model:monaco.editor.ITextModel;view:monaco.editor.ICodeEditorViewState|null};

export default memo(function DesktopCodeEditor({positions,semantic,filename,commands,value,onChange,readOnly=false,height=560,label='Java 源代码编辑器',language='java',documentKey='source'}:EngineProps){
 const nav=useRef({positions,filename});nav.current={positions,filename};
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
   folding:true,renderLineHighlight:'line',largeFileOptimizations:true,contextmenu:false,
   // An upward completion must not be clipped by the rounded editor frame.
   fixedOverflowWidgets:true,wordBasedSuggestions:'off',readOnly:latest.current.readOnly
  });
  // Match IDE behavior on the first suggestion; preserve an explicit user toggle.
  const storage=StandaloneServices.get(IStorageService),profile=0,user=0;
  if(storage.get('expandSuggestionDocs',profile)===undefined)storage.store('expandSuggestionDocs',true,profile,user);
  editor.current=instance;
  commands.current={
   focus:()=>instance.focus(),
   selection:()=>{const range=instance.getSelection();return range?instance.getModel()?.getValueInRange(range)??'':'';},
   location:()=>[instance.getModel()?.id,instance.getModel()?.getVersionId(),instance.getSelection()?.toString()].join(':'),
   selectAll:()=>{const range=instance.getModel()?.getFullModelRange();if(range)instance.setSelection(range);},
   replace:text=>{const range=instance.getSelection();if(!range||latest.current.readOnly)return;instance.pushUndoStop();instance.executeEdits('paste',[{range,text,forceMoveMarkers:true}]);instance.pushUndoStop();}
  };
  const caret=instance.onDidChangeCursorPosition(e=>{const {positions,filename}=nav.current;const model=instance.getModel();if(!syncing.current&&positions&&filename&&model)positions.set(filename,model.getOffsetAt(e.position))});
  const listener=instance.onDidChangeModelContent(()=>{
   if(!syncing.current&&!latest.current.readOnly&&active.current===latest.current.documentKey){
    const model=instance.getModel();
    if(model)latest.current.onChange(model.getValue());
   }
  });
  return()=>{
   commands.current=null;listener.dispose();caret.dispose();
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
    if(record.view)instance.restoreViewState(record.view);else if(positions&&filename&&positions.has(filename))instance.setPosition(record.model.getPositionAt(Math.min(record.model.getValueLength(),positions.get(filename)!)));
    while(models.current.size>MODEL_LIMIT){
     const oldest=models.current.keys().next().value;
     if(oldest===undefined||oldest===documentKey)break;
     models.current.get(oldest)?.model.dispose();
     models.current.delete(oldest);
    }
   }
   const model=instance.getModel();
   if(model){if(semantic&&filename)sessions.set(model,{s:semantic,name:filename});else sessions.delete(model)}
   if(model&&model.getLanguageId()!==language)monaco.editor.setModelLanguage(model,language);
   if(model&&model.getValue()!==value)model.setValue(value);
  }finally{syncing.current=false;}
 },[documentKey,value,language,semantic,filename]);
 useLayoutEffect(()=>editor.current?.updateOptions({readOnly,ariaLabel:label}),[readOnly,label]);

 return <div ref={host} className="desktop-code-editor" style={{width:'100%',height}}/>;
});
