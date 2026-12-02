import CodeMirror from '@uiw/react-codemirror';
import {java} from '@codemirror/lang-java';
import type {CodeEditorProps} from './CodeEditor';
export default function MobileCodeEditor({value,onChange,readOnly=false,height=320}:CodeEditorProps){return <CodeMirror value={value} height={`${height}px`} extensions={[java()]} editable={!readOnly} onChange={onChange} basicSetup={{lineNumbers:true,foldGutter:false}} aria-label="Java 源代码编辑器"/>;}
