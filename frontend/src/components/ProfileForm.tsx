import AvatarEditor from './AvatarEditor';
import EmailCompletion from './EmailCompletion';
import {UserIdentity} from './UserAvatar';
import {useContext,useEffect,useRef,useState,type FormEvent} from 'react';
import {request,type ApiRequestPath} from '../lib/api';
import {ErrorMessage} from './ui';
import {NavigationGuardContext} from '../lib/navigationGuard';

export type Profile={
 id:string;username:string;display_name:string;avatar_asset_id?:string|null;email:string;student_no:string;
 department:string;phone:string;bio:string;platform_role:string;identity_source:string;email_verified?:boolean;email_verification_required?:boolean;
};
const personalFields=[
 {key:'display_name',label:'姓名',max:200,type:'text',required:true,autoComplete:'name'},
 {key:'email',label:'电子邮箱',max:254,type:'email',autoComplete:'email'},
 {key:'phone',label:'联系电话',max:80,type:'tel',autoComplete:'tel'},
] as const;
const institutionalFields=[
 {key:'student_no',label:'学号或工号',max:100},
 {key:'department',label:'院系或部门',max:200},
] as const;
const roles:Record<string,string>={admin:'系统管理员',teacher:'教师',student:'学生'};
export default function ProfileForm({userId,onSaved,onCancel,onBusyChange,onDirtyChange}:{userId?:string;onSaved:(value:Profile)=>void;onCancel?:()=>void;onBusyChange?:(busy:boolean)=>void;onDirtyChange?:(dirty:boolean)=>void}){
 const navigation=useContext(NavigationGuardContext),lock=useRef(false);
 const endpoint:ApiRequestPath=userId?`/admin/users/${userId}/profile`:'/me/profile';
 const [original,setOriginal]=useState<Profile|null>(null),[draft,setDraft]=useState<Profile|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [generation,setGeneration]=useState(0),[editingAvatar,setEditingAvatar]=useState(false),[editingEmail,setEditingEmail]=useState(false);
 const avatarEndpoint:ApiRequestPath=userId?`/admin/users/${userId}/profile/avatar`:'/me/profile/avatar';
 useEffect(()=>{
  const controller=new AbortController();setOriginal(null);setDraft(null);setError('');setNotice('');
  request<Profile>(endpoint,'GET',undefined,controller.signal).then(value=>{if(!controller.signal.aborted){setOriginal(value);setDraft(value);}}).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
  return()=>controller.abort();
 },[endpoint,generation]);
 function change(key:keyof Profile,value:string){setDraft(previous=>previous?{...previous,[key]:value}:previous);setNotice('');}
 const editable=[...personalFields.map(field=>field.key),'bio',...(userId?institutionalFields.map(field=>field.key):[])] as (keyof Profile)[];
 const changed=!!draft&&!!original&&editable.some(key=>draft[key]!==original[key]);
 useEffect(()=>{onDirtyChange?.(changed||busy);return()=>onDirtyChange?.(false);},[changed,busy,onDirtyChange]);
 useEffect(()=>{
  if(!changed&&!busy)return;
  const guard=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
  window.addEventListener('beforeunload',guard);return()=>window.removeEventListener('beforeunload',guard);
 },[changed,busy]);
 useEffect(()=>navigation.register(()=>!lock.current&&(!changed||window.confirm('个人资料尚未保存，是否放弃修改？'))),[navigation,changed]);
 useEffect(()=>{if(!changed&&!busy)return;const leave=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',leave);return()=>window.removeEventListener('beforeunload',leave);},[changed,busy]);
 async function save(event:FormEvent){
  event.preventDefault();if(!original||!draft||!changed||busy||lock.current)return;
  lock.current=true;setBusy(true);onBusyChange?.(true);setError('');setNotice('');
  try{
   const body=Object.fromEntries(editable.filter(key=>draft[key]!==original[key]).map(key=>[key,draft[key]]));
   const value=await request<Profile>(endpoint,'PATCH',body);
   setDraft(value);setOriginal(value);onSaved(value);setNotice('个人资料已保存。');
  }catch(e){setError((e as Error).message);}finally{lock.current=false;setBusy(false);onBusyChange?.(false);}
 }
 async function saveAvatar(file?:File){
  if(lock.current)throw new Error('资料正在保存，请稍后重试。');lock.current=true;setBusy(true);onBusyChange?.(true);setError('');setNotice('');
  try{
   const data=file?new FormData():undefined;
   if(file&&data)data.append('file',file);
   const value=await request<Profile>(avatarEndpoint,file?'POST':'DELETE',data);
   setOriginal(previous=>previous?{...previous,avatar_asset_id:value.avatar_asset_id}:previous);
   setDraft(previous=>previous?{...previous,avatar_asset_id:value.avatar_asset_id}:previous);
   onSaved(value);setNotice(file?'头像已保存。':'已恢复默认头像。');
  }finally{lock.current=false;setBusy(false);onBusyChange?.(false);}
 }
 if(!draft)return <><ErrorMessage message={error}/>{error?<button type="button" className="secondary" onClick={()=>setGeneration(value=>value+1)}>重新加载</button>:<p role="status">正在加载个人资料…</p>}{onCancel&&<button type="button" className="secondary" onClick={onCancel}>关闭</button>}</>;
 return <form onSubmit={save} className="profile-form" aria-busy={busy}>
  <div className="profile-summary"><UserIdentity name={draft.display_name} username={draft.username} assetId={draft.avatar_asset_id} size={72} eager detail={[roles[draft.platform_role]||draft.platform_role,draft.identity_source==='legacy'?'机构或本地账号':draft.identity_source].join(" · ")}/></div>
  <div className="avatar-profile-actions"><button type="button" className="secondary" disabled={busy} onClick={()=>setEditingAvatar(true)}>更换头像</button>{draft.avatar_asset_id&&<button type="button" className="text-button" disabled={busy} onClick={()=>{if(window.confirm('确定恢复默认头像？'))void saveAvatar().catch(e=>setError(e.message));}}>恢复默认头像</button>}<small className="muted">支持 JPEG、PNG、WebP、AVIF，裁剪后自动转换为 AVIF。</small></div>
  {editingAvatar&&<AvatarEditor onClose={()=>setEditingAvatar(false)} onSave={saveAvatar}/>}
  <h3>账号信息</h3>
  <div className="form-grid">
   <label>登录账号<input readOnly value={draft.username}/></label>
   <label>系统角色<input readOnly value={roles[draft.platform_role]||draft.platform_role}/></label>
   {institutionalFields.map(field=><label key={field.key}>{field.label}<input readOnly={!userId} disabled={busy} maxLength={field.max} value={draft[field.key]} onChange={e=>change(field.key,e.target.value)}/></label>)}
  </div>
  {!userId&&<p className="muted">学号、工号及院系信息由机构或系统管理员维护。</p>}
  <h3>个人信息</h3>
  <div className="form-grid">
   {personalFields.map(field=><label key={field.key}>{field.label}<input type={field.type} readOnly={field.key==='email'&&!userId&&!!draft.email_verification_required} disabled={busy} required={field.key==='display_name'} maxLength={field.max} autoComplete={field.autoComplete} value={draft[field.key]} onChange={e=>change(field.key,e.target.value)}/></label>)}
  </div>
  {!userId&&draft.email_verification_required&&<><p className="muted">电子邮箱{draft.email_verified?'已验证':'尚未验证'}。 <button type="button" className="text-button" disabled={busy||changed} onClick={()=>setEditingEmail(true)}>{draft.email_verified?'修改邮箱':'验证或修改邮箱'}</button></p>{editingEmail&&<EmailCompletion editing email={draft.email} verificationRequired onDismiss={()=>setEditingEmail(false)} onSaved={()=>{setEditingEmail(false);setGeneration(value=>value+1);}}/>}</>}
  <label>个人简介<textarea aria-label="个人简介" disabled={busy} rows={4} maxLength={2000} value={draft.bio} onChange={e=>change('bio',e.target.value)}/><small className="muted">{draft.bio.length}/2000</small></label>
  <p className="muted">已手动保存的资料会保留，后续机构登录仍可同步尚未手动修改的字段。</p>
  <ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}
  <div className="actions workspace-actions"><button type="submit" disabled={busy||!changed}>{busy?'正在保存…':'保存个人资料'}</button><button type="button" className="secondary" disabled={busy||!changed} onClick={()=>{setDraft(original);setError('');setNotice('');}} aria-label="撤销未保存的修改">撤销修改</button>{onCancel&&<button type="button" className="secondary" disabled={busy} onClick={onCancel}>关闭</button>}</div>
 </form>;
}
