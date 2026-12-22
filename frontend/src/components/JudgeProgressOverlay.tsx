import {createContext,useCallback,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Clock3,ListChecks,LoaderCircle,TriangleAlert,X} from 'lucide-react';
import './judge-progress-overlay.css';

type Update={id:string;title:string;phase:string;label:string};
type Entry=Update&{dismissed:boolean};
type Bus={
 report:(source:string,update:Update|null)=>void;
 focus:(host:HTMLElement)=>()=>void;
};
const ProgressContext=createContext<Bus|null>(null);
const terminal=(phase:string)=>phase==='finished'||phase==='failed'||phase==='cancelled';

export function useJudgeProgressOverlay(source:string,id:string|undefined,title:string,phase:string,label:string){
 const report=useContext(ProgressContext)?.report;
 useLayoutEffect(()=>()=>report?.(source,null),[report,source]);
 useLayoutEffect(()=>{
  report?.(source,id&&label?{id,title,phase,label}:null);
 },[report,source,id,title,phase,label]);
}

export function useJudgeProgressFocusHost(root:{current:HTMLElement|null},focused:boolean){
 const focus=useContext(ProgressContext)?.focus;
 useLayoutEffect(()=>{
  if(focused&&root.current)return focus?.(root.current);
 },[focus,focused,root]);
}

export function JudgeProgressOverlayProvider({children}:{children:ReactNode}){
 const [entries,setEntries]=useState(new Map<string,Entry>());
 const [focusHost,setFocusHost]=useState<HTMLElement|null>(null);
 const [fullscreen,setFullscreen]=useState<Element|null>(()=>document.fullscreenElement);
 const dismissOpener=useRef<{button:HTMLButtonElement;target:HTMLElement}|null>(null);
 const report=useCallback((source:string,update:Update|null)=>{
  setEntries(previous=>{
   const before=previous.get(source);
   if(!update){
    // The refreshed grade can remove a completed job card immediately after
    // its final event. Keep that real outcome available until another job.
    if(!before||terminal(before.phase))return previous;
    const next=new Map(previous);next.delete(source);return next;
   }
   if(before?.id===update.id&&before.phase===update.phase&&before.label===update.label&&before.title===update.title)return previous;
   const next=new Map(previous);
   if(before?.id!==update.id){
    for(const [key,entry] of next)if(terminal(entry.phase))next.delete(key);
    next.delete(source); // A new job, not another event for the same job.
   }
   next.set(source,{...update,dismissed:before?.id===update.id&&before.dismissed});
   return next;
  });
 },[]);
 const focus=useCallback((host:HTMLElement)=>{
  setFocusHost(host);
  return ()=>setFocusHost(current=>current===host?null:current);
 },[]);
 const bus=useMemo(()=>({report,focus}),[report,focus]);
 useEffect(()=>{
  const sync=()=>setFullscreen(document.fullscreenElement);
  document.addEventListener('fullscreenchange',sync);sync();
  return ()=>document.removeEventListener('fullscreenchange',sync);
 },[]);
 const candidates=[...entries].reverse().filter(([,entry])=>!entry.dismissed);
 const current=candidates.find(([,entry])=>!terminal(entry.phase))??candidates[0];
 const host=focusHost&&(!fullscreen||fullscreen.contains(focusHost))?focusHost:
  !fullscreen||fullscreen===document.documentElement?document.body:
  fullscreen instanceof HTMLElement&&!fullscreen.matches('video,audio,iframe,object,embed,canvas,img')?fullscreen:null;
 let overlay:ReactNode=null;
 if(host&&current){
  const [source,entry]=current;
  const problem=['failed','cancelled','unavailable'].includes(entry.phase);
  const Icon=problem?TriangleAlert:entry.phase==='finished'?ListChecks:entry.phase==='queued'?Clock3:LoaderCircle;
  overlay=createPortal(<section className="judge-progress-toast" aria-label="判题进度" data-phase={entry.phase}>
   <div className="judge-progress-copy" role="status" aria-live="polite" aria-atomic="true">
    <Icon size={17} aria-hidden="true"/><span><strong>{entry.title}</strong><span>{entry.label}</span></span>
   </div>
   <button type="button" aria-label="关闭判题进度" title="关闭判题进度"
    onFocus={event=>{
     const target=event.relatedTarget;
     dismissOpener.current=target instanceof HTMLElement&&host.contains(target)
      ?{button:event.currentTarget,target}:null;
    }}
    onMouseDown={event=>event.preventDefault()} onClick={event=>{
    const opener=dismissOpener.current;
    if(event.detail===0&&opener?.button===event.currentTarget&&document.activeElement===event.currentTarget
     &&opener.target.isConnected&&host.contains(opener.target)&&!opener.target.closest('[inert]')){
     opener.target.focus({preventScroll:true});
    }
    dismissOpener.current=null;
    setEntries(previous=>{
     const open=previous.get(source);
     if(open?.id!==entry.id||open.dismissed)return previous;
     return new Map(previous).set(source,{...open,dismissed:true});
    });
   }}><X size={17} aria-hidden="true"/></button>
  </section>,host);
 }
 return <ProgressContext.Provider value={bus}>{children}{overlay}</ProgressContext.Provider>;
}
