import type {ComponentProps,ReactNode,Ref} from 'react';
import {Maximize2,Minimize2,Play} from 'lucide-react';
import CodeEditor,{type CodeEditorProps} from './CodeEditor';
import EditorPreferencesButton from './EditorPreferencesButton';

export function CodeWorkspaceStage({stage,feedback,...props}:CodeEditorProps&{stage:Ref<HTMLDivElement>;feedback?:ReactNode}){
 return <div ref={stage} className="java-workspace-editor-stage"><CodeEditor {...props}/>{feedback}</div>;
}

export function CodeTools({history,diagnostics,preferences}:{
 history:ReactNode;diagnostics?:ReactNode;preferences?:ComponentProps<typeof EditorPreferencesButton>;
}){
 return <>{history}{diagnostics}{preferences&&<EditorPreferencesButton {...preferences}/>}</>;
}

export function CodeFullscreen({buttonRef,focused,toggle,disabled}:{
 buttonRef:Ref<HTMLButtonElement>;focused:boolean;toggle:()=>void;disabled?:boolean;
}){
 const label=focused?'退出全屏':'全屏编辑';
 const Icon=focused?Minimize2:Maximize2;
 return <button ref={buttonRef} type="button" className="secondary java-focus-toggle" disabled={disabled&&!focused}
  aria-label={label} title={label} aria-pressed={focused} onClick={toggle}>
  <Icon size={18} aria-hidden="true"/><span className="java-toolbar-button-text">{focused?'退出全屏':'全屏'}</span>
 </button>;
}

export function CodeRunButton({buttonRef,icon:Icon=Play,...props}:ComponentProps<'button'>&{
 buttonRef?:Ref<HTMLButtonElement>;icon?:typeof Play;
}){
 return <button type="button" className="java-toolbar-run" ref={buttonRef} {...props}>
  <Icon size={18} aria-hidden="true"/><span className="java-toolbar-button-text">运行</span>
 </button>;
}

export const runVerdicts:Record<string,string>={completed:'运行完成',compile_error:'编译错误',runtime_error:'运行异常',
 time_or_memory_limit:'达到时间或内存限制',failed:'执行服务暂不可用',cancelled:'运行已取消'};
