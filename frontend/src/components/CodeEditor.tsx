import type {EditorSession} from '../lib/editorSession';
import type {StaticJump,StaticSnapshot} from '../lib/staticCodeDiagnostics';
import {EditorActions,type EditorCommands} from './EditorActions';
import CodeHistoryControls from './CodeHistoryControls';
import type {CodeHistoryConfig} from '../lib/codeHistory';
import {editorKeyboardTarget} from '../lib/editorTextTarget';
import {registerCodeEditorPage} from '../lib/editorPageShortcuts';
import type {RefObject} from 'react';
import {lazy,memo,Suspense,useCallback,useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';

const Desktop=lazy(()=>import('./DesktopCodeEditor'));
const Mobile=lazy(()=>import('./MobileCodeEditor'));
const MOBILE_QUERY='(max-width:767px), (pointer:coarse)';
let media:MediaQueryList|undefined;
const mobileMedia=()=>media??=window.matchMedia(MOBILE_QUERY);
const subscribe=(change:()=>void)=>{const query=mobileMedia();query.addEventListener('change',change);return()=>query.removeEventListener('change',change);};
const snapshot=()=>mobileMedia().matches;

export type CodeEditorProps={
 positions?:Map<string,number>;semantic?:EditorSession;filename?:string;history?:CodeHistoryConfig;
 diagnostics?:StaticSnapshot;diagnosticJump?:StaticJump;
 value:string;
 onChange:(value:string)=>void;
 readOnly?:boolean;
 height?:number;
 fitHeight?:number;
 label?:string;
 documentKey?:string;
 language?:'java'|'plaintext'|'python'|'kotlin';
};
export type EngineProps=CodeEditorProps&{commands:RefObject<EditorCommands|null>};

function capturesHistoryKey(event:React.KeyboardEvent){
 if(!editorKeyboardTarget(event))return;
 const apple=/Mac|iPhone|iPad|iPod/i.test(navigator.platform);
 if(event.key==='BrowserBack'||event.key==='BrowserForward'||
    (!apple&&event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&
     (event.key==='ArrowLeft'||event.key==='ArrowRight'))){
  event.preventDefault();
  event.stopPropagation();
 }
}
function cancelsUnusedHistoryKey(event:React.KeyboardEvent){
 if(event.defaultPrevented||!editorKeyboardTarget(event)||event.altKey||event.ctrlKey||event.shiftKey)return;
 const apple=/Mac|iPhone|iPad|iPod/i.test(navigator.platform);
 // Let Monaco/CodeMirror process deletion and indentation first; only cancel browser fallback.
 if((event.key==='Backspace'&&!event.metaKey)||
    (apple&&event.metaKey&&(event.key==='['||event.key===']'))){
  event.preventDefault();
 }
}
export default memo(function CodeEditor({positions,semantic,filename,history,value,onChange,readOnly=false,height,fitHeight,label='Java 源代码编辑器',documentKey='source',language='java',diagnostics,diagnosticJump}:CodeEditorProps){
 const mobile=useSyncExternalStore(subscribe,snapshot,()=>false);
 const [visible,setVisible]=useState(false);
 const commands=useRef<EditorCommands|null>(null);
 const host=useRef<HTMLDivElement>(null);
 const change=useRef(onChange);
 useEffect(()=>{
  const root=host.current;
  if(!root)return;
  return registerCodeEditorPage({root,showSignature:()=>{
   const show=commands.current?.showSignature;
   if(language==='plaintext'||!show)return false;
   show();return true;
  }});
 },[language]);
 change.current=onChange;
 const emit=useCallback((next:string)=>change.current(next),[]);
 const drag=useRef<{id:number;y:number;start:number}|null>(null);
 const [customHeight,setCustomHeight]=useState<number|null>(null);
 const editorHeight=fitHeight??customHeight??height??(mobile?400:560);
 const resize=(next:number)=>setCustomHeight(Math.max(180,Math.min(1800,Math.round(next))));
 useEffect(()=>{
  if(visible)return;
  if(!host.current||typeof IntersectionObserver==='undefined'){setVisible(true);return;}
  const observer=new IntersectionObserver(entries=>{
   if(entries.some(entry=>entry.isIntersecting)){setVisible(true);observer.disconnect();}
  },{rootMargin:'280px 0px'});
  observer.observe(host.current);
  return()=>observer.disconnect();
 },[visible]);
 const Engine=mobile?Mobile:Desktop;
 const historyName=filename??'代码片段.txt';
 const historyValue=useMemo(()=>({files:[{name:historyName,content:value}]}),[historyName,value]);
 return <div ref={host} className="shared-code-editor" onKeyDownCapture={event=>{
  const show=commands.current?.showSignature;
  const mobileSignatureShortcut=mobile&&event.shiftKey&&(event.code==='Space'||event.key===' ');
  if(language!=='plaintext'&&show&&!event.defaultPrevented&&editorKeyboardTarget(event)&&
     event.ctrlKey&&!event.altKey&&!event.metaKey&&
     ((!event.shiftKey&&event.key.toLowerCase()==='p')||mobileSignatureShortcut)){
   event.preventDefault();
   event.stopPropagation();
   if(!event.repeat)show();
   return;
  }
  capturesHistoryKey(event);
 }} onKeyDown={cancelsUnusedHistoryKey} role="group" aria-label={label} data-code-editor-engine={mobile?'codemirror':'monaco'} data-code-editor-active={visible?'true':'false'} data-code-language={language} data-code-document={documentKey}>
  {history&&<div className="single-editor-history"><CodeHistoryControls config={history} value={historyValue} disabled={readOnly}
   validate={next=>next.files.length===1&&next.files[0].name===historyName} apply={next=>{if(!readOnly)emit(next.files[0].content);}}/></div>}
  {visible?<Suspense fallback={<div className="code-loading" role="status" style={{height:editorHeight}}>正在加载代码编辑器…</div>}>
   <EditorActions commands={commands} readOnly={readOnly} documentKey={documentKey}><Engine diagnostics={diagnostics} diagnosticJump={diagnosticJump} positions={positions} semantic={semantic} filename={filename} commands={commands} documentKey={documentKey} value={value} onChange={emit} readOnly={readOnly} height={editorHeight} fitHeight={fitHeight} label={label} language={language}/></EditorActions>
  </Suspense>:<div className="code-loading" style={{height:editorHeight}}><button type="button" className="secondary" onClick={()=>setVisible(true)}>加载代码编辑器</button></div>}
  <div className="code-resizer" role="separator" aria-label="调整代码编辑器高度" aria-orientation="horizontal"
   aria-valuemin={180} aria-valuemax={1800} aria-valuenow={editorHeight} aria-valuetext={editorHeight+' 像素'} tabIndex={0}
   title="上下拖动调整高度，双击恢复默认高度"
   onPointerDown={event=>{
    if(event.button!==0||drag.current)return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current={id:event.pointerId,y:event.clientY,start:editorHeight};
   }}
   onPointerMove={event=>{
    const point=drag.current;
    if(point?.id===event.pointerId)resize(point.start+event.clientY-point.y);
   }}
   onLostPointerCapture={()=>{drag.current=null;}}
   onDoubleClick={()=>setCustomHeight(null)}
   onKeyDown={event=>{
    if(event.key==='ArrowDown')resize(editorHeight+32);
    else if(event.key==='ArrowUp')resize(editorHeight-32);
    else if(event.key==='Home')resize(180);
    else if(event.key==='End')resize(1800);
    else if(event.key==='Enter')setCustomHeight(null);
    else return;
    event.preventDefault();
   }}/>
 </div>;
});
