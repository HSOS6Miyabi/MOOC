import {useEffect,useState,type FormEvent} from 'react';
import {request,type ApiRequestPath} from '../lib/api';
import {ErrorMessage} from './ui';

export type Profile={
 id:string;username:string;display_name:string;email:string;student_no:string;
 department:string;phone:string;bio:string;platform_role:string;identity_source:string;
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
export default function ProfileForm({userId,onSaved,onCancel,onBusyChange}:{userId?:string;onSaved:(value:Profile)=>void;onCancel?:()=>void;onBusyChange?:(busy:boolean)=>void}){
 const endpoint:ApiRequestPath=userId?`/admin/users/${userId}/profile`:'/me/profile';
 const [original,setOriginal]=useState<Profile|null>(null),[draft,setDraft]=useState<Profile|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [generation,setGeneration]=useState(0);
 useEffect(()=>{
  let active=true;setOriginal(null);setDraft(null);setError('');setNotice('');
  request<Profile>(endpoint).then(value=>{if(active){setOriginal(value);setDraft(value);}}).catch(e=>{if(active)setError(e.message);});
  return()=>{active=false;};
 },[endpoint,generation]);
 function change(key:keyof Profile,value:string){setDraft(previous=>previous?{...previous,[key]:value}:previous);setNotice('');}
 const editable=[...personalFields.map(field=>field.key),'bio',...(userId?institutionalFields.map(field=>field.key):[])] as (keyof Profile)[];
 const changed=!!draft&&!!original&&editable.some(key=>draft[key]!==original[key]);
 async function save(event:FormEvent){
  event.preventDefault();if(!original||!draft||!changed||busy)return;
  setBusy(true);onBusyChange?.(true);setError('');setNotice('');
  try{
   const body=Object.fromEntries(editable.filter(key=>draft[key]!==original[key]).map(key=>[key,draft[key]]));
   const value=await request<Profile>(endpoint,'PATCH',body);
   setDraft(value);setOriginal(value);onSaved(value);setNotice('个人资料已保存。');
  }catch(e){setError((e as Error).message);}finally{setBusy(false);onBusyChange?.(false);}
 }
 if(!draft)return <><ErrorMessage message={error}/>{error?<button type="button" className="secondary" onClick={()=>setGeneration(value=>value+1)}>重新加载</button>:<p role="status">正在加载个人资料…</p>}{onCancel&&<button type="button" className="secondary" onClick={onCancel}>关闭</button>}</>;
 return <form onSubmit={save} className="profile-form" aria-busy={busy}>
  <div className="profile-summary"><span className="avatar">{draft.display_name.slice(0,1)}</span><div><strong>{draft.display_name}</strong><p className="muted">{roles[draft.platform_role]||draft.platform_role} · {draft.identity_source==='legacy'?'机构或本地账号':draft.identity_source}</p></div></div>
  <h3>账号信息</h3>
  <div className="form-grid">
   <label>登录账号<input readOnly value={draft.username}/></label>
   <label>系统角色<input readOnly value={roles[draft.platform_role]||draft.platform_role}/></label>
   {institutionalFields.map(field=><label key={field.key}>{field.label}<input readOnly={!userId} disabled={busy} maxLength={field.max} value={draft[field.key]} onChange={e=>change(field.key,e.target.value)}/></label>)}
  </div>
  {!userId&&<p className="muted">学号、工号及院系信息由机构或系统管理员维护。</p>}
  <h3>个人信息</h3>
  <div className="form-grid">
   {personalFields.map(field=><label key={field.key}>{field.label}<input type={field.type} disabled={busy} required={field.key==='display_name'} maxLength={field.max} autoComplete={field.autoComplete} value={draft[field.key]} onChange={e=>change(field.key,e.target.value)}/></label>)}
  </div>
  <label>个人简介<textarea aria-label="个人简介" disabled={busy} rows={4} maxLength={2000} value={draft.bio} onChange={e=>change('bio',e.target.value)}/><small className="muted">{draft.bio.length}/2000</small></label>
  <p className="muted">已手动保存的资料会保留，后续机构登录仍可同步尚未手动修改的字段。</p>
  <ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}
  <div className="actions workspace-actions"><button type="submit" disabled={busy||!changed}>{busy?'正在保存…':'保存个人资料'}</button><button type="button" className="secondary" disabled={busy||!changed} onClick={()=>{setDraft(original);setError('');setNotice('');}}>撤销未保存的修改</button>{onCancel&&<button type="button" className="secondary" disabled={busy} onClick={onCancel}>关闭</button>}</div>
 </form>;
}
