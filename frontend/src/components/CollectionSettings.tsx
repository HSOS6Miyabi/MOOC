import PlainTextArea from "./PlainTextArea";
import {UserIdentity} from './UserAvatar';
import {useContext,useEffect,useRef,useState} from 'react';
import {request,type Collection} from '../lib/api';
import {NavigationGuardContext} from '../lib/navigationGuard';
import {Panel,ErrorMessage} from './ui';
import {CollectionTransfer} from './AcademicManagement';
type Collaborator={id:string;display_name:string;username:string;avatar_asset_id?:string|null};
export default function CollectionSettings({collection,onChange,onTransferred}:{collection:Collection;onChange:(value:Collection)=>void;onTransferred:()=>void}){
 const navigation=useContext(NavigationGuardContext),lock=useRef(false),exclusive=!!collection.exclusive_class_id;
 const [name,setName]=useState(collection.name),[description,setDescription]=useState(collection.description),[username,setUsername]=useState(''),[members,setMembers]=useState<Collaborator[]>([]),[owner,setOwner]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[rosterError,setRosterError]=useState('');
 const dirty=name!==collection.name||description!==collection.description;
 useEffect(()=>navigation.register(()=>!lock.current&&(!dirty||window.confirm('集合设置尚未保存，是否放弃？'))),[navigation,dirty]);
 async function load(signal?:AbortSignal){
  if(exclusive){setMembers([]);setOwner(false);setLoading(false);return;}
  setLoading(true);setRosterError('');
  try{const [roster,me]=await Promise.all([request<{items:Collaborator[]}>(`/collections/${collection.id}/collaborators`,'GET',undefined,signal),request('/me','GET',undefined,signal)]);if(!signal?.aborted){setMembers(roster.items);setOwner(me.user.id===collection.owner_id||me.user.platform_role==='admin');}}
  catch(e){if(!signal?.aborted){setOwner(false);setRosterError((e as Error).message);}}
  finally{if(!signal?.aborted)setLoading(false);}
 }
 useEffect(()=>{const controller=new AbortController();void load(controller.signal);return()=>controller.abort();},[collection.id,collection.owner_id]);
 async function mutate(operation:()=>Promise<void>){if(lock.current)return;lock.current=true;setBusy(true);setError('');setNotice('');try{await operation();}catch(e){setError((e as Error).message);}finally{lock.current=false;setBusy(false);}}
 return <div className="collection-settings-region"><Panel title="集合设置"><ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}
 <div className="collection-settings-grid">
  <section className="collection-settings-card" aria-label="集合基本资料">
   <h3>基本资料</h3>
   <form onSubmit={e=>{e.preventDefault();if(!dirty||!name.trim())return;void mutate(async()=>{const value={...collection,name:name.trim(),description};await request(`/collections/${collection.id}`,'PATCH',{name:value.name,description:value.description,published:collection.published});setName(value.name);onChange(value);setNotice('设置已保存。');});}}>
  <label>集合名称<input required maxLength={200} disabled={busy} value={name} onChange={e=>setName(e.target.value)}/></label>
  <PlainTextArea label="集合介绍" rows={3} disabled={busy} value={description} onChange={e=>setDescription(e.target.value)}/>
  <button type="submit" disabled={busy||!dirty||!name.trim()}>{busy?'正在处理…':'保存集合设置'}</button>
   </form>
  </section>
  <section className="collection-settings-card" aria-label="协作教师">
   <h3>协作教师</h3>
 {exclusive?<p className="muted">专属集合由所属教学班的教师共同管理。请在教学班成员设置管理协作教师。</p>:loading?<p role="status" className="muted">正在读取协作教师…</p>:rosterError?<><ErrorMessage message={rosterError}/><button type="button" className="secondary" onClick={()=>void load()}>重新加载协作教师</button></>:members.length===0?<p className="muted">尚未添加协作教师。</p>:members.map(member=><div key={member.id} className="content-row"><UserIdentity name={member.display_name} username={member.username} assetId={member.avatar_asset_id} size={32}/>{owner&&<button type="button" className="text-button" disabled={busy} onClick={()=>{if(!window.confirm('确定移除协作教师“'+member.display_name+'”？'))return;void mutate(async()=>{await request(`/collections/${collection.id}/collaborators`,'POST',{username:member.username,remove:true});await load();setNotice('已移除协作教师。');});}}>移除</button>}</div>)}
 {owner&&!loading&&<form className="collection-collaborator-add" onSubmit={e=>{e.preventDefault();if(!username.trim())return;void mutate(async()=>{await request(`/collections/${collection.id}/collaborators`,'POST',{username:username.trim()});setUsername('');await load();setNotice('已添加协作教师。');});}}><input required disabled={busy} aria-label="协作教师账号" value={username} onChange={e=>setUsername(e.target.value)} placeholder="输入教师账号"/><button type="submit" disabled={busy||!username.trim()}>添加协作教师</button></form>}
  </section>
 </div>
 <section className="collection-settings-administration" aria-label="集合管理操作">
  <h3>管理操作</h3>
  <div className="collection-settings-admin-grid">
   {!exclusive&&owner&&!collection.deleted&&<section className="collection-settings-card"><h4>转移管理权</h4><p className="muted">将共享集合的管理权限转移给其他教师或管理员。</p><CollectionTransfer id={collection.id} onDone={onTransferred}/></section>}
   <section className="collection-settings-card"><h4>回收站</h4><p className="muted">移入回收站后，学生无法访问集合中的课程和资料。恢复后沿用原有教学班关联。{exclusive?' 所属教学班移入回收站时，本集合也随之回收。':''}</p><button type="button" className="secondary" disabled={busy} onClick={()=>{if(!collection.deleted&&!window.confirm('确定将整个集合移入回收站吗？'))return;void mutate(async()=>{await request(`/collections/${collection.id}`,'PATCH',{deleted:!collection.deleted});onChange({...collection,deleted:!collection.deleted});setNotice(collection.deleted?'集合已恢复。':'集合已移入回收站。');});}}>{collection.deleted?'恢复集合':'删除集合'}</button></section>
  </div>
 </section>
 </Panel></div>;
}
