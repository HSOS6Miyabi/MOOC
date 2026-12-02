import Editor,{loader} from '@monaco-editor/react';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import 'monaco-editor/esm/vs/basic-languages/java/java.contribution';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import type {CodeEditorProps} from './CodeEditor';
(globalThis as typeof globalThis&{MonacoEnvironment?:{getWorker:()=>Worker}}).MonacoEnvironment={getWorker:()=>new EditorWorker()};
loader.config({monaco});
export default function DesktopCodeEditor({value,onChange,readOnly=false,height=360}:CodeEditorProps){return <Editor height={height} language="java" theme="vs" value={value} onChange={value=>onChange(value||'')} options={{readOnly,automaticLayout:true,minimap:{enabled:false},fontSize:14,scrollBeyondLastLine:false,tabSize:4,wordWrap:'on',padding:{top:14},ariaLabel:'Java 源代码编辑器'}}/>;}
