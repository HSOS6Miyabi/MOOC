import UserAvatar from './UserAvatar';
import {useEffect,useState,type FormEvent} from 'react';
import {request} from '../lib/api';
import Modal from './Modal';
import {Empty,ErrorMessage} from './ui';

export type AccountRecord={id:string;username:string;display_name:string;avatar_asset_id?:string|null;platform_role:string;department?:string;student_no?:string;enabled?:boolean};
export type AccountAction={kind:'create'}|{kind:'identities'|'merge';user:AccountRecord};
type Identity={account_name:string;identity_source:string};
const roles:Record<string,string>={student:'学生',teacher:'教师',admin:'管理员'};
function accountLabel(u:AccountRecord){return u.display_name+' · '+u.username+(u.student_no?' · '+u.student_no:'');}
function sourceLabel(s:string){return s==='local_password'?'本地登录账号':s==='local'?'本地账号':s==='legacy'?'原有 CAS / LDAP':s.startsWith('oidc:')?'OIDC / SAML':s.startsWith('ldap:')?'LDAP':s;}

export default function AccountManagement({action,onClose,onSaved}:{action:AccountAction;onClose:()=>void;onSaved:(notice:string)=>void}){
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[username,setUsername]=useState(''),[display,setDisplay]=useState(''),[role,setRole]=useState('student'),[password,setPassword]=useState(''),[confirmPassword,setConfirmPassword]=useState('');
 const [identities,setIdentities]=useState<Identity[]>([]),[identityLoaded,setIdentityLoaded]=useState(false),[localName,setLocalName]=useState('');
 const [query,setQuery]=useState(''),[candidates,setCandidates]=useState<AccountRecord[]>([]),[target,setTarget]=useState<AccountRecord|null>(null),[targetIdentities,setTargetIdentities]=useState<Identity[]>([]),[confirmMerge,setConfirmMerge]=useState(false),[searched,setSearched]=useState(false);
 const source=action.kind==='create'?null:action.user;
 const title=action.kind==='create'?'新增本地账号':action.kind==='merge'?'合并账号':'登录身份';
 useEffect(()=>{
  if(!source)return;
  const controller=new AbortController();
  void request<{items:Identity[]}>(`/admin/users/${source.id}/identities`,'GET',undefined,controller.signal).then(value=>{
   if(controller.signal.aborted)return;setIdentities(value.items);setIdentityLoaded(true);setLocalName(value.items.find(i=>i.identity_source==='local_password')?.account_name??'');
  }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
  return()=>controller.abort();
 },[source?.id]);
 async function search(){
  if(!source||!query.trim())return;
  setBusy(true);setError('');setTarget(null);setTargetIdentities([]);setConfirmMerge(false);
  try{const value=await request<{items:AccountRecord[]}>(`/admin/directory?${new URLSearchParams({search:query,filter:source.platform_role,page:'1'})}`);setCandidates(value.items.filter(u=>u.id!==source.id&&u.platform_role===source.platform_role&&u.enabled!==false));setSearched(true);}
  catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 async function choose(id:string){
  const selected=candidates.find(u=>u.id===id)??null;
  setTarget(selected);setTargetIdentities([]);setConfirmMerge(false);if(!selected)return;
  setBusy(true);setError('');
  try{setTargetIdentities((await request<{items:Identity[]}>(`/admin/users/${id}/identities`)).items);}
  catch(e){setTarget(null);setError((e as Error).message);}finally{setBusy(false);}
 }
 async function save(event:FormEvent){
  event.preventDefault();if(busy)return;setError('');
  if(action.kind!=='merge'&&password!==confirmPassword){setError('两次输入的密码不一致。');return;}
  setBusy(true);
  try{
   if(action.kind==='create'){await request('/admin/local-accounts','POST',{username,display_name:display,role,password});onSaved('本地账号已创建。');}
   else if(action.kind==='identities'){if(!localName||!window.confirm('重置此登录账号的密码并撤销现有会话及接入令牌？'))return;await request(`/admin/local-accounts/${encodeURIComponent(localName)}/password`,'POST',{password});onSaved('密码已重置。');}
   else{if(!target||!confirmMerge||!identityLoaded)return;await request('/admin/identity-merge','POST',{source_id:action.user.id,target_id:target.id,confirm:true});onSaved('账号已合并，所有已绑定身份使用保留账号登录。');}
  }catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 const passwordFields=<><label>新密码<input required type="password" autoComplete="new-password" minLength={12} maxLength={256} value={password} onChange={e=>setPassword(e.target.value)}/></label><label>确认新密码<input required type="password" autoComplete="new-password" minLength={12} maxLength={256} value={confirmPassword} onChange={e=>setConfirmPassword(e.target.value)}/></label></>;
 function identityList(items:Identity[]){return <dl className="identity-binding-list">{items.map((i,n)=><div key={i.identity_source+':'+i.account_name+':'+n}><dt>{sourceLabel(i.identity_source)}</dt><dd>{i.account_name}</dd></div>)}</dl>;}
 return <Modal title={title} className="identity-modal" onDismiss={()=>{if(!busy)onClose();}}><div className="dialog identity-editor"><h2>{title}</h2>
  <form onSubmit={save}>
   <fieldset disabled={busy} className="settings-fields">
    {action.kind==='create'?<><p className="muted">建立可直接使用账号和密码登录的教师或学生账号。系统中的账号标识使用 local: 前缀。</p><div className="form-grid"><label>登录账号<input autoFocus required maxLength={80} pattern="[A-Za-z0-9_.@\-]+" autoComplete="off" value={username} onChange={e=>setUsername(e.target.value)}/></label><label>姓名<input required maxLength={200} value={display} onChange={e=>setDisplay(e.target.value)}/></label><label>系统角色<select value={role} onChange={e=>setRole(e.target.value)}><option value="student">学生</option><option value="teacher">教师</option></select></label>{passwordFields}</div><p className="muted">密码至少 12 个字符。请通过安全渠道将初始密码交给用户。</p></>:
    <><div className="user-identity"><UserAvatar name={action.user.display_name} assetId={action.user.avatar_asset_id} size={44}/><span><strong>{accountLabel(action.user)}</strong><small>{roles[action.user.platform_role]??action.user.platform_role}</small></span></div>{identityLoaded?identityList(identities):<p role="status">正在读取登录身份…</p>}
    {action.kind==='identities'?localName&&action.user.platform_role!=='admin'?<><h3>重置本地密码</h3><div className="form-grid"><label>登录账号<select value={localName} onChange={e=>setLocalName(e.target.value)}>{identities.filter(i=>i.identity_source==='local_password').map(i=><option key={i.account_name}>{i.account_name}</option>)}</select></label>{passwordFields}</div></>:<p className="muted">此账号没有可由管理员重置的本地密码。</p>:
    <><p className="muted">上方账号将合并至下方选定的保留账号。原登录身份继续有效，已有教学记录一并转移。保留账号已有头像时保留其头像，否则沿用原账号头像。角色或业务记录冲突，以及已登记多因素认证的账号，均不允许直接合并。</p><div className="inline-form"><label>查找保留账号<input value={query} onChange={e=>setQuery(e.target.value)} placeholder="姓名、账号或学号" onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();void search();}}}/></label><button type="button" className="secondary" disabled={!query.trim()} onClick={()=>void search()}>查找</button></div>
     {searched&&<label>保留账号<select aria-label="保留账号" value={target?.id??''} onChange={e=>void choose(e.target.value)}><option value="">请选择</option>{candidates.map(u=><option key={u.id} value={u.id}>{accountLabel(u)}</option>)}</select></label>}{searched&&!candidates.length&&<Empty>没有找到角色相同的其他账号。</Empty>}{target&&<><div className="user-identity"><UserAvatar name={target.display_name} assetId={target.avatar_asset_id} size={44}/><span><strong>{accountLabel(target)}</strong><small>保留账号</small></span></div>{identityList(targetIdentities)}<label className="checkbox"><input type="checkbox" checked={confirmMerge} onChange={e=>setConfirmMerge(e.target.checked)}/>确认将 {action.user.display_name} 合并至 {target.display_name}，并撤销两个账号的现有会话和接入令牌。</label></>}
    </>}</>}
   </fieldset><ErrorMessage message={error}/><div className="actions workspace-actions"><button type="button" className="secondary" disabled={busy} onClick={onClose}>{action.kind==='identities'?'关闭':'取消'}</button>{(action.kind!=='identities'||localName&&action.user.platform_role!=='admin')&&<button type="submit" disabled={busy||(action.kind==='merge'&&(!target||!confirmMerge||!identityLoaded))}>{busy?'正在处理…':action.kind==='create'?'创建账号':action.kind==='merge'?'确认合并':'重置密码'}</button>}</div>
  </form></div></Modal>;
}
