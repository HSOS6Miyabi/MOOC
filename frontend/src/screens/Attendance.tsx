import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {request} from '../lib/api';
import {useNavigationProtection} from '../lib/navigationGuard';
import {csv} from '../lib/export';
import {Panel,ErrorMessage,Empty} from '../components/ui';
import Chart from '../components/Chart';
import './attendance.css';

type Activity={id:string;title:string;starts_at:string;ends_at:string;code_enabled:boolean;location_enabled:boolean;version:number;latitude?:number|null;longitude?:number|null;rotation_seconds?:number;radius_m?:number;max_accuracy_m?:number;expected?:number;present_count?:number;present?:boolean;source?:'manual'|'self'|null;updated_at?:string|null;can_submit?:boolean};
type Student={id:string;username:string;display_name:string;student_no:string;present:boolean;source:'manual'|'self'|null;updated_at:string|null;version:number};
type Detail={attendance:Activity;items:Student[];server_time:string};
type List={items:Activity[];server_time:string};
type Position={latitude:number;longitude:number;accuracy:number;observed_at:string};
type Draft={title:string;starts_at:string;ends_at:string;code_enabled:boolean;location_enabled:boolean;latitude:string;longitude:string};
type Sort={key:string;desc:boolean};
const formatDate=(s?:string|null)=>s?new Date(s).toLocaleString('zh-CN'):'—';
const sourceLabel=(s?:Activity['source'])=>s==='manual'?'教师设置':s==='self'?'自主考勤':'—';
const localDate=(date:Date)=>new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,19);
const newDraft=():Draft=>{const now=new Date();return {title:'',starts_at:localDate(now),ends_at:localDate(new Date(now.getTime()+3600000)),code_enabled:false,location_enabled:false,latitude:'',longitude:''};};
const editDraft=(a:Activity):Draft=>({title:a.title,starts_at:localDate(new Date(a.starts_at)),ends_at:localDate(new Date(a.ends_at)),code_enabled:a.code_enabled,location_enabled:a.location_enabled,latitude:String(a.latitude??''),longitude:String(a.longitude??'')});
const methodLabel=(a:Activity)=>a.code_enabled&&a.location_enabled?'动态码与定位':a.code_enabled?'动态码':a.location_enabled?'定位':'教师设置';
const phase=(a:Activity,now:number)=>now<Date.parse(a.starts_at)?'未开始':now>=Date.parse(a.ends_at)?'已结束':'进行中';
const sortRows=<T,>(rows:T[],sort:Sort,get:(row:T,key:string)=>string|number|boolean|null|undefined)=>[...rows].sort((a,b)=>{
 const x=get(a,sort.key),y=get(b,sort.key);
 const c=typeof x==='number'&&typeof y==='number'?x-y:String(x??'').localeCompare(String(y??''),'zh-CN',{numeric:true});
 return sort.desc?-c:c;
});
function SortHeader({name,label,sort,onChange}:{name:string;label:string;sort:Sort;onChange:(s:Sort)=>void}){
 return <th scope="col" aria-sort={sort.key===name?(sort.desc?'descending':'ascending'):'none'}><button type="button" className="text-button attendance-sort" onClick={()=>onChange({key:name,desc:sort.key===name?!sort.desc:false})}>{label}{sort.key===name?(sort.desc?' ↓':' ↑'):''}</button></th>;
}
function position():Promise<Position>{
 return new Promise((resolve,reject)=>{
  if(!window.isSecureContext||!navigator.geolocation){reject(new Error('请使用支持精确定位的 HTTPS 浏览器。'));return;}
  navigator.geolocation.getCurrentPosition(p=>resolve({latitude:p.coords.latitude,longitude:p.coords.longitude,accuracy:p.coords.accuracy,observed_at:new Date(p.timestamp).toISOString()}),e=>reject(new Error(e.code===1?'请授予浏览器精确位置权限后重试。':'无法获取当前位置，请检查定位服务并重试。')),{enableHighAccuracy:true,maximumAge:0,timeout:20000});
 });
}
function TeacherCode({classId,activity,serverTime}:{classId:string;activity:Activity;serverTime:string}){
 const [code,setCode]=useState(''),[error,setError]=useState(''),[expires,setExpires]=useState(0),[clock,setClock]=useState(Date.now());
 useEffect(()=>{
  let timer:number|undefined,controller:AbortController|undefined,stopped=false;
  const offset=Date.parse(serverTime)-Date.now();
  function cancel(){window.clearTimeout(timer);controller?.abort();}
  function schedule(delay:number){if(!stopped)timer=window.setTimeout(()=>void refresh(),Math.max(100,delay));}
  async function refresh(){
   cancel();setCode('');setError('');
   if(stopped||document.visibilityState!=='visible')return;
   const now=Date.now()+offset;
   if(now<Date.parse(activity.starts_at)){schedule(Math.min(1000,Date.parse(activity.starts_at)-now));return;}
   if(now>=Date.parse(activity.ends_at))return;
   const c=new AbortController();controller=c;
   const started=performance.now();
   try{
    const value=await request<{code:string;refresh_after_ms:number}>(`/classes/${classId}/attendance/${activity.id}/code`,'GET',undefined,c.signal);
    if(c.signal.aborted||stopped)return;
    const delay=Math.max(100,value.refresh_after_ms-(performance.now()-started)/2);
    setCode(value.code);setExpires(Date.now()+delay);schedule(delay);
   }catch(e){if(!c.signal.aborted&&!stopped){setError((e as Error).message);schedule(1500);}}
  }
  const visibility=()=>{cancel();setCode('');if(document.visibilityState==='visible')void refresh();};
  document.addEventListener('visibilitychange',visibility);
  const ticker=window.setInterval(()=>setClock(Date.now()),200);
  void refresh();
  return()=>{stopped=true;cancel();window.clearInterval(ticker);document.removeEventListener('visibilitychange',visibility);};
 },[classId,activity.id,activity.version,activity.starts_at,activity.ends_at,serverTime]);
 return <Panel title="教师动态码"><div className="attendance-code-display" aria-label="当前考勤动态码" aria-live="off">{code||'····'}</div>{code?<p className="muted">约 {Math.max(0,Math.ceil((expires-clock)/1000))} 秒后轮换 · 周期 {activity.rotation_seconds} 秒</p>:<p className="muted">考勤开放期间显示动态码，请在教室内展示。</p>}<ErrorMessage message={error}/></Panel>;
}

function StudentCheckin({classId,activity,onSuccess}:{classId:string;activity:Activity;onSuccess:()=>void}){
 const [prepared,setPrepared]=useState<{challenge:string;position?:Position;expires:number}|null>(null),[digits,setDigits]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[done,setDone]=useState(false);
 const lock=useRef(false),active=useRef(true),input=useRef<HTMLInputElement>(null),controller=useRef<AbortController|null>(null);
 useEffect(()=>{
  active.current=true;
  function visibility(){if(document.visibilityState!=='visible'){controller.current?.abort();setPrepared(null);setDigits('');}}
  document.addEventListener('visibilitychange',visibility);
  return()=>{active.current=false;controller.current?.abort();document.removeEventListener('visibilitychange',visibility);};
 },[]);
 const endpoint=`/classes/${classId}/attendance/${activity.id}` as const;
 function success(){if(active.current){setDone(true);setPrepared(null);setDigits('');onSuccess();}}
 async function send(p:{challenge:string;position?:Position;expires:number},code?:string,signal?:AbortSignal){
  if(document.visibilityState!=='visible')throw new Error('请在考勤页面保持前台显示并重新准备。');
  if(Date.now()>=p.expires||p.position&&Date.now()-Date.parse(p.position.observed_at)>29000)throw new Error('考勤请求或定位已过期，请重新准备。');
  await request(`${endpoint}/submit`,'POST',{challenge:p.challenge,code,position:p.position},signal);
  success();
 }
 async function prepare(){
  if(lock.current)return;lock.current=true;setBusy(true);setError('');setDigits('');setPrepared(null);
  const c=new AbortController();controller.current=c;
  try{
   const started=Date.now();
   const value=await request<{challenge?:string;expires_in_seconds?:number;present?:boolean}>(`${endpoint}/challenge`,'POST',{},c.signal);
   if(c.signal.aborted||!active.current)return;
   if(value.present){success();return;}
   if(!value.challenge)throw new Error('无法准备考勤，请重试。');
   const p=activity.location_enabled?await position():undefined;
   if(c.signal.aborted||!active.current)return;
   if(document.visibilityState!=='visible')throw new Error('请在考勤页面保持前台显示并重新准备。');
   const next={challenge:value.challenge,position:p,expires:started+(value.expires_in_seconds??90)*1000};
   if(activity.code_enabled){setPrepared(next);requestAnimationFrame(()=>input.current?.focus());}
   else await send(next,undefined,c.signal);
  }catch(e){if(active.current&&!c.signal.aborted)setError((e as Error).message);}
  finally{lock.current=false;if(active.current)setBusy(false);}
 }
 async function enter(value:string){
  if(lock.current||!prepared)return;
  const next=value.replace(/[^0-9]/g,'').slice(0,4);setDigits(next);
  if(next.length!==4)return;
  lock.current=true;setBusy(true);setError('');
  const c=new AbortController();controller.current=c;
  try{await send(prepared,next,c.signal);}
  catch(e){if(active.current&&!c.signal.aborted){setError((e as Error).message);setPrepared(null);setDigits('');}}
  finally{lock.current=false;if(active.current)setBusy(false);}
 }
 if(done||activity.present)return <Panel title={activity.title}><p className="notice" role="status">考勤成功，已记录出勤。</p></Panel>;
 return <Panel title={activity.title}><p className="muted">考勤方式：{methodLabel(activity)}。{activity.location_enabled?'需使用设备的精确位置。':''}</p>
  <ErrorMessage message={error}/>
  {prepared?<div className="attendance-student-entry"><label>输入教师显示的四位动态码<input ref={input} className="attendance-pin" aria-label="四位动态码" type="text" inputMode="numeric" autoComplete="off" maxLength={4} pattern="[0-9]{4}" value={digits} disabled={busy} onChange={e=>void enter(e.target.value)}/></label><p className="muted" role="status">{busy?'正在提交考勤…':'输入四位数字后自动提交。'}{prepared.position?' 已获取精确位置。':''}</p><button type="button" className="secondary" disabled={busy} onClick={()=>void prepare()}>重新准备考勤</button></div>:<button type="button" disabled={busy||!activity.can_submit} onClick={()=>void prepare()}>{busy?'正在准备考勤…':activity.location_enabled?(activity.code_enabled?'获取位置并准备考勤':'定位并提交考勤'):'开始考勤'}</button>}
 </Panel>;
}

export default function Attendance({classId,manage}:{classId:string;manage:boolean}){
 const [items,setItems]=useState<Activity[]>([]),[serverTime,setServerTime]=useState(new Date().toISOString()),[offset,setOffset]=useState(0),[now,setNow]=useState(Date.now()),[selected,setSelected]=useState(''),[detail,setDetail]=useState<Detail|null>(null),[draft,setDraft]=useState<Draft|null>(null),[editing,setEditing]=useState(false),[changes,setChanges]=useState<Record<string,boolean>>({}),[error,setError]=useState(''),[notice,setNotice]=useState(''),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[listSort,setListSort]=useState<Sort>({key:'starts_at',desc:true}),[rosterSort,setRosterSort]=useState<Sort>({key:'student_no',desc:false}),[search,setSearch]=useState('');
 const lock=useRef(false),alive=useRef(true),listRequest=useRef<AbortController|null>(null),actionRequest=useRef<AbortController|null>(null);
 const base=`/classes/${classId}/attendance` as const;
 const dirty=!!draft||Object.keys(changes).length>0;
 useNavigationProtection(dirty,'考勤页面有未保存的修改，是否放弃？',busy);
 const load=useCallback(async(initial=false)=>{
  listRequest.current?.abort();const c=new AbortController();listRequest.current=c;
  if(initial)setLoading(true);
  try{const result=await request<List>(base,'GET',undefined,c.signal);if(!c.signal.aborted&&alive.current){setItems(result.items);setServerTime(result.server_time);setOffset(Date.parse(result.server_time)-Date.now());}}
  catch(e){if(!c.signal.aborted&&alive.current)setError((e as Error).message);}
  finally{if(!c.signal.aborted&&alive.current)setLoading(false);}
 },[base]);
 useEffect(()=>{
  alive.current=true;void load(true);
  const timer=window.setInterval(()=>{if(!lock.current&&document.visibilityState==='visible')void load();},5000);
  const ticker=window.setInterval(()=>setNow(Date.now()),1000);
  return()=>{alive.current=false;listRequest.current?.abort();actionRequest.current?.abort();window.clearInterval(timer);window.clearInterval(ticker);};
 },[load]);
 async function run(operation:(signal:AbortSignal)=>Promise<void>){
  if(lock.current)return;lock.current=true;setBusy(true);setError('');setNotice('');
  const c=new AbortController();actionRequest.current=c;
  try{await operation(c.signal);}
  catch(e){if(alive.current&&!c.signal.aborted)setError((e as Error).message);}
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 async function fetchDetail(id:string,signal:AbortSignal){
  const value=await request<Detail>(`${base}/${id}`,'GET',undefined,signal);
  if(signal.aborted||!alive.current)return;
  setDetail(value);setSelected(id);setChanges({});setDraft(null);setEditing(false);setSearch('');
 }
 function discard(){return !dirty||window.confirm('是否放弃当前未保存的考勤修改？');}
 function select(a:Activity){
  if(busy||!discard())return;
  if(manage)void run(signal=>fetchDetail(a.id,signal));else setSelected(a.id);
 }
 function create(){if(busy||!discard())return;setSelected('');setDetail(null);setChanges({});setEditing(false);setDraft(newDraft());setError('');}
 function setPresent(s:Student,present:boolean){setChanges(old=>{const next={...old};if(present===s.present)delete next[s.id];else next[s.id]=present;return next;});}
 function setAll(present:boolean){
  setChanges(Object.fromEntries((detail?.items??[]).filter(s=>s.present!==present).map(s=>[s.id,present])));
 }
 async function save(event:React.FormEvent){
  event.preventDefault();if(!draft)return;
  const value=draft;
  await run(async signal=>{
   const starts=new Date(value.starts_at),ends=new Date(value.ends_at);
   if(!Number.isFinite(starts.getTime())||!Number.isFinite(ends.getTime())||ends<=starts)throw new Error('请选择有效的考勤时间。');
   const latitude=value.location_enabled?Number(value.latitude):null,longitude=value.location_enabled?Number(value.longitude):null;
   if(value.location_enabled&&(!value.latitude.trim()||!value.longitude.trim()||!Number.isFinite(latitude)||!Number.isFinite(longitude)))throw new Error('请设置考勤地点。');
   const body={title:value.title.trim(),starts_at:starts.toISOString(),ends_at:ends.toISOString(),code_enabled:value.code_enabled,location_enabled:value.location_enabled,latitude,longitude,version:editing?detail?.attendance.version:undefined};
   const result=editing?await request<{id:string}>(`${base}/${selected}`,'PATCH',body,signal):await request<{id:string}>(base,'POST',body,signal);
   if(signal.aborted||!alive.current)return;
   setDraft(null);setEditing(false);await fetchDetail(result.id,signal);await load();setNotice('考勤已保存。');
  });
 }
 async function saveRecords(){
  const rows=detail?.items.filter(s=>Object.prototype.hasOwnProperty.call(changes,s.id)).map(s=>({user_id:s.id,present:changes[s.id],version:s.version}))??[];
  if(!rows.length)return;
  await run(async signal=>{
   await request(`${base}/${selected}/records`,'POST',{rows},signal);
   if(signal.aborted||!alive.current)return;
   setChanges({});await fetchDetail(selected,signal);await load();setNotice('出勤状态已保存。');
  });
 }
 async function remove(){
  if(!detail||!window.confirm('确定删除该项考勤及全部出勤记录？此操作不可撤销。'))return;
  await run(async signal=>{await request(`${base}/${selected}`,'DELETE',undefined,signal);if(signal.aborted||!alive.current)return;setDetail(null);setSelected('');setChanges({});setDraft(null);await load();setNotice('考勤已删除。');});
 }
 const roster=useMemo(()=>sortRows((detail?.items??[]).filter(s=>[s.display_name,s.student_no,s.username].join(' ').toLocaleLowerCase().includes(search.toLocaleLowerCase())),rosterSort,(s,k)=>k==='present'?changes[s.id]??s.present:s[k as keyof Student]),[detail,search,rosterSort,changes]);
 const sorted=useMemo(()=>sortRows(items,listSort,(a,k)=>k==='status'?phase(a,now+offset):k==='method'?methodLabel(a):k==='result'?manage?(a.present_count??0):a.present:a[k as keyof Activity]),[items,listSort,now,offset,manage]);
 const studentActivity=items.find(a=>a.id===selected);
 const current=detail?.attendance;
 return <div className="attendance-screen"><ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}
  <Panel title="课程考勤" actions={<div className="actions"><button type="button" className="secondary" disabled={busy||loading} onClick={()=>void load(true)}>刷新</button>{manage&&<button type="button" disabled={busy} onClick={create}>新建考勤</button>}</div>}>
   {loading?<p role="status">正在读取考勤…</p>:!sorted.length?<Empty>暂无考勤记录。</Empty>:<div className="table-scroll" tabIndex={0} role="region" aria-label="考勤列表"><table><thead><tr>{[['title','考勤名称'],['starts_at','开始时间'],['ends_at','结束时间'],['method','方式'],['status','状态'],['result',manage?'出勤人数':'我的结果']].map(([key,label])=><SortHeader key={key} name={key} label={label} sort={listSort} onChange={setListSort}/>)}<th>操作</th></tr></thead><tbody>{sorted.map(a=><tr key={a.id}><td>{a.title}</td><td>{formatDate(a.starts_at)}</td><td>{formatDate(a.ends_at)}</td><td>{methodLabel(a)}</td><td>{phase(a,now+offset)}</td><td>{manage?`${a.present_count??0} / ${a.expected??0}`:a.present?'出勤':phase(a,now+offset)==='已结束'||a.source==='manual'?'缺勤':'待考勤'}</td><td><button type="button" className="secondary" disabled={busy} onClick={()=>select(a)}>{manage?'管理':a.can_submit?'自主考勤':'查看'}</button></td></tr>)}</tbody></table></div>}
  </Panel>
  {manage&&draft&&<Panel title={editing?'编辑考勤':'新建考勤'}><form onSubmit={e=>void save(e)}>
   <label>考勤名称<input required maxLength={200} disabled={busy} value={draft.title} onChange={e=>setDraft({...draft,title:e.target.value})}/></label>
   <div className="form-grid"><label>开始时间<input type="datetime-local" step={1} required disabled={busy} value={draft.starts_at} onChange={e=>setDraft({...draft,starts_at:e.target.value})}/></label><label>结束时间<input type="datetime-local" step={1} required disabled={busy} value={draft.ends_at} onChange={e=>setDraft({...draft,ends_at:e.target.value})}/></label></div>
   <label className="checkbox"><input type="checkbox" checked={draft.code_enabled} disabled={busy} onChange={e=>setDraft({...draft,code_enabled:e.target.checked})}/>启用四位动态码</label>
   <label className="checkbox"><input type="checkbox" checked={draft.location_enabled} disabled={busy} onChange={e=>setDraft({...draft,location_enabled:e.target.checked})}/>启用精确位置考勤</label>
   {draft.location_enabled&&<><p className="muted">可在教室内获取当前位置，也可输入 WGS84 经纬度。</p><div className="form-grid"><label>纬度<input type="number" step="any" min={-90} max={90} required disabled={busy} value={draft.latitude} onChange={e=>setDraft({...draft,latitude:e.target.value})}/></label><label>经度<input type="number" step="any" min={-180} max={180} required disabled={busy} value={draft.longitude} onChange={e=>setDraft({...draft,longitude:e.target.value})}/></label></div><button type="button" className="secondary" disabled={busy} onClick={()=>void run(async signal=>{const p=await position();if(!signal.aborted&&alive.current)setDraft(old=>old?{...old,latitude:p.latitude.toFixed(6),longitude:p.longitude.toFixed(6)}:old);})}>使用当前位置</button></>}
   <p className="muted">{draft.code_enabled&&draft.location_enabled?'学生需要同时通过动态码与位置校验。':'可按需要启用一种或两种自主考勤方式。'}动态码考勤最长为 12 小时。</p>
   <div className="actions"><button type="button" className="secondary" disabled={busy} onClick={()=>{setDraft(null);setEditing(false);}}>取消</button><button type="submit" disabled={busy||!draft.title.trim()}>保存考勤</button></div>
  </form></Panel>}
  {manage&&detail&&current&&!draft&&<>
   {current.code_enabled&&<TeacherCode classId={classId} activity={current} serverTime={detail.server_time||serverTime}/>}
   <Panel title={current.title} actions={<div className="actions"><button type="button" className="secondary" disabled={busy||dirty} onClick={()=>void run(signal=>fetchDetail(selected,signal))}>刷新名单</button><button type="button" className="secondary" disabled={busy||dirty} onClick={()=>{setDraft(editDraft(current));setEditing(true);}}>编辑</button><button type="button" className="secondary" disabled={busy||dirty} onClick={()=>void remove()}>删除</button></div>}>
    <p className="muted">{methodLabel(current)} · {formatDate(current.starts_at)} 至 {formatDate(current.ends_at)}{current.location_enabled?` · 范围 ${current.radius_m} 米 · 最大定位误差 ${current.max_accuracy_m} 米`:''}</p>
    <div className="summary"><div><strong>{detail.items.filter(s=>changes[s.id]??s.present).length}</strong><span>出勤</span></div><div><strong>{detail.items.filter(s=>!(changes[s.id]??s.present)).length}</strong><span>缺勤</span></div><div><strong>{detail.items.length}</strong><span>应到</span></div></div>
    <div className="section-actions"><label>搜索学生<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="姓名、学号或账号"/></label><div className="actions"><button type="button" className="secondary" disabled={busy} onClick={()=>setAll(true)}>全部出勤</button><button type="button" className="secondary" disabled={busy} onClick={()=>setAll(false)}>全部缺勤</button><button type="button" className="secondary" disabled={busy} onClick={()=>csv('考勤明细-'+current.title,['姓名','学号','账号','状态','来源','更新时间'],detail.items.map(s=>[s.display_name,s.student_no,s.username,s.present?'出勤':'缺勤',sourceLabel(s.source),s.updated_at]))}>导出 CSV</button></div></div>
    <div className="table-scroll" tabIndex={0} role="region" aria-label="学生考勤名单"><table><thead><tr>{[['display_name','姓名'],['student_no','学号'],['username','账号'],['present','出勤状态'],['source','来源'],['updated_at','更新时间']].map(([key,label])=><SortHeader key={key} name={key} label={label} sort={rosterSort} onChange={setRosterSort}/>)}</tr></thead><tbody>{roster.map(s=><tr key={s.id}><td>{s.display_name}</td><td>{s.student_no}</td><td>{s.username}</td><td><label className="attendance-switch"><input type="checkbox" role="switch" aria-label={s.display_name+'出勤'} disabled={busy} checked={changes[s.id]??s.present} onChange={e=>setPresent(s,e.target.checked)}/><span>{(changes[s.id]??s.present)?'出勤':'缺勤'}</span></label></td><td>{sourceLabel(s.source)}</td><td>{formatDate(s.updated_at)}</td></tr>)}</tbody></table></div>
    {!roster.length&&<Empty>没有符合条件的学生。</Empty>}
    <div className="actions"><span className="muted">待保存 {Object.keys(changes).length} 项</span><button type="button" className="secondary" disabled={busy||!Object.keys(changes).length} onClick={()=>setChanges({})}>取消修改</button><button type="button" disabled={busy||!Object.keys(changes).length} onClick={()=>void saveRecords()}>批量保存出勤状态</button></div>
   </Panel>
  </>}
  {!manage&&studentActivity&&(studentActivity.can_submit||studentActivity.present?<StudentCheckin key={studentActivity.id} classId={classId} activity={studentActivity} onSuccess={()=>void load()}/>:<Panel title={studentActivity.title}><p>{studentActivity.source==='manual'?'教师已设置为缺勤。':phase(studentActivity,now+offset)==='已结束'?'本项考勤已结束，未记录出勤。':'当前不可自主考勤。'}</p><p className="muted">如需更正，请联系教师。</p></Panel>)}
 </div>;
}

type SummaryRow={id:string;title?:string;display_name?:string;student_no?:string;username?:string;starts_at?:string;ends_at?:string;expected:number;present:number;absent:number;attendance_pct:number|null};
type Summary={expected:number;present:number;absent:number;attendance_pct:number|null;events:SummaryRow[];students:SummaryRow[]};
const percent=(p:number|null)=>p===null?'—':p.toFixed(1)+'%';
export function AttendanceStatistics({classId,manage}:{classId:string;manage:boolean}){
 const [data,setData]=useState<Summary|null>(null),[error,setError]=useState(''),[revision,setRevision]=useState(0),[loading,setLoading]=useState(true),[eventSort,setEventSort]=useState<Sort>({key:'starts_at',desc:true}),[studentSort,setStudentSort]=useState<Sort>({key:'student_no',desc:false});
 useEffect(()=>{
  const c=new AbortController();setLoading(true);setError('');
  void request<Summary>(`/classes/${classId}/attendance/summary`,'GET',undefined,c.signal).then(v=>{if(!c.signal.aborted)setData(v);}).catch(e=>{if(!c.signal.aborted)setError(e.message);}).finally(()=>{if(!c.signal.aborted)setLoading(false);});
  return()=>c.abort();
 },[classId,revision]);
 const metricColumns=[['expected','应到'],['present','出勤'],['absent','缺勤'],['attendance_pct','出勤率']];
 function table(rows:SummaryRow[],student:boolean){
  const sort=student?studentSort:eventSort,setSort=student?setStudentSort:setEventSort;
  const columns=student?[['display_name','姓名'],['student_no','学号'],...metricColumns]:[['title','考勤'],['starts_at','开始时间'],['ends_at','结束时间'],...metricColumns];
  return <div className="table-scroll" tabIndex={0} role="region" aria-label={student?'学生考勤汇总':'各项考勤汇总'}><table><thead><tr>{columns.map(([key,label])=><SortHeader key={key} name={key} label={label} sort={sort} onChange={setSort}/>)}</tr></thead><tbody>{sortRows(rows,sort,(r,k)=>r[k as keyof SummaryRow]).map(r=><tr key={r.id}>{columns.map(([key])=><td key={key}>{key==='attendance_pct'?percent(r.attendance_pct):key==='starts_at'||key==='ends_at'?formatDate(r[key]):r[key as keyof SummaryRow]??'—'}</td>)}</tr>)}</tbody></table></div>;
 }
 return <><ErrorMessage message={error}/><Panel title={manage?'考勤统计':'我的考勤统计'} actions={<button type="button" className="secondary" disabled={loading} onClick={()=>setRevision(n=>n+1)}>刷新数据</button>}>
  <p className="muted">累计指标仅统计已结束的考勤；每项考勤的应到人数以创建时的名单为准。</p>
  {data?<><div className="summary"><div><strong>{data.expected}</strong><span>应到人次</span></div><div><strong>{data.present}</strong><span>出勤人次</span></div><div><strong>{data.absent}</strong><span>缺勤人次</span></div><div><strong>{percent(data.attendance_pct)}</strong><span>累计出勤率</span></div></div>
  {data.events.length?<><Chart label="各项考勤出勤与缺勤人数" option={{grid:{left:50,right:20,top:40,bottom:75},legend:{data:['出勤','缺勤']},xAxis:{type:'category',data:data.events.map(e=>e.title),axisLabel:{rotate:30,width:100,overflow:'truncate'}},yAxis:{type:'value',minInterval:1},dataZoom:[{type:'inside'}],series:[{name:'出勤',type:'bar',stack:'attendance',data:data.events.map(e=>e.present)},{name:'缺勤',type:'bar',stack:'attendance',data:data.events.map(e=>e.absent)}]}}/><div className="section-actions"><h3>各项考勤</h3><button type="button" className="secondary" onClick={()=>csv('各项考勤统计',['考勤名称','开始时间','结束时间','应到','出勤','缺勤','出勤率%'],data.events.map(e=>[e.title,e.starts_at,e.ends_at,e.expected,e.present,e.absent,e.attendance_pct]))}>导出 CSV</button></div>{table(data.events,false)}</>:<Empty>暂无已开始的考勤。</Empty>}</>:loading?<p role="status">正在读取考勤统计…</p>:<Empty>暂无考勤数据。</Empty>}
 </Panel>{manage&&data&&<Panel title="学生出勤汇总" actions={<button type="button" className="secondary" disabled={!data.students.length} onClick={()=>csv('学生出勤汇总',['姓名','学号','账号','应到','出勤','缺勤','出勤率%'],data.students.map(s=>[s.display_name,s.student_no,s.username,s.expected,s.present,s.absent,s.attendance_pct]))}>导出 CSV</button>}>{data.students.length?table(data.students,true):<Empty>暂无已结束的考勤。</Empty>}</Panel>}</>;
}
