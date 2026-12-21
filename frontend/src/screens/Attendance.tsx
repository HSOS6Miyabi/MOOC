import {useCallback,useEffect,useMemo,useRef,useState,type FormEvent,type ReactNode} from 'react';
import {ArrowLeft,CheckCircle2,RefreshCw,MapPin,Wifi,Maximize,Monitor,X} from 'lucide-react';
import {request} from '../lib/api';
import {usePersistentPageSize} from '../lib/usePersistentPageSize';
import {PageSizeSelect} from '../components/AdminTableTools';
import AdminDateRange,{invalidDateRange} from '../components/AdminDateRange';
import {AttendanceReadTimeout,withAttendanceReadTimeout} from '../lib/attendanceRead';
import {useNavigationProtection} from '../lib/navigationGuard';
import {csv} from '../lib/export';
import {Panel,ErrorMessage,Empty} from '../components/ui';
import Chart from '../components/Chart';
import './attendance.css';

type Activity={id:string;title:string;starts_at:string;ends_at:string;code_enabled:boolean;location_enabled:boolean;network_enabled:boolean;version:number;latitude?:number|null;longitude?:number|null;network_cidr?:string|null;rotation_seconds?:number;radius_m?:number;max_accuracy_m?:number;expected?:number;present_count?:number;present?:boolean;source?:'manual'|'self'|null;updated_at?:string|null;can_submit?:boolean};
type Student={id:string;username:string;display_name:string;student_no:string;present:boolean;source:'manual'|'self'|null;updated_at:string|null;version:number};
type Detail={attendance:Activity;items:Student[];server_time:string};
type List={items:Activity[];server_time:string};
type CodeSnapshot={attendance_id:string;version:number;code:string|null;valid_until:string|null;server_time:string};
type Position={latitude:number;longitude:number;accuracy:number;observed_at:string};
type Draft={title:string;starts_at:string;ends_at:string;code_enabled:boolean;location_enabled:boolean;network_enabled:boolean;latitude:string;longitude:string;network_cidr:string};
type Sort={key:string;desc:boolean};
type SortValue=string|number|boolean|null|undefined;
type Column<T>={key:string;label:string;value?:(row:T)=>SortValue;render:(row:T)=>ReactNode;wide?:boolean};
const failure='考勤未通过，请重试或联系教师。';
const networkFailure='无法连接考勤服务，请确认已连接校内网络后重试。';
const formatDate=(s?:string|null)=>s?new Date(s).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'—';
const sourceLabel=(s?:Activity['source'])=>s==='manual'?'教师设置':s==='self'?'自主考勤':'—';
const localDate=(date:Date)=>new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,19);
const newDraft=():Draft=>{const now=new Date();return {title:'',starts_at:localDate(now),ends_at:localDate(new Date(now.getTime()+3600000)),code_enabled:false,location_enabled:false,network_enabled:false,latitude:'',longitude:'',network_cidr:''};};
const editDraft=(a:Activity):Draft=>({title:a.title,starts_at:localDate(new Date(a.starts_at)),ends_at:localDate(new Date(a.ends_at)),code_enabled:a.code_enabled,location_enabled:a.location_enabled,network_enabled:a.network_enabled,latitude:String(a.latitude??''),longitude:String(a.longitude??''),network_cidr:a.network_cidr??''});
const methodLabel=(a:Activity)=>[a.code_enabled?'动态码':'',a.location_enabled?'定位':'',a.network_enabled?'校内网络':''].filter(Boolean).join('、')||'教师设置';
const phase=(a:Pick<Activity,'starts_at'|'ends_at'>,now:number)=>now<Date.parse(a.starts_at)?'未开始':now>=Date.parse(a.ends_at)?'已结束':'进行中';
const phaseOrder=(a:Activity,now:number)=>now<Date.parse(a.starts_at)?0:now>=Date.parse(a.ends_at)?2:1;
const percent=(p:number|null|undefined)=>p==null?'—':p.toFixed(1)+'%';
const hasOwn=(o:object,k:string)=>Object.prototype.hasOwnProperty.call(o,k);

const attendanceCollator=new Intl.Collator('zh-CN',{numeric:true});
function compare(x:SortValue,y:SortValue){
 if(x==null)return y==null?0:1;
 if(y==null)return -1;
 if(typeof x==='number'&&typeof y==='number')return x-y;
 if(typeof x==='boolean'&&typeof y==='boolean')return Number(x)-Number(y);
 return attendanceCollator.compare(String(x),String(y));
}
function Status({children,tone='neutral'}:{children:ReactNode;tone?:'neutral'|'active'|'present'|'absent'}){
 return <span className={'attendance-status attendance-status-'+tone}>{children}</span>;
}
function AttendanceTable<T extends {id:string}>({rows,columns,sort,onSort,label,preferenceName,page:controlledPage,onPageChange}:{rows:T[];columns:Column<T>[];sort:Sort;onSort:(s:Sort)=>void;label:string;preferenceName:string;page?:number;onPageChange?:(page:number)=>void}){
 const [localPage,setLocalPage]=useState(1);
 const [pageSize,setPageSize]=usePersistentPageSize(preferenceName,50);
 const page=controlledPage??localPage,setPage=onPageChange??setLocalPage;
 const sortable=columns.filter(c=>c.value);
 const changeSort=(value:Sort)=>{setPage(1);onSort(value);};
 const ordered=useMemo(()=>{
  const column=columns.find(c=>c.key===sort.key);
  if(!column?.value)return rows;
  const value=column.value;
  return rows.map(row=>({row,key:value(row)})).sort((a,b)=>{const result=compare(a.key,b.key);return a.key==null||b.key==null?result:(sort.desc?-result:result);}).map(entry=>entry.row);
 },[rows,columns,sort]);
 const pages=Math.max(1,Math.ceil(ordered.length/pageSize)),currentPage=Math.min(page,pages);
 useEffect(()=>{if(page!==currentPage)setPage(currentPage);},[page,currentPage,setPage]);
 const visible=ordered.slice((currentPage-1)*pageSize,currentPage*pageSize);
 return <>
  <div className="attendance-mobile-sort"><label>排序方式<select aria-label={label+'排序方式'} value={sort.key} onChange={e=>changeSort({key:e.target.value,desc:false})}>{sortable.map(c=><option key={c.key} value={c.key}>{c.label}</option>)}</select></label><button type="button" className="secondary" aria-label={sort.desc?'改为升序':'改为降序'} onClick={()=>changeSort({...sort,desc:!sort.desc})}>{sort.desc?'降序 ↓':'升序 ↑'}</button></div>
  <div className="table-scroll attendance-table" tabIndex={0} role="region" aria-label={label}><table role="table">
   <thead role="rowgroup"><tr role="row">{columns.map(c=><th key={c.key} role="columnheader" scope="col" aria-sort={c.value?(sort.key===c.key?(sort.desc?'descending':'ascending'):'none'):undefined}>{c.value?<button type="button" className="text-button attendance-sort" onClick={()=>changeSort({key:c.key,desc:sort.key===c.key?!sort.desc:false})}>{c.label}{sort.key===c.key?(sort.desc?' ↓':' ↑'):''}</button>:c.label}</th>)}</tr></thead>
   <tbody role="rowgroup">{visible.map(row=><tr role="row" key={row.id}>{columns.map(c=><td role="cell" key={c.key} data-label={c.label} className={c.wide?'attendance-cell-wide':undefined}><span className="attendance-cell-label" aria-hidden="true">{c.label}</span>{c.render(row)}</td>)}</tr>)}</tbody>
  </table></div>
  <nav className="workspace-pagination attendance-pagination" aria-label={label+'分页'}><button type="button" className="secondary" disabled={currentPage<=1} onClick={()=>setPage(currentPage-1)}>上一页</button><span aria-live="polite">{currentPage} / {pages} 页 · {ordered.length} 条</span><button type="button" className="secondary" disabled={currentPage>=pages} onClick={()=>setPage(currentPage+1)}>下一页</button><PageSizeSelect pageSize={pageSize} onPageSize={size=>{setPageSize(size);setPage(1);}}/></nav>
 </>;
}
function position():Promise<Position>{
 return new Promise((resolve,reject)=>{
  if(!window.isSecureContext||!navigator.geolocation){reject(new Error('请使用支持精确定位的浏览器。'));return;}
  navigator.geolocation.getCurrentPosition(p=>resolve({latitude:p.coords.latitude,longitude:p.coords.longitude,accuracy:p.coords.accuracy,observed_at:new Date(p.timestamp).toISOString()}),()=>reject(new Error('无法获取当前位置，请检查定位权限。')),{enableHighAccuracy:true,maximumAge:0,timeout:20000});
 });
}
class CampusUnavailable extends Error {}
class CampusRejected extends Error {}
async function campusRequest<T>(url:string,payload:object,signal:AbortSignal):Promise<T>{
 const controller=new AbortController();
 const abort=()=>controller.abort();
 if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
 const timer=window.setTimeout(abort,3500);
 try{
  const res=await fetch(url,{method:'POST',mode:'cors',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:controller.signal});
  if(!res.ok)throw new CampusRejected('校内考勤接口未通过校验，请联系管理员检查配置。');
  return await res.json() as T;
 }catch(e){
  if(!signal.aborted&&(controller.signal.aborted||e instanceof TypeError))throw new CampusUnavailable(networkFailure);
  throw e;
 }finally{window.clearTimeout(timer);signal.removeEventListener('abort',abort);}
}
function watchAttendance(base:string,id:string,onValue:(kind:string,value:any)=>boolean,onError:(message:string,revoked:boolean)=>void,onClose:()=>void){
 const query=id?'?'+new URLSearchParams({attendance_id:id}):'';
 let source:EventSource|undefined,timer:number|undefined,first:number|undefined,stopped=false,attempt=0;
 const delays=[250,750,1500,3000,6000];
 function clear(){window.clearTimeout(timer);window.clearTimeout(first);timer=first=undefined;source?.close();source=undefined;}
 function close(){stopped=true;clear();}
 function fail(current:EventSource|undefined){
  if(stopped||source!==current)return;
  clear();onClose();
  if(attempt<delays.length)timer=window.setTimeout(open,delays[attempt++]);
  else{close();onError('实时考勤连接中断。可以手动刷新或重新连接。',false);}
 }
 function open(){
  if(stopped)return;
  let stream:EventSource;
  try{stream=new EventSource('/api/v1'+base+'/events'+query);}catch{fail(undefined);return;}
  source=stream;
  first=window.setTimeout(()=>fail(stream),15000);
  for(const kind of ['attendance-list','attendance-detail','attendance-code']){
   stream.addEventListener(kind,(event:MessageEvent)=>{
    if(stopped||source!==stream)return;
    try{if(onValue(kind,JSON.parse(event.data))&&kind!=='attendance-code'){window.clearTimeout(first);first=undefined;}}catch{/* wait for a valid snapshot */}
   });
  }
  stream.addEventListener('attendance-unavailable',(event:MessageEvent)=>{
   if(stopped||source!==stream)return;
   try{
    const status=JSON.parse(event.data)?.status;
    if([401,403,404,410,423,428].includes(status)){
     close();onClose();onError('考勤权限或该项考勤已变更，请刷新查看。',true);return;
    }
   }catch{/* a malformed event is handled like a disconnect */}
   fail(stream);
  });
  stream.onerror=()=>fail(stream);
 }
 open();return close;
}
function TeacherCode({activity,offset,code}:{activity:Activity;offset:number;code:CodeSnapshot|null}){
 const [clock,setClock]=useState(Date.now());
 const [displayOpen,setDisplayOpen]=useState(false),display=useRef<HTMLDialogElement>(null),ownedFullscreen=useRef(false);
 function closeFullscreen(){if(ownedFullscreen.current&&document.fullscreenElement===document.documentElement)void document.exitFullscreen().catch(()=>{});ownedFullscreen.current=false;}
 useEffect(()=>()=>closeFullscreen(),[]);
 function openDisplay(){setDisplayOpen(true);display.current?.showModal();}
 function fullscreen(){if(document.fullscreenElement)return;void document.documentElement.requestFullscreen?.().then(()=>{if(display.current?.open)ownedFullscreen.current=true;else if(document.fullscreenElement===document.documentElement)void document.exitFullscreen().catch(()=>{});}).catch(()=>{});}
 const duration=(activity.rotation_seconds??7)*1000;
 useEffect(()=>{const ticker=window.setInterval(()=>setClock(Date.now()),200);return()=>window.clearInterval(ticker);},[]);
 const exact=code?.attendance_id===activity.id&&code.version===activity.version?code:null;
 const serverClock=clock+offset,remaining=exact?.valid_until?Math.max(0,Date.parse(exact.valid_until)-serverClock):0;
 const status=phase(activity,serverClock),shownCode=status==='进行中'&&remaining>0?exact?.code:'';
 return <Panel title="教师动态码" actions={<button type="button" className="secondary" onClick={openDisplay}><Monitor size={16}/>大屏展示</button>}><div className="attendance-code-card">
  <p className="muted">请在课堂内展示动态码。</p>
  <div className="attendance-code-display" aria-label="当前考勤动态码" aria-live="off">{(shownCode||'····').split('').map((digit,i)=><span key={i}>{digit}</span>)}</div>
  {shownCode?<><progress className="attendance-code-progress" aria-label="动态码剩余时间" max={duration} value={Math.min(duration,remaining)}/><p className="attendance-countdown">{Math.ceil(remaining/1000)} 秒后轮换 <span className="muted">· 每 {activity.rotation_seconds} 秒更新</span></p></>:<p className="muted">考勤开放期间显示动态码。</p>}
 </div>
 <dialog ref={display} className="attendance-presentation" aria-labelledby="attendance-display-title" onClose={()=>{setDisplayOpen(false);closeFullscreen();}}>
  {displayOpen&&<div className="attendance-presentation-inner">
   <div className="attendance-presentation-toolbar"><span>课堂考勤</span><div><button type="button" className="secondary" onClick={fullscreen}><Maximize size={18}/>全屏显示</button><button type="button" className="secondary" onClick={()=>display.current?.close()}><X size={18}/>退出大屏</button></div></div>
   <div className="attendance-presentation-content"><h2 id="attendance-display-title">{activity.title}</h2>
    <p>{status==='未开始'?'考勤尚未开始':status==='已结束'?'考勤已结束':shownCode?'请打开课程考勤，输入下方四位数字。':'正在读取考勤码…'}</p>
    <div className="attendance-presentation-code" aria-label="大屏考勤码">{(shownCode||'····').split('').map((digit,i)=><span key={i}>{digit}</span>)}</div>
    {status==='进行中'&&<p className="attendance-presentation-footer">请在考勤截止前完成操作。</p>}
   </div>
  </div>}
 </dialog>
 </Panel>;
}

type Prepared={challenge:string;position?:Position;networkUrl?:string};
function StudentCheckin({classId,activity,onSuccess,onBusyChange}:{classId:string;activity:Activity;onSuccess:()=>void;onBusyChange:(busy:boolean)=>void}){
 const [prepared,setPrepared]=useState<Prepared|null>(null),[digits,setDigits]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[done,setDone]=useState(false);
 const lock=useRef(false),active=useRef(true),input=useRef<HTMLInputElement>(null),controller=useRef<AbortController|null>(null);
 useEffect(()=>{
  active.current=true;
  function visibility(){if(document.visibilityState!=='visible'){controller.current?.abort();setPrepared(null);setDigits('');}}
  document.addEventListener('visibilitychange',visibility);
  return()=>{active.current=false;controller.current?.abort();document.removeEventListener('visibilitychange',visibility);};
 },[]);
 useEffect(()=>{onBusyChange(busy);return()=>onBusyChange(false);},[busy,onBusyChange]);
 const endpoint=`/classes/${classId}/attendance/${activity.id}` as const;
 function success(){if(active.current){setDone(true);setPrepared(null);setDigits('');onSuccess();}}
 async function send(p:Prepared,code?:string,signal?:AbortSignal){
  if(document.visibilityState!=='visible')throw new Error(failure);
  if(activity.network_enabled){
   if(!p.networkUrl||!signal)throw new Error(failure);
   const result=await campusRequest<{present:boolean}>(p.networkUrl,{ticket:p.challenge,code,position:p.position},signal);
   if(!result.present)throw new Error(failure);
  }else{
   const result=await request<{present:boolean}>(`${endpoint}/submit`,'POST',{challenge:p.challenge,code,position:p.position},signal);
   if(!result.present)throw new Error(failure);
  }
  success();
 }
 async function prepare(){
  if(lock.current)return;lock.current=true;setBusy(true);setError('');setDigits('');setPrepared(null);
  const c=new AbortController();controller.current=c;
  try{
   const value=await request<{challenge?:string;network_url?:string|null;present?:boolean}>(`${endpoint}/challenge`,'POST',{},c.signal);
   if(c.signal.aborted||!active.current)return;
   if(value.present){success();return;}
   if(!value.challenge)throw new Error(failure);
   if(activity.network_enabled&&!value.network_url)throw new Error(failure);
   const p=activity.location_enabled?await position():undefined;
   if(c.signal.aborted||!active.current)return;
   if(document.visibilityState!=='visible')throw new Error(failure);
   const next={challenge:value.challenge,position:p,networkUrl:value.network_url??undefined};
   if(activity.code_enabled){setPrepared(next);requestAnimationFrame(()=>{input.current?.focus({preventScroll:true});input.current?.closest('.attendance-student-entry')?.scrollIntoView({block:'center'});});}
   else await send(next,undefined,c.signal);
  }catch(e){if(active.current&&!c.signal.aborted)setError(e instanceof CampusUnavailable?networkFailure:failure);}
  finally{lock.current=false;if(active.current)setBusy(false);}
 }
 async function enter(value:string){
  if(lock.current||!prepared)return;
  const next=value.replace(/[^0-9]/g,'').slice(0,4);setDigits(next);
  if(next.length!==4)return;
  lock.current=true;setBusy(true);setError('');
  const c=new AbortController();controller.current=c;
  try{await send(prepared,next,c.signal);}
  catch(e){if(active.current&&!c.signal.aborted){setError(e instanceof CampusUnavailable?networkFailure:failure);setPrepared(null);setDigits('');}}
  finally{lock.current=false;if(active.current)setBusy(false);}
 }
 if(done||activity.present)return <Panel title={activity.title}><div className="attendance-success" role="status"><CheckCircle2 size={48} aria-hidden="true"/><h3>考勤成功，已记录出勤。</h3><p>考勤结果已保存。</p></div></Panel>;
 return <Panel title={activity.title}><div className={"attendance-checkin"+(prepared?" attendance-checkin-prepared":"")}>
  <div className="attendance-checkin-meta"><Status tone="active">自主考勤</Status><span className="muted">{methodLabel(activity)}</span></div>
  <p className="attendance-deadline"><span>考勤截止</span><strong>{formatDate(activity.ends_at)}</strong></p>
  {!prepared&&activity.location_enabled&&<p className="attendance-requirement"><MapPin size={18} aria-hidden="true"/>请在教室内开启定位。</p>}
  {!prepared&&activity.network_enabled&&<p className="attendance-requirement"><Wifi size={18} aria-hidden="true"/>请连接教师指定的校内网络。</p>}
  <ErrorMessage message={error}/>
  {prepared?<div className="attendance-student-entry"><label htmlFor="attendance-pin">输入教师显示的四位动态码</label>
   <div className="attendance-pin-wrap"><input id="attendance-pin" ref={input} className="attendance-pin" aria-label="四位动态码" type="text" inputMode="numeric" autoComplete="off" maxLength={4} pattern="[0-9]{4}" value={digits} disabled={busy} onChange={e=>void enter(e.target.value)}/><div className="attendance-pin-boxes" aria-hidden="true">{Array.from({length:4},(_,i)=><span key={i} className={digits.length===i?'attendance-pin-next':undefined}>{digits[i]??''}</span>)}</div></div>
   <p className="muted" role="status">{busy?'正在提交考勤…':'点击输入框，输入四位数字后自动提交。'}</p>
   <button type="button" className="secondary" disabled={busy} onClick={()=>void prepare()}>重新准备考勤</button>
  </div>:<button type="button" className="attendance-primary" disabled={busy||!activity.can_submit} onClick={()=>void prepare()}>{busy?'正在准备考勤…':activity.location_enabled&&!activity.network_enabled?(activity.code_enabled?'获取位置并准备考勤':'定位并提交考勤'):'开始考勤'}</button>}
 </div></Panel>;
}

export default function Attendance({classId,manage}:{classId:string;manage:boolean}){
 const [items,setItems]=useState<Activity[]>([]),[offset,setOffset]=useState(0),[now,setNow]=useState(Date.now()),[selected,setSelected]=useState(''),[detail,setDetail]=useState<Detail|null>(null),[draft,setDraft]=useState<Draft|null>(null),[editing,setEditing]=useState(false),[changes,setChanges]=useState<Record<string,boolean>>({}),[error,setError]=useState(''),[listError,setListError]=useState(''),[detailError,setDetailError]=useState(''),[notice,setNotice]=useState(''),[loading,setLoading]=useState(true),[refreshingAfterSave,setRefreshingAfterSave]=useState(false),[listPage,setListPage]=useState(1),[busy,setBusy]=useState(false),[studentBusy,setStudentBusy]=useState(false),[networkCheck,setNetworkCheck]=useState<{state:'checking'|'ready'|'unavailable';ip?:string;cidr?:string;reason?:string}>({state:'checking'}),[listSort,setListSort]=useState<Sort>({key:'starts_at',desc:true}),[rosterSort,setRosterSort]=useState<Sort>({key:'student_no',desc:false}),[search,setSearch]=useState('');
 const [historyFrom,setHistoryFrom]=useState(''),[historyTo,setHistoryTo]=useState(''),[historyPhase,setHistoryPhase]=useState(''),[historySearch,setHistorySearch]=useState('');
 const [streamError,setStreamError]=useState(''),[streamRevision,setStreamRevision]=useState(0),[teacherCode,setTeacherCode]=useState<CodeSnapshot|null>(null);
 const lock=useRef(false),alive=useRef(true),listRequest=useRef<AbortController|null>(null),actionRequest=useRef<AbortController|null>(null),screen=useRef<HTMLDivElement>(null),networkRequest=useRef<AbortController|null>(null);
 const pendingDetail=useRef<Detail|null>(null),detailTime=useRef(0),listTime=useRef(0);
 const base=`/classes/${classId}/attendance` as const;
 const dirty=!!draft||Object.keys(changes).length>0;
 const dirtyRef=useRef(dirty);dirtyRef.current=dirty;
 useNavigationProtection(dirty,'考勤页面有未保存的修改，是否放弃？',busy||studentBusy);
 const load=useCallback(async(initial=false)=>{
  listRequest.current?.abort();const c=new AbortController();listRequest.current=c;
  if(initial)setLoading(true);
  try{
   const result=await withAttendanceReadTimeout(c.signal,signal=>request<List>(base,'GET',undefined,signal));
   if(!c.signal.aborted&&alive.current&&listRequest.current===c){
    const time=Date.parse(result.server_time);
    if(Number.isFinite(time)&&time>=listTime.current){listTime.current=time;setItems(result.items);setOffset(time-Date.now());setListError('');}
   }
  }catch(e){
   if(alive.current&&listRequest.current===c&&!c.signal.aborted)setListError(e instanceof AttendanceReadTimeout||manage?(e as Error).message:'暂时无法读取考勤，请重试。');
  }finally{
   if(listRequest.current===c){listRequest.current=null;if(alive.current)setLoading(false);}
  }
 },[base,manage]);
 useEffect(()=>{
  listTime.current=detailTime.current=0;pendingDetail.current=null;
  alive.current=true;void load(true);
  const ticker=window.setInterval(()=>setNow(Date.now()),1000);
  return()=>{alive.current=false;listRequest.current?.abort();listRequest.current=null;actionRequest.current?.abort();window.clearInterval(ticker);};
 },[load]);
 const hasDraft=!!draft,detailId=manage?selected:'';
 const applyPushedDetail=useCallback((value:Detail)=>{
  const time=Date.parse(value.server_time);
  if(time<detailTime.current)return;
  if(lock.current||dirtyRef.current){
   if(!pendingDetail.current||time>=Date.parse(pendingDetail.current.server_time))pendingDetail.current=value;
   return;
  }
  detailTime.current=time;
  setDetail(previous=>previous?.attendance.id===value.attendance.id?value:previous);
  setOffset(time-Date.now());setDetailError('');
 },[]);
 useEffect(()=>{
  const pending=pendingDetail.current;
  if(!pending||dirty||busy)return;
  pendingDetail.current=null;
  if(pending.attendance.id===detailId)applyPushedDetail(pending);
 },[dirty,busy,detailId,applyPushedDetail]);
 useEffect(()=>{
  setStreamError('');setTeacherCode(null);pendingDetail.current=null;
  if(hasDraft)return;
  let unsubscribe:(()=>void)|undefined;
  function visibility(){
   unsubscribe?.();unsubscribe=undefined;
   if(document.visibilityState!=='visible'){setTeacherCode(null);return;}
   unsubscribe=watchAttendance(base,detailId,(kind,value)=>{
    const time=typeof value?.server_time==='string'?Date.parse(value.server_time):NaN;
    if(!Number.isFinite(time))return false;
    if(!detailId&&kind==='attendance-list'&&Array.isArray(value.items)){
     if(time>=listTime.current){listTime.current=time;setItems(value.items);setOffset(time-Date.now());setListError('');}
     setLoading(false);setStreamError('');return true;
    }
    if(detailId&&kind==='attendance-detail'&&value.attendance?.id===detailId&&Array.isArray(value.items)){
     applyPushedDetail(value);setStreamError('');return true;
    }
    if(detailId&&kind==='attendance-code'&&value.attendance_id===detailId&&Number.isInteger(value.version)&&
      (value.code===null||typeof value.code==='string'&&/^[0-9]{4}$/.test(value.code)&&Number.isFinite(Date.parse(value.valid_until)))){
     setTeacherCode(value.code===null?null:value);setOffset(time-Date.now());return true;
    }
    return false;
   },(message,revoked)=>{
    setStreamError(message);
    if(revoked){listRequest.current?.abort();actionRequest.current?.abort();pendingDetail.current=null;if(detailId)setDetail(null);else setItems([]);}
    setLoading(false);
   },()=>setTeacherCode(null));
  }
  visibility();document.addEventListener('visibilitychange',visibility);
  return()=>{unsubscribe?.();document.removeEventListener('visibilitychange',visibility);};
 },[base,detailId,hasDraft,applyPushedDetail,streamRevision]);
 const page=draft?(editing?'edit':'create'):selected?'detail':'list';
 const previousPage=useRef(page);
 useEffect(()=>{if(previousPage.current!==page){screen.current?.scrollIntoView({block:'start'});previousPage.current=page;}},[page]);
 async function run(operation:(signal:AbortSignal)=>Promise<void>){
  if(lock.current)return;lock.current=true;setBusy(true);setError('');setNotice('');
  const c=new AbortController();actionRequest.current=c;
  try{await operation(c.signal);}
  catch(e){if(alive.current&&!c.signal.aborted)setError((e as Error).message);}
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 async function fetchDetail(id:string,signal:AbortSignal,resetSearch=false){
  const value=await withAttendanceReadTimeout(signal,readSignal=>request<Detail>(`${base}/${id}`,'GET',undefined,readSignal));
  if(signal.aborted||!alive.current)return;
  detailTime.current=Date.parse(value.server_time);
  setDetail(value);setSelected(id);setChanges({});setDraft(null);setEditing(false);setDetailError('');setOffset(Date.parse(value.server_time)-Date.now());if(resetSearch)setSearch('');
 }
 function discard(){return !dirty||window.confirm('是否放弃当前未保存的考勤修改？');}
 function back(){if(busy||studentBusy||!discard())return;setSelected('');setDetail(null);setChanges({});setDraft(null);setEditing(false);setSearch('');setError('');setDetailError('');setNotice('');setNetworkCheck({state:'checking'});void load();}
 function select(a:Activity){
  if(busy||!discard())return;
  setError('');setNotice('');
  if(manage)void run(signal=>fetchDetail(a.id,signal,true));else setSelected(a.id);
 }
 function create(){if(busy||!discard())return;setSelected('');setDetail(null);setChanges({});setEditing(false);setDraft(newDraft());setError('');setDetailError('');setNotice('');setNetworkCheck({state:'checking'});}
 const setPresent=useCallback((s:Student,present:boolean)=>{
  dirtyRef.current=true;
  setChanges(old=>{const next={...old};if(present===s.present)delete next[s.id];else next[s.id]=present;return next;});
 },[]);
 const setAbsent=useCallback((s:Student)=>{
  dirtyRef.current=true;
  setChanges(old=>({...old,[s.id]:false}));
 },[]);
 function setAll(present:boolean){
  dirtyRef.current=true;
  setChanges(Object.fromEntries((detail?.items??[]).filter(s=>s.present!==present||!present&&s.source!=='manual').map(s=>[s.id,present])));
 }
 const detectNetwork=useCallback(async(overwrite=false)=>{
  networkRequest.current?.abort();const c=new AbortController();networkRequest.current=c;
  setNetworkCheck({state:'checking'});
  try{
   const probe=await request<{url:string;ticket:string}>(`${base}/network-probe`,'POST',{},c.signal);
   const result=await campusRequest<{ip:string;cidr:string}>(probe.url,{ticket:probe.ticket},c.signal);
   if(c.signal.aborted||!alive.current)return;
   if(!result.ip||!result.cidr)throw new CampusRejected('校内考勤接口响应无效，请联系管理员。');
   setNetworkCheck({state:'ready',ip:result.ip,cidr:result.cidr});
   setDraft(old=>old?.network_enabled?{...old,network_cidr:overwrite||!old.network_cidr.trim()?result.cidr:old.network_cidr}:old);
  }catch(e){
   if(c.signal.aborted||!alive.current)return;
   const reason=e instanceof CampusUnavailable?'无法连接校内考勤接口，请确认已连接校内网络，并联系管理员检查配置。':e instanceof SyntaxError?'校内考勤接口响应无效，请联系管理员。':(e as Error).message;
   setNetworkCheck({state:'unavailable',reason:reason||'校内考勤接口不可用，请联系管理员。'});
  }
 },[base]);
 useEffect(()=>{
  if(!manage||!hasDraft)return;
  void detectNetwork();
  return()=>networkRequest.current?.abort();
 },[manage,hasDraft,detectNetwork]);
 async function refreshAfterMutation(id:string,signal:AbortSignal,message:string,resetSearch=false){
  setNotice(message);setRefreshingAfterSave(true);
  try{await fetchDetail(id,signal,resetSearch);}
  catch(e){
   if(signal.aborted||!alive.current)return;
   setSelected('');setDetail(null);setSearch('');setDetailError('');
   setError('修改已保存，但未能刷新考勤名单：'+(e as Error).message+'。请重新打开考勤。');
  }finally{if(!signal.aborted&&alive.current)setRefreshingAfterSave(false);}
  if(!signal.aborted&&alive.current)void load();
 }
 async function save(event:FormEvent){
  event.preventDefault();if(!draft)return;
  const value=draft;
  await run(async signal=>{
   const starts=new Date(value.starts_at),ends=new Date(value.ends_at);
   if(!Number.isFinite(starts.getTime())||!Number.isFinite(ends.getTime())||ends<=starts)throw new Error('请选择有效的考勤时间。');
   const latitude=value.location_enabled?Number(value.latitude):null,longitude=value.location_enabled?Number(value.longitude):null;
   if(value.location_enabled&&(!value.latitude.trim()||!value.longitude.trim()||!Number.isFinite(latitude)||!Number.isFinite(longitude)))throw new Error('请设置考勤地点。');
   if(value.network_enabled&&networkCheck.state!=='ready')throw new Error('校内考勤接口不可用，请重新检测或关闭该考勤方式。');
   if(value.network_enabled&&!value.network_cidr.trim())throw new Error('请填写考勤网段。');
   const body={title:value.title.trim(),starts_at:starts.toISOString(),ends_at:ends.toISOString(),code_enabled:value.code_enabled,location_enabled:value.location_enabled,network_enabled:value.network_enabled,network_cidr:value.network_enabled?value.network_cidr.trim():null,latitude,longitude,version:editing?detail?.attendance.version:undefined};
   const result=editing?await request<{id:string}>(`${base}/${selected}`,'PATCH',body,signal):await request<{id:string}>(base,'POST',body,signal);
   if(signal.aborted||!alive.current)return;
   setDraft(null);setEditing(false);await refreshAfterMutation(result.id,signal,'考勤已保存。',true);
  });
 }
 async function saveRecords(){
  const rows=detail?.items.filter(s=>hasOwn(changes,s.id)).map(s=>({user_id:s.id,present:changes[s.id],version:s.version}))??[];
  if(!rows.length)return;
  await run(async signal=>{
   await request(`${base}/${selected}/records`,'POST',{rows},signal);
   if(signal.aborted||!alive.current)return;
   setChanges({});await refreshAfterMutation(selected,signal,'出勤状态已保存。');
  });
 }
 function refreshRoster(){if(discard())void run(signal=>fetchDetail(selected,signal));}
 async function remove(){
  if(!detail||!window.confirm('确定删除该项考勤及全部出勤记录？此操作不可撤销。'))return;
  await run(async signal=>{await request(`${base}/${selected}`,'DELETE',undefined,signal);if(signal.aborted||!alive.current)return;setDetail(null);setSelected('');setChanges({});setDraft(null);setDetailError('');setItems(old=>old.filter(item=>item.id!==selected));setNotice('考勤已删除。');void load();});
 }
 const studentActivity=items.find(a=>a.id===selected),current=detail?.attendance,serverNow=now+offset;
 const invalidHistoryRange=invalidDateRange(historyFrom,historyTo);
 const hasHistoryFilter=!!(historyFrom||historyTo||historyPhase||historySearch.trim());
 const visibleActivities=useMemo(()=>{
  if(invalidHistoryRange)return [];
  if(!hasHistoryFilter)return items;
  const keyword=historySearch.trim().toLocaleLowerCase();
  return items.filter(a=>{
   if(keyword&&!a.title.toLocaleLowerCase().includes(keyword))return false;
   if(historyPhase&&phase(a,serverNow)!==historyPhase)return false;
   if(!historyFrom&&!historyTo)return true;
   const starts=Date.parse(a.starts_at);
   if(!Number.isFinite(starts))return false;
   const utcDay=new Date(starts).toISOString().slice(0,10);
   return (!historyFrom||utcDay>=historyFrom)&&(!historyTo||utcDay<=historyTo);
  });
 },[items,invalidHistoryRange,hasHistoryFilter,historyFrom,historyTo,historyPhase,historySearch,serverNow]);
 const resetHistory=()=>{setHistoryFrom('');setHistoryTo('');setHistoryPhase('');setHistorySearch('');setListPage(1);};
 const roster=useMemo(()=>{const keyword=search.trim().toLocaleLowerCase();return (detail?.items??[]).filter(s=>[s.display_name,s.student_no,s.username].join(' ').toLocaleLowerCase().includes(keyword));},[detail?.items,search]);
 const closed=!!current&&phase(current,serverNow)==='已结束';
 const recordStatus=useCallback((s:Student)=>(changes[s.id]??s.present)?'出勤':hasOwn(changes,s.id)||s.source==='manual'||closed?'缺勤':'待考勤',[changes,closed]);
 const {presentCount,absentCount,unrecordedCount}=useMemo(()=>{
  let presentCount=0,absentCount=0,unrecordedCount=0;
  for(const student of detail?.items??[]){const status=recordStatus(student);if(status==='出勤')presentCount++;else if(status==='缺勤')absentCount++;else unrecordedCount++;}
  return {presentCount,absentCount,unrecordedCount};
 },[detail?.items,recordStatus]);
 const pendingCount=Object.keys(changes).length;
 const studentResult=(a:Activity)=>a.present?'出勤':phase(a,serverNow)==='已结束'||a.source==='manual'?'缺勤':'待考勤';
 const listColumns:Column<Activity>[]=[
  {key:'title',label:'考勤名称',value:a=>a.title,wide:true,render:a=><strong>{a.title}</strong>},
  {key:'starts_at',label:'开始时间',value:a=>Date.parse(a.starts_at),render:a=>formatDate(a.starts_at)},
  {key:'ends_at',label:'结束时间',value:a=>Date.parse(a.ends_at),render:a=>formatDate(a.ends_at)},
  {key:'method',label:'方式',value:methodLabel,render:methodLabel},
  {key:'status',label:'状态',value:a=>phaseOrder(a,serverNow),render:a=><Status tone={phase(a,serverNow)==='进行中'?'active':'neutral'}>{phase(a,serverNow)}</Status>},
  {key:'result',label:manage?'出勤人数':'我的结果',value:a=>manage?(a.present_count??0):a.present?2:studentResult(a)==='缺勤'?0:1,render:a=>manage?<strong>{a.present_count??0} / {a.expected??0}</strong>:<Status tone={a.present?'present':studentResult(a)==='缺勤'?'absent':'neutral'}>{studentResult(a)}</Status>},
  {key:'action',label:'操作',wide:true,render:a=><button type="button" className={manage||!a.can_submit?'secondary':'attendance-primary'} disabled={busy} onClick={()=>select(a)}>{manage?'管理':a.can_submit?'自主考勤':'查看'}</button>}
 ];
 const rosterColumns=useMemo<Column<Student>[]>(()=>[
  {key:'display_name',label:'姓名',value:s=>s.display_name,wide:true,render:s=><strong>{s.display_name}</strong>},
  {key:'student_no',label:'学号',value:s=>s.student_no,render:s=>s.student_no||'—'},
  {key:'username',label:'账号',value:s=>s.username,render:s=>s.username},
  {key:'present',label:'出勤状态',value:s=>recordStatus(s)==='出勤'?2:recordStatus(s)==='待考勤'?1:0,render:s=><div className="attendance-record-state"><label className="attendance-switch"><input type="checkbox" role="switch" aria-label={s.display_name+'出勤'} disabled={busy} checked={changes[s.id]??s.present} onChange={e=>setPresent(s,e.target.checked)}/><span>{recordStatus(s)}</span></label>{recordStatus(s)==='待考勤'&&<button type="button" className="text-button attendance-state-action" aria-label={'将 '+s.display_name+' 设置为缺勤'} disabled={busy} onClick={()=>setAbsent(s)}>设为缺勤</button>}</div>},
  {key:'source',label:'来源',value:s=>hasOwn(changes,s.id)?'manual':s.source,render:s=>hasOwn(changes,s.id)?'教师设置（待保存）':sourceLabel(s.source)},
  {key:'updated_at',label:'更新时间',value:s=>s.updated_at?Date.parse(s.updated_at):null,wide:true,render:s=>formatDate(s.updated_at)}
 ],[busy,changes,recordStatus,setPresent,setAbsent]);
 return <div className="attendance-screen" ref={screen}>
  {page!=='list'&&<div className="attendance-back"><button type="button" className="secondary" disabled={busy||studentBusy} onClick={back}><ArrowLeft size={16}/>返回考勤列表</button></div>}
  <ErrorMessage message={error}/><ErrorMessage message={listError}/><ErrorMessage message={streamError}/>{streamError&&<button type="button" className="secondary" disabled={busy} onClick={()=>setStreamRevision(n=>n+1)}>重新连接实时考勤</button>}{page==='detail'&&<ErrorMessage message={detailError}/>}{notice&&<p className="notice" role="status">{notice}</p>}{refreshingAfterSave&&<p className="muted" role="status">正在刷新考勤名单…</p>}
  {page==='list'&&<Panel title="课程考勤" actions={<div className="actions"><button type="button" className="secondary" disabled={busy||loading} onClick={()=>void load(true)}><RefreshCw size={16}/>刷新</button>{manage&&<button type="button" disabled={busy} onClick={create}>新建考勤</button>}</div>}>
   {!loading&&<div className="attendance-history-tools admin-filter-fields">
    <label>搜索考勤<input value={historySearch} onChange={e=>{setHistorySearch(e.target.value);setListPage(1);}} placeholder="考勤名称"/></label>
    <label>考勤状态<select aria-label="考勤状态" value={historyPhase} onChange={e=>{setHistoryPhase(e.target.value);setListPage(1);}}><option value="">全部状态</option><option>未开始</option><option>进行中</option><option>已结束</option></select></label>
    <AdminDateRange from={historyFrom} to={historyTo} onFrom={v=>{setHistoryFrom(v);setListPage(1);}} onTo={v=>{setHistoryTo(v);setListPage(1);}}/>
    <button type="button" className="secondary" disabled={!hasHistoryFilter} onClick={resetHistory}>重置筛选</button>
    <p className="muted admin-date-note">按考勤开始时间的 UTC 日期筛选，包含结束当天；表格时间按本地时区显示。仅筛选列表，不影响实时考勤。</p>
   </div>}
   {loading?<p role="status">正在读取考勤…</p>:invalidHistoryRange?<p role="alert" className="error">开始日期不能晚于结束日期。</p>:!visibleActivities.length?<Empty>{hasHistoryFilter?'没有符合筛选条件的考勤记录。':listError?'暂时无法读取考勤记录，请刷新重试。':'暂无考勤记录。'}</Empty>:<AttendanceTable rows={visibleActivities} columns={listColumns} sort={listSort} onSort={setListSort} label="考勤列表" preferenceName="attendance-activities" page={listPage} onPageChange={setListPage}/>}
  </Panel>}
  {manage&&draft&&<Panel title={editing?'编辑考勤':'新建考勤'}><form className="attendance-form" onSubmit={e=>void save(e)}>
   <label>考勤名称<input required maxLength={200} disabled={busy} value={draft.title} onChange={e=>setDraft({...draft,title:e.target.value})} placeholder="例如：第 1 次课堂考勤"/></label>
   <div className="form-grid"><label>开始时间<input type="datetime-local" step={1} required disabled={busy} value={draft.starts_at} onChange={e=>setDraft({...draft,starts_at:e.target.value})}/></label><label>结束时间<input type="datetime-local" step={1} required disabled={busy} value={draft.ends_at} onChange={e=>setDraft({...draft,ends_at:e.target.value})}/></label></div>
   <div className="attendance-methods"><h3>自主考勤方式</h3><p className="muted">可独立启用或组合使用。自主考勤仅在指定时段开放，教师可随时手动设置出勤。</p>
    <label className="attendance-method-option"><input type="checkbox" checked={draft.code_enabled} disabled={busy} onChange={e=>setDraft({...draft,code_enabled:e.target.checked})}/><span><strong>启用四位动态码</strong><small>学生输入教师显示的动态码。最长开放 12 小时。</small></span></label>
    <label className="attendance-method-option"><input type="checkbox" checked={draft.location_enabled} disabled={busy} onChange={e=>setDraft({...draft,location_enabled:e.target.checked})}/><span><strong>启用精确位置考勤</strong><small>学生需处于指定的考勤地点。</small></span></label>
    {draft.location_enabled&&<div className="attendance-location-settings"><p className="muted">获取教室位置或输入 WGS84 经纬度。</p><div className="form-grid"><label>纬度<input type="number" step="any" min={-90} max={90} required disabled={busy} value={draft.latitude} onChange={e=>setDraft({...draft,latitude:e.target.value})}/></label><label>经度<input type="number" step="any" min={-180} max={180} required disabled={busy} value={draft.longitude} onChange={e=>setDraft({...draft,longitude:e.target.value})}/></label></div><button type="button" className="secondary" disabled={busy} onClick={()=>void run(async signal=>{const p=await position();if(!signal.aborted&&alive.current)setDraft(old=>old?{...old,latitude:p.latitude.toFixed(6),longitude:p.longitude.toFixed(6)}:old);})}><MapPin size={16}/>使用当前位置</button></div>}
    <div className={'attendance-network-option'+(networkCheck.state!=='ready'?' attendance-network-unavailable':'')}>
     <label className="attendance-method-option"><input type="checkbox" aria-label="启用校内网络考勤" aria-describedby="attendance-network-status" checked={draft.network_enabled} disabled={busy||(!draft.network_enabled&&networkCheck.state!=='ready')} onChange={e=>{const enabled=e.target.checked;setDraft(old=>old?{...old,network_enabled:enabled,network_cidr:enabled?(old.network_cidr||networkCheck.cidr||''):old.network_cidr}:old);}}/><span><strong>启用校内网络考勤</strong><small>学生必须连接指定网段，同一 IP 在本项考勤中仅可使用一次。</small></span></label>
     <div className="attendance-network-status" id="attendance-network-status" role="status"><span>{networkCheck.state==='checking'?'正在检测校内考勤接口…':networkCheck.state==='ready'?'校内考勤接口可用':networkCheck.reason}</span>{networkCheck.state!=='checking'&&<button type="button" className="text-button" disabled={busy} onClick={()=>void detectNetwork()}>重新检测</button>}</div>
    </div>
    {draft.network_enabled&&<div className="attendance-location-settings"><label>考勤网段（CIDR）<input required disabled={busy||networkCheck.state!=='ready'} value={draft.network_cidr} placeholder="172.20.0.0/16" onChange={e=>setDraft({...draft,network_cidr:e.target.value})}/></label><div className="attendance-network-tools"><button type="button" className="secondary" disabled={busy||networkCheck.state!=='ready'} onClick={()=>{if(networkCheck.cidr)setDraft(old=>old?{...old,network_cidr:networkCheck.cidr!}:old);}}><Wifi size={16}/>使用当前 IP</button>{networkCheck.ip&&<span className="muted">当前 IP：<strong>{networkCheck.ip}</strong></span>}</div></div>}
    {[draft.code_enabled,draft.location_enabled,draft.network_enabled].filter(Boolean).length>1&&<p className="attendance-method-note">学生须完成所有已启用的考勤方式。</p>}
   </div>
   <div className="actions"><button type="button" className="secondary" disabled={busy} onClick={()=>{setDraft(null);setEditing(false);setError('');}}>取消</button><button type="submit" disabled={busy||!draft.title.trim()||draft.network_enabled&&networkCheck.state!=='ready'}>保存考勤</button></div>
  </form></Panel>}
  {manage&&detail&&current&&!draft&&<>
   <Panel title={current.title} actions={<div className="actions"><button type="button" className="secondary" disabled={busy} onClick={refreshRoster}><RefreshCw size={15}/>刷新名单</button><button type="button" className="secondary" disabled={busy||dirty} onClick={()=>{dirtyRef.current=true;setDraft(editDraft(current));setEditing(true);setNetworkCheck({state:'checking'});}}>编辑</button><button type="button" className="secondary attendance-delete" disabled={busy||dirty} onClick={()=>void remove()}>删除</button></div>}>
    <div className="attendance-detail-meta"><Status tone={phase(current,serverNow)==='进行中'?'active':'neutral'}>{phase(current,serverNow)}</Status><span>{methodLabel(current)}</span><span>{formatDate(current.starts_at)} 至 {formatDate(current.ends_at)}</span>{current.location_enabled&&<span>范围 {current.radius_m} 米 · 最大定位误差 {current.max_accuracy_m} 米</span>}{current.network_enabled&&<span>网段 {current.network_cidr}</span>}</div>
    <div className="attendance-summary"><div><span>应到</span><strong>{detail.items.length}</strong></div><div><span>出勤</span><strong className="attendance-green">{presentCount}</strong></div><div><span>缺勤</span><strong className="attendance-red">{absentCount}</strong></div><div><span>待考勤</span><strong>{unrecordedCount}</strong></div></div>
   </Panel>
   {current.code_enabled&&<TeacherCode activity={current} offset={offset} code={teacherCode}/>}
   <Panel title="学生考勤名单">
    <p className="muted attendance-roster-hint">名单最后更新：{new Date(detail.server_time).toLocaleString('zh-CN',{hour12:false})}{refreshingAfterSave?' · 正在读取最新记录':''}</p>
    <div className="attendance-roster-tools"><label>搜索学生<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="姓名、学号或账号"/></label><div className="actions"><button type="button" className="secondary" disabled={busy||!detail.items.length} onClick={()=>setAll(true)}>全部出勤</button><button type="button" className="secondary" disabled={busy||!detail.items.length} onClick={()=>setAll(false)}>全部缺勤</button><button type="button" className="secondary" disabled={busy||dirty||!detail.items.length} onClick={()=>csv('考勤明细-'+current.title,['姓名','学号','账号','状态','来源','更新时间'],detail.items.map(s=>[s.display_name,s.student_no,s.username,recordStatus(s),sourceLabel(s.source),s.updated_at]))}>导出 CSV</button></div></div>
    <p className="attendance-roster-hint muted">共 {detail.items.length} 名学生，符合搜索条件 {roster.length} 名。批量设置适用于全部学生。</p>
    {roster.length?<AttendanceTable key={search.trim().toLocaleLowerCase()} rows={roster} columns={rosterColumns} sort={rosterSort} onSort={setRosterSort} label="学生考勤名单" preferenceName="attendance-roster"/>:<Empty>没有符合条件的学生。</Empty>}
    <div className={'attendance-save-bar'+(pendingCount?' attendance-save-pending':'')}><span className="muted" role="status">{refreshingAfterSave?'出勤状态已保存，正在刷新名单…':pendingCount?`待保存 ${pendingCount} 项修改`:'所有出勤状态已保存'}</span><div className="actions"><button type="button" className="secondary" disabled={busy||!pendingCount} onClick={()=>setChanges({})}>取消修改</button><button type="button" disabled={busy||!pendingCount} onClick={()=>void saveRecords()}>批量保存出勤状态</button></div></div>
   </Panel>
  </>}
  {!manage&&selected&&(studentActivity?(studentActivity.can_submit||studentActivity.present?<StudentCheckin key={studentActivity.id} classId={classId} activity={studentActivity} onSuccess={()=>void load()} onBusyChange={setStudentBusy}/>:<Panel title={studentActivity.title}><p>{studentActivity.source==='manual'||phase(studentActivity,serverNow)==='已结束'?'缺勤':'当前不可自主考勤。'}</p><p className="muted">如需更正，请联系教师。</p></Panel>):<Panel><Empty>该项考勤已删除或不可用。</Empty></Panel>)}
 </div>;
}

type SummaryRow={id:string;title?:string;display_name?:string;student_no?:string;username?:string;starts_at?:string;ends_at?:string;expected:number;present:number;absent:number;pending?:number;closed?:boolean;attendance_pct:number|null};
type Summary={expected:number;present:number;absent:number;attendance_pct:number|null;events:SummaryRow[];students:SummaryRow[]};
export function AttendanceStatistics({classId,manage}:{classId:string;manage:boolean}){
 const [data,setData]=useState<Summary|null>(null),[error,setError]=useState(''),[revision,setRevision]=useState(0),[loading,setLoading]=useState(true),[eventSort,setEventSort]=useState<Sort>({key:'starts_at',desc:true}),[studentSort,setStudentSort]=useState<Sort>({key:'student_no',desc:false});
 useEffect(()=>{
  const c=new AbortController();setLoading(true);setError('');
  void withAttendanceReadTimeout(c.signal,signal=>request<Summary>(`/classes/${classId}/attendance/summary`,'GET',undefined,signal)).then(v=>{if(!c.signal.aborted)setData(v);}).catch(e=>{if(!c.signal.aborted)setError(manage?e.message:'暂时无法读取考勤统计，请重试。');}).finally(()=>{if(!c.signal.aborted)setLoading(false);});
  return()=>c.abort();
 },[classId,revision,manage]);
 const metrics:Column<SummaryRow>[]=[
  {key:'expected',label:'应到',value:r=>r.expected,render:r=>r.expected},
  {key:'present',label:'出勤',value:r=>r.present,render:r=><span className="attendance-green">{r.present}</span>},
  {key:'absent',label:'缺勤',value:r=>r.absent,render:r=><span className="attendance-red">{r.absent}</span>},
  {key:'attendance_pct',label:'出勤率',value:r=>r.attendance_pct,render:r=>percent(r.attendance_pct)}
 ];
 const eventColumns:Column<SummaryRow>[]=[
  {key:'title',label:'考勤',value:r=>r.title,wide:true,render:r=><strong>{r.title}</strong>},
  {key:'starts_at',label:'开始时间',value:r=>r.starts_at?Date.parse(r.starts_at):null,render:r=>formatDate(r.starts_at)},
  {key:'ends_at',label:'结束时间',value:r=>r.ends_at?Date.parse(r.ends_at):null,render:r=>formatDate(r.ends_at)},
  {key:'closed',label:'状态',value:r=>r.closed,render:r=><Status tone={r.closed?'neutral':'active'}>{r.closed?'已结束':'进行中'}</Status>},
  ...metrics.slice(0,3),{key:'pending',label:'待考勤',value:r=>r.pending??0,render:r=>r.pending??0},metrics[3]
 ];
 const studentColumns:Column<SummaryRow>[]=[{key:'display_name',label:'姓名',value:r=>r.display_name,wide:true,render:r=><strong>{r.display_name}</strong>},{key:'student_no',label:'学号',value:r=>r.student_no,render:r=>r.student_no||'—'},...metrics];
 return <div className="attendance-screen attendance-statistics"><ErrorMessage message={error}/><Panel title={manage?'考勤统计':'我的考勤统计'} actions={<button type="button" className="secondary" disabled={loading} onClick={()=>setRevision(n=>n+1)}><RefreshCw size={16}/>刷新数据</button>}>
  <p className="muted">累计指标仅统计已结束的考勤；进行中的考勤单独显示待考勤人数。</p>
  {data?<><div className="attendance-summary"><div><span>应到人次</span><strong>{data.expected}</strong></div><div><span>出勤人次</span><strong className="attendance-green">{data.present}</strong></div><div><span>缺勤人次</span><strong className="attendance-red">{data.absent}</strong></div><div><span>累计出勤率</span><strong>{percent(data.attendance_pct)}</strong></div></div>
   {data.events.length?<><Chart label="各项考勤出勤与缺勤人数" option={{grid:{left:40,right:12,top:42,bottom:82},legend:{data:['出勤','缺勤','待考勤']},xAxis:{type:'category',data:data.events.map(e=>e.title),axisLabel:{rotate:25,width:86,overflow:'truncate'}},yAxis:{type:'value',minInterval:1},dataZoom:data.events.length>8?[{type:'inside',startValue:Math.max(0,data.events.length-8)}]:[],series:[{name:'出勤',type:'bar',stack:'attendance',barMaxWidth:72,itemStyle:{color:'#16a34a'},data:data.events.map(e=>e.present)},{name:'缺勤',type:'bar',stack:'attendance',barMaxWidth:72,itemStyle:{color:'#dc2626'},data:data.events.map(e=>e.absent)},{name:'待考勤',type:'bar',stack:'attendance',barMaxWidth:72,itemStyle:{color:'#94a3b8'},data:data.events.map(e=>e.pending??0)}]}}/>
    <div className="section-actions"><h3>各项考勤</h3><button type="button" className="secondary" onClick={()=>csv('各项考勤统计',['考勤名称','开始时间','结束时间','状态','应到','出勤','缺勤','待考勤','出勤率%'],data.events.map(e=>[e.title,e.starts_at,e.ends_at,e.closed?'已结束':'进行中',e.expected,e.present,e.absent,e.pending??0,e.attendance_pct]))}>导出 CSV</button></div>
    <AttendanceTable rows={data.events} columns={eventColumns} sort={eventSort} onSort={setEventSort} label="各项考勤汇总" preferenceName="attendance-statistic-activities"/>
   </>:<Empty>暂无已开始的考勤。</Empty>}
  </>:loading?<p role="status">正在读取考勤统计…</p>:<Empty>{error?'暂时无法读取考勤统计，请刷新重试。':'暂无考勤数据。'}</Empty>}
 </Panel>{manage&&data&&<Panel title="学生出勤汇总" actions={<button type="button" className="secondary" disabled={!data.students.length} onClick={()=>csv('学生出勤汇总',['姓名','学号','账号','应到','出勤','缺勤','出勤率%'],data.students.map(s=>[s.display_name,s.student_no,s.username,s.expected,s.present,s.absent,s.attendance_pct]))}>导出 CSV</button>}>{data.students.length?<AttendanceTable rows={data.students} columns={studentColumns} sort={studentSort} onSort={setStudentSort} label="学生考勤汇总" preferenceName="attendance-statistic-students"/>:<Empty>暂无已结束的考勤。</Empty>}</Panel>}</div>;
}
