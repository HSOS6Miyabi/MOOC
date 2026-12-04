import {memo} from 'react';
import CodeMirror from '@uiw/react-codemirror';
import {java} from '@codemirror/lang-java';
import type {EngineProps} from './CodeEditor';

const JAVA=[java()];
const PLAIN:typeof JAVA=[];
const SETUP={lineNumbers:true,foldGutter:true,bracketMatching:true,closeBrackets:true,indentOnInput:true,history:true};

export default memo(function MobileCodeEditor({value,onChange,readOnly=false,height=320,label='Java 源代码编辑器',language='java',documentKey='source'}:EngineProps){
 return <CodeMirror key={documentKey} value={value} height={height+'px'} extensions={language==='java'?JAVA:PLAIN} editable={!readOnly} readOnly={readOnly} onChange={onChange} basicSetup={SETUP} aria-label={label}/>;
});
