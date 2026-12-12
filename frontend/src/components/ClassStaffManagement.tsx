import {useContext,useEffect,useRef,useState} from 'react';
import {request} from '../lib/api';
import {NavigationGuardContext} from '../lib/navigationGuard';
import {ErrorMessage,Panel} from './ui';
import {UserIdentity} from './UserAvatar';

type StaffRole={kind:'assistant'|'representative';name:string};
type StaffAssignment={id:string;kind:StaffRole['kind'];role_name:string;username:string;display_name:string;avatar_asset_id?:string|null;enabled:boolean};
type StaffData={roles:StaffRole[];items:StaffAssignment[]};

export default function ClassStaffManagement({classId,rosterRevision}:{classId:string;rosterRevision:unknown}){
 const navigation=useContext(NavigationGuardContext),lock=useRef(false);
 const [data,setData]=useState<StaffData|null>(null),[username,setUsername]=useState(''),[kind,setKind]=useState<StaffRole['kind']>('assistant'),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[refresh,setRefresh]=useState(0);
 const path=`/classes/${classId}/staff-roles` as const;
 useEffect(()=>navigation.register(()=>!lock.current),[navigation]);
 useEffect(()=>{
  const controller=new AbortController();
  setLoading(true);setError('');
  void request<StaffData>(path,'GET',undefined,controller.signal).then(value=>{
   if(controller.signal.aborted)return;
   setData(value);setKind(old=>value.roles.some(role=>role.kind===old)?old:value.roles[0]?.kind??'assistant');
  }).catch(error=>{if(!controller.signal.aborted){setData(null);setError((error as Error).message);}}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[path,refresh,rosterRevision]);
 async function mutate(operation:()=>Promise<unknown>,message:string,clear=false){
  if(lock.current||loading)return;
  lock.current=true;setBusy(true);setError('');setNotice('');
  try{await operation();if(clear)setUsername('');setNotice(message);setLoading(true);setRefresh(value=>value+1);}
  catch(error){setError((error as Error).message);}
  finally{lock.current=false;setBusy(false);}
 }
 const role=data?.roles.find(role=>role.kind===kind);
 return <Panel title="助教与课代表">
  <p className="muted">为本教学班分配助教和课代表。助教可使用已有账号，课代表须为本教学班已加入的学生。授权不改变原有身份。</p>
  <ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}
  {loading?<p className="muted" role="status">正在读取教学辅助角色…</p>:!data?<button type="button" className="secondary" onClick={()=>setRefresh(value=>value+1)}>重新加载</button>:<>
   <form className="inline-form" onSubmit={event=>{event.preventDefault();if(role&&username.trim())void mutate(()=>request(path,'POST',{username:username.trim(),kind}),`已分配${role.name}角色。`,true);}}>
    <label>教学辅助人员账号<input required aria-label="教学辅助人员账号" value={username} disabled={busy||!data.roles.length} onChange={event=>setUsername(event.target.value)}/></label>
    <label>教学辅助角色<select aria-label="教学辅助角色" value={kind} disabled={busy||!data.roles.length} onChange={event=>setKind(event.target.value as StaffRole['kind'])}>{data.roles.map(role=><option key={role.kind} value={role.kind}>{role.name}</option>)}</select></label>
    <button type="submit" disabled={busy||!username.trim()||!role}>分配角色</button>
   </form>
   {data.items.length===0?<p className="muted">尚未分配助教或课代表。</p>:data.items.map(item=><div className="content-row" key={item.id}>
    <UserIdentity name={item.display_name} username={item.username} assetId={item.avatar_asset_id} size={32}/>
    <div className="row-actions"><span>{item.role_name}{!item.enabled?'（账号已停用）':''}</span><button type="button" className="text-button" aria-label={`撤销 ${item.display_name} 的${item.role_name}角色`} disabled={busy} onClick={()=>{if(window.confirm(`确定撤销 ${item.display_name} 的${item.role_name}角色吗？`))void mutate(()=>request(`${path}/${item.id}`,'DELETE'),'角色已撤销。');}}>撤销授权</button></div>
   </div>)}
  </>}
 </Panel>;
}
