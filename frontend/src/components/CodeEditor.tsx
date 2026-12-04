import {lazy,memo,Suspense,useCallback,useEffect,useRef,useState,useSyncExternalStore} from 'react';

const Desktop=lazy(()=>import('./DesktopCodeEditor'));
const Mobile=lazy(()=>import('./MobileCodeEditor'));
const MOBILE_QUERY='(max-width:767px), (pointer:coarse)';
let media:MediaQueryList|undefined;
const mobileMedia=()=>media??=window.matchMedia(MOBILE_QUERY);
const subscribe=(change:()=>void)=>{const query=mobileMedia();query.addEventListener('change',change);return()=>query.removeEventListener('change',change);};
const snapshot=()=>mobileMedia().matches;

export type CodeEditorProps={
 value:string;
 onChange:(value:string)=>void;
 readOnly?:boolean;
 height?:number;
 label?:string;
 documentKey?:string;
 language?:'java'|'plaintext';
};
export type EngineProps=CodeEditorProps;

export default memo(function CodeEditor({value,onChange,readOnly=false,height,label='Java 源代码编辑器',documentKey='source',language='java'}:CodeEditorProps){
 const mobile=useSyncExternalStore(subscribe,snapshot,()=>false);
 const [visible,setVisible]=useState(false);
 const host=useRef<HTMLDivElement>(null);
 const change=useRef(onChange);
 change.current=onChange;
 const emit=useCallback((next:string)=>change.current(next),[]);
 const editorHeight=height??(mobile?320:360);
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
 return <div ref={host} className="shared-code-editor" role="group" aria-label={label} data-code-editor-engine={mobile?'codemirror':'monaco'} data-code-editor-active={visible?'true':'false'} data-code-language={language} data-code-document={documentKey} style={{minHeight:editorHeight}}>
  {visible?<Suspense fallback={<div className="code-loading" role="status" style={{height:editorHeight}}>正在加载代码编辑器…</div>}>
   <Engine documentKey={documentKey} value={value} onChange={emit} readOnly={readOnly} height={editorHeight} label={label} language={language}/>
  </Suspense>:<div className="code-loading" style={{height:editorHeight}}><button type="button" className="secondary" onClick={()=>setVisible(true)}>加载代码编辑器</button></div>}
 </div>;
});
