import {useId,useLayoutEffect,useRef,useState} from 'react';
import {CircleAlert,X} from 'lucide-react';
import type {StaticFinding,StaticJump,StaticSeverity,StaticState} from '../lib/staticCodeDiagnostics';
import './code-static-diagnostics.css';

const levels:Record<StaticSeverity,string>={1:'错误',2:'警告',3:'信息',4:'提示'};
export function useCodeDiagnosticsPanel(state:StaticState,documentKey:string,enabled:boolean){
 const panelId=useId(),labelId=panelId+'-label';
 const button=useRef<HTMLButtonElement>(null),panel=useRef<HTMLElement>(null);
 const [openKey,setOpenKey]=useState<string>(),[jump,setJump]=useState<StaticJump>();
 const open=enabled&&openKey===documentKey;
 const result=state.phase==='ready'?state.snapshot:undefined;
 const n=result?.findings.filter(item=>item.severity===1).length??0;
 const warnings=result?.findings.filter(item=>item.severity===2).length??0;
 const summary=(n?n+' 个错误':'未发现错误')+(warnings?' · '+warnings+' 个警告':'');
 useLayoutEffect(()=>{if(open)panel.current?.focus({preventScroll:true});},[open]);
 function close(restore:boolean){setOpenKey(undefined);if(restore)button.current?.focus({preventScroll:true});}
 function select(finding:StaticFinding){
  if(!result)return;
  close(false);setJump({snapshot:result,finding});
 }
 return {
  jump:jump&&jump.snapshot===result?jump:undefined,
  button:enabled?<button ref={button} type="button" className="secondary java-static-diagnostics-toggle" aria-label={n?'错误（'+n+'）':'错误'}
   aria-expanded={open} aria-controls={open?panelId:undefined} title="错误" onClick={()=>{if(open)close(true);else setOpenKey(documentKey);}}>
   <CircleAlert size={17} aria-hidden="true"/><span className="java-toolbar-button-text">错误</span>
   {!!n&&<span className="java-static-diagnostic-count" aria-hidden="true">{n}</span>}
  </button>:null,
  panel:open?<section ref={panel} id={panelId} className="java-static-diagnostics-panel" aria-labelledby={labelId} tabIndex={-1} onKeyDown={event=>{
   if(event.key==='Escape'&&!event.nativeEvent.isComposing&&event.keyCode!==229){event.preventDefault();event.stopPropagation();close(true);}
  }}>
   <div className="java-static-diagnostics-heading"><strong id={labelId}>静态诊断</strong>
    <span role="status" className="java-static-diagnostics-summary muted">{state.phase==='checking'?'正在检查当前文件…':state.phase==='hidden'?'编辑器可见后检查当前文件。':
      !result?'静态诊断暂不可用；仍可编辑或运行代码。':result.incomplete?'部分诊断未显示。':summary}</span>
    <button type="button" className="secondary" aria-label="关闭静态诊断" title="关闭" onClick={()=>close(true)}><X size={16} aria-hidden="true"/></button>
   </div>
   <div className="java-static-diagnostics-body">
    {!!result?.findings.length&&<ul aria-label="当前文件诊断">
     {result.findings.map(item=><li key={item.key}><button type="button" onClick={()=>select(item)}>
      <span className={'java-static-diagnostic-level level-'+item.severity}>{levels[item.severity]}</span>
      <span className="java-static-diagnostic-location">{item.start.line+1}:{item.start.character+1}</span>
      <span className="java-static-diagnostic-message">{item.message}</span>
     </button></li>)}
    </ul>}
   </div>
  </section>:null,
 };
}
