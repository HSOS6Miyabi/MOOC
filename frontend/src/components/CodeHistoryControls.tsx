import {History,RotateCcw} from 'lucide-react';
import {useContext,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {EditorPolicy} from './EditorActions';
import {appendCodeVersion,cloneHistorySnapshot,historyMayAccess,readCodeHistory,replaceCodeFromHistory,sameHistorySnapshot,sameHistoryStructure,writeCodeVersion,
 type CodeHistoryConfig,type CodeVersion,type HistoryReason,type HistorySnapshot} from '../lib/codeHistory';
import './code-history.css';

type Props={
 config:CodeHistoryConfig;value:HistorySnapshot;apply:(next:HistorySnapshot)=>void;
 disabled?:boolean;validate?:(next:HistorySnapshot)=>boolean;
};
const checkpointMessage='无法保存将被替换的代码，当前代码没有改变。请先另存代码，或释放此浏览器的存储空间后重试。';
const reasonLabel={auto:'编辑快照','before-reset':'重置之前','before-restore':'还原之前'};
const prefix=(text:string)=>text.length>64000?text.slice(0,64000)+'\n…（预览已截断，还原时使用完整版本）':text;
type View={kind:'history';selection:string|null}|{kind:'reset'};

export default function CodeHistoryControls(props:Props){
 const {clipboardRestricted,browserRestricted}=useContext(EditorPolicy);
 const protectedSource=!!props.config.sessionOnly||clipboardRestricted||browserRestricted;
 // React discards any loaded snapshots immediately when the account, scope or policy changes.
 return <ScopedHistory key={props.config.identity+(protectedSource?'#private':'#normal')} {...props}
  storageKey={protectedSource?null:props.config.key} hideCode={protectedSource}/>;
}

function ScopedHistory({config,value,apply,disabled=false,validate,storageKey,hideCode}:Props&{storageKey:string|null;hideCode:boolean}){
 const [view,setView]=useState<View|null>(null),[rows,setRows]=useState<CodeVersion[]>([]);
 const [error,setError]=useState(''),[notice,setNotice]=useState(''),[storageWarning,setStorageWarning]=useState(false);
 const dialog=useRef<HTMLDialogElement>(null),opener=useRef<HTMLElement|null>(null);
 const volatile=useRef<CodeVersion[]>([]),last=useRef(value),observed=useRef(value),scheduled=useRef<{snapshot:HistorySnapshot;timer:number}|null>(null);
 const latest=useRef({value,apply,validate,disabled});latest.current={value,apply,validate,disabled};
 const openedFrom=useRef<HistorySnapshot|null>(null),mounted=useRef(false);
 const mayAccess=()=>historyMayAccess(mounted.current,latest.current.disabled);

 function getRows(){
  if(!mayAccess())return [];
  if(!storageKey)return volatile.current;
  return readCodeHistory(window.localStorage,storageKey);
 }
 function record(next:HistorySnapshot,why:HistoryReason,visible=true){
  if(!mayAccess())return false;
  try{
   const items=storageKey?writeCodeVersion(window.localStorage,storageKey,next,why):appendCodeVersion(volatile.current,next,why)?.rows;
   if(!items){if(visible)setStorageWarning(true);return false;}
   if(!storageKey)volatile.current=items;
   last.current=next;
   if(visible){setStorageWarning(false);setRows(items);}
   return true;
  }catch{if(visible)setStorageWarning(true);return false;}
 }
 function cancelTimer(){
  if(scheduled.current)window.clearTimeout(scheduled.current.timer);
  scheduled.current=null;
 }
 useLayoutEffect(()=>{
  mounted.current=true;
  return ()=>{mounted.current=false;cancelTimer();};
 },[]);
 useEffect(()=>{
  const before=observed.current;
  observed.current=value;
  if(disabled){cancelTimer();return;}
  if(!sameHistoryStructure(before,value))record(before,'auto');
  if(sameHistorySnapshot(last.current,value)){cancelTimer();return;}
  cancelTimer();
  const timer=window.setTimeout(()=>{scheduled.current=null;if(mayAccess())record(value,'auto');},1250);
  scheduled.current={snapshot:value,timer};
  return ()=>{window.clearTimeout(timer);};
 },[value,disabled,storageKey]);
 useEffect(()=>{
  const flush=()=>{
   if(scheduled.current&&mayAccess()){const {snapshot}=scheduled.current;cancelTimer();record(snapshot,'auto',false);}
  };
  window.addEventListener('pagehide',flush);
  return ()=>{window.removeEventListener('pagehide',flush);cancelTimer();};
 },[storageKey]);
 useEffect(()=>{
  if(disabled||!view||!storageKey)return;
  const changed=(event:StorageEvent)=>{
   if(!mayAccess()||(event.key!==storageKey&&event.key!==null))return;
   try{
    const fresh=getRows();
    setRows(fresh);
    if(view.kind==='history'&&view.selection&&!fresh.some(v=>v.id===view.selection)){
     setView({kind:'history',selection:null});setError('此版本已在另一标签页更新，请重新选择。');
    }
   }catch{setStorageWarning(true);}
  };
  window.addEventListener('storage',changed);return()=>window.removeEventListener('storage',changed);
 },[disabled,view,storageKey]);
 function close(){
  setView(null);setError('');openedFrom.current=null;
  requestAnimationFrame(()=>opener.current?.isConnected&&opener.current.focus({preventScroll:true}));
 }
 useLayoutEffect(()=>{
  if(disabled){
   cancelTimer();
   volatile.current=[];
   setRows(previous=>previous.length?[]:previous);
   if(view)close();
   return;
  }
  const el=dialog.current;
  if(!el||!view)return;
  if(!el.open)el.showModal();
 },[!!view,disabled]);
 function open(next:View,trigger:HTMLElement){
  if(!mayAccess())return;
  opener.current=trigger;openedFrom.current=cloneHistorySnapshot(latest.current.value);
  setError('');setNotice('');
  try{setRows(getRows());}catch{setRows([]);setStorageWarning(true);}
  setView(next);
 }
 function replace(){
  const current=latest.current;
  if(!mayAccess()||!view)return;
  let requested:HistorySnapshot|undefined;
  try{requested=view.kind==='reset'?config.reset:getRows().find(v=>v.id===view.selection)?.snapshot;}
  catch{setError(checkpointMessage);return;}
  if(!requested){setError('此历史版本已不可用，请重新选择。');return;}
  const result=replaceCodeFromHistory({current:current.value,openedFrom:openedFrom.current,requested,
   disabled:current.disabled,validate:current.validate,apply:current.apply,
   checkpoint:before=>{cancelTimer();return record(before,view.kind==='reset'?'before-reset':'before-restore');}});
  if(result==='changed'){setError('当前代码已改变。请关闭后重新打开，避免覆盖较新的版本。');return;}
  if(result==='invalid'){setError('此版本不符合当前编辑器的文件限制，没有覆盖当前代码。');return;}
  if(result==='checkpoint-failed'){setError(checkpointMessage);return;}
  if(result==='locked')return;
  close();
  if(result==='applied')setNotice(view.kind==='reset'?'已重置代码。重置前的版本已记入历史。':'已还原代码。还原前的版本已记入历史。');
 }
 const resetAction=config.resetActionLabel??'重置代码';
 const selected=view?.kind==='history'?rows.find(version=>version.id===view.selection):null;
 const preview=view?.kind==='reset'?config.reset:selected?.snapshot;
 return <div className="code-history-tools" data-code-history>
  {!disabled&&<>
   <button type="button" className="secondary code-history-button" aria-label={resetAction} title={resetAction} aria-haspopup="dialog"
     disabled={sameHistorySnapshot(value,config.reset)} onClick={e=>open({kind:'reset'},e.currentTarget)}><RotateCcw size={16} aria-hidden="true"/><span>重置</span></button>
   <button type="button" className="secondary code-history-button" aria-label="代码历史" title="代码历史" aria-haspopup="dialog"
     onClick={e=>open({kind:'history',selection:null},e.currentTarget)}><History size={16} aria-hidden="true"/><span>历史</span></button>
   {notice&&<span className="sr-only" role="status">{notice}</span>}
  </>}
  {view&&!disabled&&<dialog ref={dialog} className="modal code-history-dialog" aria-label={view.kind==='reset'?resetAction:'代码历史'}
   onCancel={e=>{e.preventDefault();e.stopPropagation();close();}} onSubmit={e=>{e.preventDefault();e.stopPropagation();}}>
   <div className="dialog code-history-panel">
    <header><h2>{view.kind==='reset'?resetAction:'代码历史'}</h2>
     <button type="button" className="secondary" autoFocus onClick={close}>关闭</button></header>
    <p className="muted">{storageKey?'仅本机浏览器保存，最多可查看最近 30 天的 16 个版本。历史不会上传。':'只在当前编辑页保留，刷新或退出后不保存。'}
     {hideCode?' 此场景不显示可复制的代码预览。':''}</p>
    {storageWarning&&<p role="alert">部分版本未能保存。请检查浏览器存储或源码体积。</p>}
    {view.kind==='reset'?<p>{config.resetLabel}。重置前会先保存当前文件。</p>:
     rows.length?<ol className="code-history-list" aria-label="已有代码版本">{rows.map(version=><li key={version.id}>
      <button type="button" className="secondary" aria-pressed={version.id===view.selection}
       onClick={()=>{setView({kind:'history',selection:version.id});setError('');}}>
       <time dateTime={new Date(version.at).toISOString()}>{new Date(version.at).toLocaleString()}</time>
       <span>{reasonLabel[version.reason]} · {version.snapshot.files.length} 个文件</span>
      </button>
     </li>)}</ol>:<p>还没有可用的历史版本。编辑后稍等，系统会自动保存快照。</p>}
    {preview&&<section aria-label="所选版本预览" className="code-history-preview">
     {preview.files.length===0&&<p>这个版本没有文件。</p>}
     {preview.files.map(file=>hideCode?<p key={file.name} className="code-history-protected">{file.name}</p>:
      <details key={file.name}><summary>{file.name}</summary><pre>{prefix(file.content)||'（空文件）'}</pre></details>)}
    </section>}
    {error&&<p className="error" role="alert">{error}</p>}
    <div className="actions">
     <button type="button" className="secondary" onClick={close}>取消</button>
     <button type="button" disabled={!preview} onClick={replace}>{view.kind==='reset'?(config.resetConfirmLabel??'确认重置'):'还原此版本'}</button>
    </div>
   </div>
  </dialog>}
 </div>;
}
