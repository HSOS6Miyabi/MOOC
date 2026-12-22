import {memo,useContext,useLayoutEffect,useRef} from 'react';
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
import {javaCompletionImportTarget,javaImportCompletion,readJavaImportHeader} from '../lib/javaAutoImport';
import {completionDocumentation,completionSelectionSettled,javaCompletionRowSignature,parameterSpan,signatureActiveParameter,type EditorCompletion,type EditorSignatureHelp} from '../lib/editorHints';
// Monaco 0.52 exposes this preference only through its standalone profile storage.
// @ts-expect-error the pinned ESM internals have no declarations
import {StandaloneServices} from 'monaco-editor/esm/vs/editor/standalone/browser/standaloneServices';
// @ts-expect-error the pinned ESM internals have no declarations
import {IStorageService} from 'monaco-editor/esm/vs/platform/storage/common/storage';

import {codeLineStarts,codeTokenClass,editorLf} from '../lib/codeTokenRoles';
import {useCodeColorScheme,useCodeTokenColors} from '../lib/useCodeTokenColors';
import 'monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.css';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import {EDITOR_FONTS,useEditorPreferences} from '../lib/editorPreferences';
import type {EngineProps} from './CodeEditor';
import './monacoHelpSizing.css';
import './javaHover.css';
import {javaDocumentationMarkdown} from '../lib/javaDocumentation';
import {javaHoverClipboard,registerMonacoJavaHover} from '../lib/monacoJavaHover';
import {EditorPolicy} from './EditorActions';
import {installImmediateSuggestionDetails,installWideSuggestions} from './monacoSuggestSizing';
import {useMonacoStaticDiagnostics} from '../lib/monacoStaticDiagnostics';
import {sourceCompletions} from './javaCompletions';

const sessions=new WeakMap<monaco.editor.ITextModel,{s:EditorSession;name:string}>();
let expandedDocumentationPreference:boolean|undefined;
function applyDocumentationPreference(enabled:boolean,force=false){
 if(!force&&expandedDocumentationPreference===enabled)return;
 expandedDocumentationPreference=enabled;
 StandaloneServices.get(IStorageService).store('expandSuggestionDocs',enabled,0,0);
}
const activeCaret=new WeakMap<monaco.editor.ITextModel,monaco.IPosition>();
const completionSnapshots=new WeakMap<monaco.editor.ITextModel,{version:number;lineNumber:number;column:number;started:number}>();
const resolves=new WeakMap<monaco.languages.CompletionItem,(signal:AbortSignal)=>Promise<{detail?:string;documentation?:string}|null>>();
const escapeMarkdown=(s:string)=>s.replace(/[\\`*_{}\[\]()<>#!~|]/g,'\\$&');
const safeText=(s:string):monaco.IMarkdownString=>({value:escapeMarkdown(s),isTrusted:false,supportHtml:false,supportThemeIcons:false});
const javaDoc=(s:string):monaco.IMarkdownString=>({...safeText(s),value:javaDocumentationMarkdown(s,escapeMarkdown)});
const kinds=monaco.languages.CompletionItemKind;
const javaKinds={keyword:kinds.Keyword,class:kinds.Class,method:kinds.Method,property:kinds.Property,constant:kinds.Constant};
async function withCancellation<T>(cancel:monaco.CancellationToken,run:(signal:AbortSignal)=>Promise<T>,model?:monaco.editor.ITextModel){
 const control=new AbortController();
 if(cancel.isCancellationRequested)control.abort();
 const sub=cancel.onCancellationRequested(()=>control.abort());
 const edit=model?.onDidChangeContent(()=>control.abort());
 try{return await run(control.signal)}finally{sub.dispose();edit?.dispose()}
}
for(const lang of ['java','kotlin','python'] as const)monaco.languages.registerCompletionItemProvider(lang,{
 triggerCharacters:['.'],
 async provideCompletionItems(model,{lineNumber,column},context,cancel){
  if(expandedDocumentationPreference!==undefined&&context.triggerKind!==monaco.languages.CompletionTriggerKind.TriggerForIncompleteCompletions)
   applyDocumentationPreference(expandedDocumentationPreference,true);
  const x=sessions.get(model),pos={lineNumber,column};
  if(x){
    const offset=model.getOffsetAt(pos),version=model.getVersionId(),raw=model.getValue();
    completionSnapshots.set(model,{version,lineNumber,column,started:performance.now()});
    const items:EditorCompletion[]|undefined=await withCancellation(cancel,signal=>x.s.ask(x.name,raw,offset,'completion',undefined,signal),model);
    if(cancel.isCancellationRequested||model.isDisposed()||version!==model.getVersionId()||sessions.get(model)!==x)return {suggestions:[]};
    if(Array.isArray(items)){
      const word=model.getWordUntilPosition(pos),range=new monaco.Range(lineNumber,word.startColumn,lineNumber,column);
      const importTargets=model.getLanguageId()==='java'?items.map(javaCompletionImportTarget):[];
      const header=importTargets.some(Boolean)?readJavaImportHeader(raw):undefined;
      const start=model.getOffsetAt({lineNumber,column:word.startColumn});
      return {incomplete:true,suggestions:items.map((i,index)=>{
        const target=importTargets[index],plan=target&&header?javaImportCompletion(header,target,i.label,start):undefined;
        const java=model.getLanguageId()==='java',signature=java?javaCompletionRowSignature(i):undefined;
        const insertText=java&&(i.kind===2||i.kind===4)?i.label:(i.insertText||i.label);
        const documentation=completionDocumentation(i.documentation);
        const c:monaco.languages.CompletionItem={
         label:signature?{label:i.label,detail:signature}:i.label,detail:i.detail||'',
         documentation:documentation?(java?javaDoc:safeText)(documentation):undefined,kind:i.kind===2?kinds.Method:i.kind===4?kinds.Constructor:i.kind===7?kinds.Class:kinds.Text,
         range,insertText:plan?.insertText??insertText
        };
        if(plan?.edit){
         const at=model.getPositionAt(plan.edit.at);
         c.additionalTextEdits=[{range:monaco.Range.fromPositions(at),text:plan.edit.text}];
        }
        const token=i.token;
        if(token&&!documentation)resolves.set(c,async signal=>{
         const current=()=>{const caret=activeCaret.get(model);return !signal.aborted&&!model.isDisposed()&&model.getVersionId()===version&&sessions.get(model)===x&&caret?.lineNumber===lineNumber&&caret.column===column;};
         if(!current())return null;
         const available=x.s.cachedResolution(x.name,raw,offset,token);if(available)return available;
         if(!await completionSelectionSettled(signal)||!current())return null;
         const result=await x.s.ask(x.name,raw,offset,'resolve',token,signal);
         return current()?result:null;
        });return c})};
    }
  }
  const result=sourceCompletions(lang,model.getLineContent(lineNumber),column-1,true);
  if(!result)return {suggestions:[]};
  const range={startLineNumber:lineNumber,endLineNumber:lineNumber,startColumn:result.from+1,endColumn:result.to+1};
  return {suggestions:result.options.map(({label,kind})=>({label,insertText:label,kind:javaKinds[kind],range}))};
 },
 async resolveCompletionItem(item,cancel){
  const resolve=resolves.get(item);
  const r=resolve&&await withCancellation(cancel,resolve);
  if(r&&!cancel.isCancellationRequested){
   if(r.detail)item.detail=r.detail;
   const documentation=completionDocumentation(r.documentation);
   if(documentation)item.documentation=(lang==='java'?javaDoc:safeText)(documentation);
  }
  return item;
 }
});
for(const lang of ['python','java','kotlin']){
 if(lang!=='java')monaco.languages.registerHoverProvider(lang,{async provideHover(model,pos,cancel){
  const x=sessions.get(model);if(!x)return null;const v=model.getVersionId();
  const hover=await withCancellation(cancel,signal=>x.s.ask(x.name,model.getValue(),model.getOffsetAt(pos),'hover',undefined,signal));
  return hover&&!cancel.isCancellationRequested&&v===model.getVersionId()?{contents:[safeText(hover)]}:null;
 }});
 monaco.languages.registerSignatureHelpProvider(lang,{signatureHelpTriggerCharacters:['(',','],signatureHelpRetriggerCharacters:[')'],async provideSignatureHelp(model,pos,cancel){
  const x=sessions.get(model);if(!x)return null;const v=model.getVersionId();
  const sig:EditorSignatureHelp|null=await withCancellation(cancel,signal=>x.s.ask(x.name,model.getValue(),model.getOffsetAt(pos),'signature',undefined,signal),model);
  if(!sig?.signatures.length||cancel.isCancellationRequested||model.isDisposed()||v!==model.getVersionId()||sessions.get(model)!==x)return null;
  return {value:{activeSignature:sig.activeSignature,activeParameter:sig.activeParameter,signatures:sig.signatures.map(i=>({
   label:i.label,documentation:i.documentation?(lang==='java'?javaDoc:safeText)(i.documentation):undefined,
   activeParameter:signatureActiveParameter(i),
   parameters:i.parameters.map((p,index)=>({label:parameterSpan(i,index)??p.label,documentation:p.documentation?(lang==='java'?javaDoc:safeText)(p.documentation):undefined}))
  }))},dispose(){}};
 }});
}
registerMonacoJavaHover(async(model,pos,cancel)=>{
 const x=sessions.get(model);if(!x)return;
 const hover=await withCancellation(cancel,signal=>x.s.ask(x.name,model.getValue(),model.getOffsetAt(pos),'hover',undefined,signal),model);
 return sessions.get(model)===x?hover:undefined;
});
(globalThis as typeof globalThis&{MonacoEnvironment?:{getWorker:()=>Worker}}).MonacoEnvironment={getWorker:()=>new EditorWorker()};

const codeEditorThemes={
 light:{base:'vs',background:'#ffffff',text:'#1c2430',line:'#f1f4f8',selection:'#dce9f8',inactive:'#e7edf4',keyword:'5b21b6',string:'166534',literal:'9b3617',comment:'48566a',doc:'286052',operator:'273341',popup:'#f5f8fc',popupText:'#1c2430',active:'#dce9f8',border:'#bcc8d4',match:'#144e85',gutter:'#f6f8fc',lineNumber:'#56636f',activeNumber:'#334c64',indent:'#dae0e7',activeIndent:'#a7b4c3',cursor:'#24384d',folding:'#dee5ed',warning:'#72570e',warningBg:'#f6edd1',duplicate:'#f6ebdb'},
 dark:{base:'vs-dark',background:'#262626',text:'#a9b7c6',line:'#323232',selection:'#214283',inactive:'#4c4f56',keyword:'cc7832',string:'6a8759',literal:'6897bb',comment:'808080',doc:'8ab49f',operator:'e7e9eb',popup:'#46484a',popupText:'#e5eaf0',active:'#214283',border:'#66686b',match:'#90d2fd',gutter:'#313335',lineNumber:'#606366',activeNumber:'#a9b7c6',indent:'#373737',activeIndent:'#505050',cursor:'#bbbbbb',folding:'#2b2f32',warning:'#be9117',warningBg:'#4b4835',duplicate:'#4c432e'},
} as const;
for(const scheme of ['light','dark'] as const){
 const t=codeEditorThemes[scheme];
 monaco.editor.defineTheme('sc-code-'+scheme,{
  base:t.base,inherit:true,
  rules:[{token:'',foreground:t.text.slice(1)},
   {token:'keyword',foreground:t.keyword},{token:'string',foreground:t.string},
   {token:'comment',foreground:t.comment},{token:'comment.doc',foreground:t.doc,fontStyle:'italic'},
   {token:'string.escape',foreground:t.keyword},{token:'number',foreground:t.literal},
   {token:'identifier',foreground:t.text.slice(1)},{token:'type',foreground:t.text.slice(1)},
   {token:'operator',foreground:t.operator},{token:'delimiter',foreground:t.operator},
   {token:'delimiter.semicolon',foreground:t.keyword},{token:'delimiter.comma',foreground:t.keyword}],
  colors:{'editor.background':t.background,'editor.foreground':t.text,
   'editor.lineHighlightBackground':t.line,'editor.lineHighlightBorder':t.line,
   'editor.selectionBackground':t.selection,'editor.inactiveSelectionBackground':t.inactive,
   'editorGutter.background':t.gutter,'editorLineNumber.foreground':t.lineNumber,'editorLineNumber.activeForeground':t.activeNumber,
   'editorIndentGuide.background1':t.indent,'editorIndentGuide.activeBackground1':t.activeIndent,
   'editorCursor.foreground':t.cursor,'editor.foldBackground':t.folding,
   'editorSuggestWidget.background':t.popup,'editorSuggestWidget.foreground':t.popupText,'editorSuggestWidget.border':t.border,
   'editorSuggestWidget.selectedBackground':t.active,'editorSuggestWidget.selectedForeground':t.popupText,
   'editorSuggestWidget.highlightForeground':t.match,'editorSuggestWidget.focusHighlightForeground':t.match,
   'editorHoverWidget.background':t.popup,'editorHoverWidget.foreground':t.popupText,'editorHoverWidget.border':t.border,
   'editorWidget.background':t.popup,'editorWidget.foreground':t.popupText,'editorWidget.border':t.border,
   'editorWarning.foreground':t.warning,'editorWarning.background':t.warningBg,'editorOverviewRuler.warningForeground':t.warning,
   'editor.selectionHighlightBackground':t.duplicate,'editor.wordHighlightBackground':t.duplicate},
 });
}
function logicalPosition(starts:number[],offset:number){
 let first=0,last=starts.length-1;
 while(first<last){const mid=Math.ceil((first+last)/2);if(starts[mid]<=offset)first=mid;else last=mid-1;}
 return {line:first+1,column:offset-starts[first]+1};
}

const MODEL_LIMIT=8;
type ModelRecord={model:monaco.editor.ITextModel;view:monaco.editor.ICodeEditorViewState|null};

export default memo(function DesktopCodeEditor({positions,semantic,filename,commands,value,onChange,readOnly=false,height=560,label='Java 源代码编辑器',language='java',documentKey='source',diagnostics,diagnosticJump}:EngineProps){
 const {clipboardRestricted}=useContext(EditorPolicy);
 const copyAllowed=useRef(!clipboardRestricted);copyAllowed.current=!clipboardRestricted;
 const nav=useRef({positions,filename});nav.current={positions,filename};
 const host=useRef<HTMLDivElement>(null);
 const editor=useRef<monaco.editor.IStandaloneCodeEditor|null>(null);
 const models=useRef(new Map<string,ModelRecord>());
 const active=useRef<string|null>(null);
 const colored=useRef<monaco.editor.IEditorDecorationsCollection|null>(null);
 const {fontFamily,fontSize,theme,autoCompletion,autoSignature,autoDocumentation}=useEditorPreferences();
 const scheme=useCodeColorScheme(theme),font=EDITOR_FONTS[fontFamily].css;
 const tokens=useCodeTokenColors(language,value,documentKey,semantic,filename);
 const syncing=useRef(false);
 const latest=useRef({onChange,readOnly,documentKey,autoCompletion});
 latest.current={onChange,readOnly,documentKey,autoCompletion};

 useLayoutEffect(()=>{
  if(!host.current)return;
  const instance=monaco.editor.create(host.current,{
   model:null,theme:'sc-code-'+scheme,automaticLayout:true,minimap:{enabled:false},fontSize,fontFamily:font,
   scrollBeyondLastLine:false,tabSize:4,insertSpaces:true,wordWrap:'on',
   padding:{top:12,bottom:12},bracketPairColorization:{enabled:true},
   folding:true,renderLineHighlight:'line',largeFileOptimizations:true,contextmenu:false,
   // An upward completion must not be clipped by the rounded editor frame.
   fixedOverflowWidgets:true,wordBasedSuggestions:'off',quickSuggestionsDelay:55,readOnly:latest.current.readOnly,
   quickSuggestions:{other:autoCompletion,comments:false,strings:false},suggestOnTriggerCharacters:autoCompletion,parameterHints:{enabled:autoSignature}
  });
  applyDocumentationPreference(autoDocumentation);
  editor.current=instance;
  javaHoverClipboard.set(instance,()=>copyAllowed.current);
  const sizeSignature=()=>{
   const width=instance.getLayoutInfo().width;
   if(width>0)host.current?.style.setProperty('--sc-signature-space',Math.max(1,width-24)+'px');
  };
  const signatureLayout=instance.onDidLayoutChange(sizeSignature);
  sizeSignature();
  const disposeWideSuggestions=installWideSuggestions(instance,host.current);
  const disposeImmediateDetails=installImmediateSuggestionDetails(instance);
  colored.current=instance.createDecorationsCollection();
  // Monaco emits its selection foreground class only in high-contrast modes.
  // An editor-owned collection naturally follows the real cursor ranges
  // without editing source or restyling unselected glyphs.
  const selected=instance.createDecorationsCollection();
  const selection=instance.onDidChangeCursorSelection(e=>{
   selected.set([e.selection,...e.secondarySelections].filter(s=>!s.isEmpty()).map(range=>({
    range,options:{description:'sc-code-selection',inlineClassName:'sc-code-selected'},
   })));
  });
  commands.current={
   focus:()=>instance.focus(),
   showSignature:()=>{void instance.getAction('editor.action.triggerParameterHints')?.run();},
   selection:()=>{const range=instance.getSelection();return range?instance.getModel()?.getValueInRange(range)??'':'';},
   location:()=>[instance.getModel()?.id,instance.getModel()?.getVersionId(),instance.getSelection()?.toString()].join(':'),
   selectAll:()=>{const range=instance.getModel()?.getFullModelRange();if(range)instance.setSelection(range);},
   replace:text=>{const range=instance.getSelection();if(!range||latest.current.readOnly)return;instance.pushUndoStop();instance.executeEdits('paste',[{range,text,forceMoveMarkers:true}]);instance.pushUndoStop();}
  };
  const caret=instance.onDidChangeCursorPosition(e=>{const {positions,filename}=nav.current;const model=instance.getModel();if(!syncing.current&&positions&&filename&&model)positions.set(filename,model.getOffsetAt(e.position));if(model)activeCaret.set(model,e.position);});
  // An async '.' request may become stale before Monaco schedules another
  // provider call. Let its normal quick suggestion win; retry only that lost
  // final snapshot while the user is still typing identifiers in this editor.
  let completionRetry:number|undefined,composing=false;
  const cancelRetry=()=>window.clearTimeout(completionRetry);
  const compositionStart=instance.onDidCompositionStart(()=>{composing=true;cancelRetry();});
  const compositionEnd=instance.onDidCompositionEnd(()=>{composing=false;});
  const completionTyping=instance.onDidChangeModelContent(event=>{
   cancelRetry();
   const change=event.changes[0];
   if(!latest.current.autoCompletion||syncing.current||composing||event.isUndoing||event.isRedoing||event.isFlush||
      event.changes.length!==1||change.rangeLength||!/^[\p{L}\p{N}_$]+$/u.test(change.text))return;
   const model=instance.getModel();
   if(!model||latest.current.readOnly||sessions.get(model)?.s.role!=='writer')return;
   const version=model.getVersionId(),previous=completionSnapshots.get(model);
   const line=change.range.startLineNumber,column=change.range.startColumn+change.text.length;
   if(!previous||previous.version>=version||previous.lineNumber!==line||
      previous.column>=column||performance.now()-previous.started>1600)return;
   completionRetry=window.setTimeout(()=>{
    const pos=instance.getPosition();
    if(!latest.current.autoCompletion||!instance.hasTextFocus()||composing||latest.current.readOnly||
       instance.getModel()!==model||model.getVersionId()!==version||
       !pos||pos.lineNumber!==line||pos.column!==column||!instance.getSelection()?.isEmpty()||
       sessions.get(model)?.s.role!=='writer'||completionSnapshots.get(model)?.version===version)return;
    const word=model.getWordAtPosition(pos);
    if(word&&word.endColumn===column&&word.startColumn<=previous.column&&Number.isNaN(Number(word.word)))
     instance.trigger('smartcourse-suggestion','editor.action.triggerSuggest',{auto:true});
   },120);
  });
  const completionBlur=instance.onDidBlurEditorText(cancelRetry);
  const completionDismiss=instance.onKeyDown(e=>{if(e.keyCode===monaco.KeyCode.Escape)cancelRetry();});
  const listener=instance.onDidChangeModelContent(()=>{
   if(!syncing.current&&!latest.current.readOnly&&active.current===latest.current.documentKey){
    const model=instance.getModel();
    if(model)latest.current.onChange(model.getValue());
   }
  });
  return()=>{
   cancelRetry();completionTyping.dispose();completionBlur.dispose();completionDismiss.dispose();
   compositionStart.dispose();compositionEnd.dispose();
   commands.current=null;listener.dispose();caret.dispose();selection.dispose();selected.clear();
   colored.current?.clear();colored.current=null;
   signatureLayout.dispose();
   host.current?.style.removeProperty('--sc-signature-space');
   disposeImmediateDetails();
   disposeWideSuggestions();
   javaHoverClipboard.delete(instance);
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
    const prior=instance.getModel();if(prior)activeCaret.delete(prior);
    instance.setModel(record.model);
    if(record.view)instance.restoreViewState(record.view);else if(positions&&filename&&positions.has(filename))instance.setPosition(record.model.getPositionAt(Math.min(record.model.getValueLength(),positions.get(filename)!)));
    const caret=instance.getPosition();if(caret)activeCaret.set(record.model,caret);
    while(models.current.size>MODEL_LIMIT){
     const oldest=models.current.keys().next().value;
     if(oldest===undefined||oldest===documentKey)break;
     models.current.get(oldest)?.model.dispose();
     models.current.delete(oldest);
    }
   }
   const model=instance.getModel();
   if(model){
    const bound=sessions.get(model);
    if(bound?.s!==semantic||bound?.name!==filename){
     completionSnapshots.delete(model);
     if(semantic&&filename)sessions.set(model,{s:semantic,name:filename});else sessions.delete(model);
    }
   }
   if(model&&model.getLanguageId()!==language)monaco.editor.setModelLanguage(model,language);
   if(model&&model.getValue()!==value)model.setValue(value);
  }finally{syncing.current=false;}
 },[documentKey,value,language,semantic,filename]);
 useLayoutEffect(()=>editor.current?.updateOptions({readOnly,ariaLabel:label}),[readOnly,label]);

 useLayoutEffect(()=>editor.current?.updateOptions({fontSize,fontFamily:font}),[fontSize,font]);
 useLayoutEffect(()=>{
  editor.current?.updateOptions({quickSuggestions:{other:autoCompletion,comments:false,strings:false},
   suggestOnTriggerCharacters:autoCompletion,parameterHints:{enabled:autoSignature}});
 },[autoCompletion,autoSignature]);
 useLayoutEffect(()=>applyDocumentationPreference(autoDocumentation),[autoDocumentation]);
 useLayoutEffect(()=>{if(editor.current)monaco.editor.setTheme('sc-code-'+scheme);},[scheme]);
 useLayoutEffect(()=>{
  const model=editor.current?.getModel(),marks=colored.current;
  if(!marks)return;
  const text=editorLf(value);
  if(!model||model.getValue(monaco.editor.EndOfLinePreference.LF)!==text){marks.clear();return;}
  const starts=codeLineStarts(text);
  marks.set(tokens.map(t=>{
   const from=logicalPosition(starts,t.from),to=logicalPosition(starts,t.to);
   return {range:new monaco.Range(from.line,from.column,to.line,to.column),options:{description:'sc-code-role',inlineClassName:codeTokenClass(t)}};
  }));
 },[tokens,value,documentKey]);
 useMonacoStaticDiagnostics(editor,documentKey,diagnostics,diagnosticJump);
 return <div ref={host} className="desktop-code-editor sc-code-palette" data-code-scheme={scheme} data-code-language={language} style={{width:'100%',height}}/>;
});
