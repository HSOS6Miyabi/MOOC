import {memo,useMemo} from 'react';
import Editor,{loader} from '@monaco-editor/react';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import 'monaco-editor/esm/vs/basic-languages/java/java.contribution';
import 'monaco-editor/esm/vs/editor/contrib/find/browser/findController';
import 'monaco-editor/esm/vs/editor/contrib/folding/browser/folding';
import 'monaco-editor/esm/vs/editor/contrib/bracketMatching/browser/bracketMatching';
import 'monaco-editor/esm/vs/editor/contrib/comment/browser/comment';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import type {EngineProps} from './CodeEditor';

(globalThis as typeof globalThis&{MonacoEnvironment?:{getWorker:()=>Worker}}).MonacoEnvironment={getWorker:()=>new EditorWorker()};
loader.config({monaco});

export default memo(function DesktopCodeEditor({value,onChange,readOnly=false,height=360,label='Java 源代码编辑器',language='java'}:EngineProps){
 const options=useMemo<monaco.editor.IStandaloneEditorConstructionOptions>(()=>({
  readOnly,automaticLayout:true,minimap:{enabled:false},fontSize:14,
  scrollBeyondLastLine:false,tabSize:4,insertSpaces:true,wordWrap:'on',
  padding:{top:12,bottom:12},ariaLabel:label,bracketPairColorization:{enabled:true},
  folding:true,renderLineHighlight:'line',largeFileOptimizations:true,
  contextmenu:true
 }),[readOnly,label]);
 return <Editor height={height} language={language} theme="vs" value={value} onChange={next=>{if(!readOnly)onChange(next??'');}} options={options}/>;
});
