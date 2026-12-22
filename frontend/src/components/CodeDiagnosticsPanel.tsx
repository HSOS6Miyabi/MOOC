import {useId,useLayoutEffect,useRef,useState} from 'react';
import {CircleAlert,X} from 'lucide-react';
import type {StaticFinding,StaticJump,StaticSeverity,StaticState} from '../lib/staticCodeDiagnostics';
import {staticDiagnosticPresentation} from '../lib/staticDiagnosticMessages';
import './code-static-diagnostics.css';

const levels:Record<StaticSeverity,string>={1:'错误',2:'警告',3:'信息',4:'提示'};
export function useCodeDiagnosticsPanel(state:StaticState,documentKey:string,enabled:boolean){
 const panelId=useId(),labelId=panelId+'-label';
 const button=useRef<HTMLButtonElement>(null),panel=useRef<HTMLElement>(null);
 const [openKey,setOpenKey]=useState<string>(),[jump,setJump]=useState<StaticJump>();
 const [position,setPosition]=useState<{left:number;top:number;width:number;maxHeight:number}>();
 const open=enabled&&openKey===documentKey;
 const result=state.phase==='ready'?state.snapshot:undefined;
 const n=result?.findings.filter(item=>item.severity===1).length??0;
 const warnings=result?.findings.filter(item=>item.severity===2).length??0;
 const summary=(n?n+' 个错误':'未发现错误')+(warnings?' · '+warnings+' 个警告':'');
 useLayoutEffect(()=>{if(!enabled||openKey!==undefined&&openKey!==documentKey)setOpenKey(undefined);},[enabled,documentKey,openKey]);
 useLayoutEffect(()=>{
  if(!open)return;
  const popup=panel.current,anchor=button.current;
  if(!popup||!anchor)return;
  const place=()=>{
   const r=anchor.getBoundingClientRect(),view=window.visualViewport;
   const x=view?.offsetLeft??0,y=view?.offsetTop??0,w=view?.width??window.innerWidth,h=view?.height??window.innerHeight;
   if(r.bottom<y||r.top>y+h||r.right<x||r.left>x+w){setOpenKey(undefined);return;}
   const width=Math.max(0,Math.min(448,w-16));
   const height=Math.min(304,popup.scrollHeight+2);
   const below=y+h-r.bottom-14,above=r.top-y-14;
   const useBelow=below>=height||below>=above;
   const maxHeight=Math.max(0,Math.min(304,(useBelow?below:above)));
   const left=Math.max(x+8,Math.min(r.right-width,x+w-width-8));
   const top=useBelow?r.bottom+6:Math.max(y+8,r.top-6-Math.min(height,maxHeight));
   setPosition(previous=>previous?.left===left&&previous.top===top&&previous.width===width&&previous.maxHeight===maxHeight?previous:{left,top,width,maxHeight});
  };
  place();
  const observer=typeof ResizeObserver==='undefined'?undefined:new ResizeObserver(place);
  observer?.observe(popup);observer?.observe(anchor);
  const onOutside=(e:PointerEvent)=>{if(e.target instanceof Node&&!popup.contains(e.target)&&!anchor.contains(e.target))setOpenKey(undefined);};
  document.addEventListener('pointerdown',onOutside,true);
  window.addEventListener('resize',place);window.addEventListener('scroll',place,true);
  const view=window.visualViewport;view?.addEventListener('resize',place);view?.addEventListener('scroll',place);
  return()=>{observer?.disconnect();document.removeEventListener('pointerdown',onOutside,true);window.removeEventListener('resize',place);window.removeEventListener('scroll',place,true);view?.removeEventListener('resize',place);view?.removeEventListener('scroll',place);setPosition(undefined);};
 },[open]);
 useLayoutEffect(()=>{if(open&&position)panel.current?.focus({preventScroll:true});},[open,!!position]);
 function close(restore:boolean){setOpenKey(undefined);if(restore)button.current?.focus({preventScroll:true});}
 function select(finding:StaticFinding){
  if(!result)return;
  close(false);setJump({snapshot:result,finding});
 }
 return {
  jump:jump&&jump.snapshot===result?jump:undefined,
  button:enabled?<button ref={button} type="button" className="secondary java-static-diagnostics-toggle" aria-label={result?'错误（'+n+'）':'错误'}
   aria-expanded={open} aria-controls={open?panelId:undefined} title="错误" onClick={()=>{if(open)close(true);else setOpenKey(documentKey);}}>
   <CircleAlert size={17} aria-hidden="true"/><span className="java-toolbar-button-text">错误</span>
   {result&&<span className="java-static-diagnostic-count" aria-hidden="true">{n}</span>}
  </button>:null,
  panel:open?<section ref={panel} id={panelId} className="java-static-diagnostics-panel" aria-labelledby={labelId}
   style={position??{top:0,left:0,visibility:'hidden'}} tabIndex={-1} onKeyDown={event=>{
   if(event.key==='Escape'&&!event.nativeEvent.isComposing&&event.keyCode!==229){event.preventDefault();event.stopPropagation();close(true);}
  }}>
   <div className="java-static-diagnostics-heading"><strong id={labelId}>当前文件</strong>
    <button type="button" className="secondary" aria-label="关闭错误列表" title="关闭" onClick={()=>close(true)}><X size={16} aria-hidden="true"/></button>
   </div>
   <span role="status" className="java-static-diagnostics-summary muted">{state.phase==='checking'?'正在检查当前文件…':state.phase==='hidden'?'编辑器可见后检查当前文件。':
      !result?'错误检查暂不可用；仍可编辑或运行代码。':result.incomplete?'部分问题未显示。':summary}</span>
   <div className="java-static-diagnostics-body">
    {!!result?.findings.length&&<ul aria-label="当前文件问题">
     {result.findings.map(item=>{const shown=staticDiagnosticPresentation(item.message);return <li key={item.key}><button type="button" onClick={()=>select(item)}>
      <span className={'java-static-diagnostic-level level-'+item.severity}>{levels[item.severity]}</span>
      <span className="java-static-diagnostic-location">{item.start.line+1}:{item.start.character+1}</span>
      <span className="java-static-diagnostic-message"><span>{shown.text}</span>{(item.source||shown.original)&&<small className="java-static-diagnostic-original">
       {item.source&&<span className="java-static-diagnostic-source">来源：{item.source}</span>}
       {shown.original&&<span>原文：{shown.original}</span>}
      </small>}</span>
     </button></li>;})}
    </ul>}
   </div>
  </section>:null,
 };
}
