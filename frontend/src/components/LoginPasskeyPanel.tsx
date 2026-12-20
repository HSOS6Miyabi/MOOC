import {useEffect,useId,useRef,useState} from 'react';
import {ApiError,request} from '../lib/api';
import {activateLoginPasskey,registerLoginPasskey,supportsPasskey} from '../lib/mfa';
import Modal from './Modal';
import {ErrorMessage} from './ui';
import './login-passkey-panel.css';

type Key={id:string;name:string;created_at:string;activated_at:string|null;last_used_at:string|null;current_origin:boolean};
type KeyState={eligible:boolean;can_change:boolean;keys:Key[]};
type Edit={mode:'add'}|{mode:'rename'|'remove';row:Key};
const route='/me/mfa/login-passkeys';
const format=(value:string)=>new Date(value).toLocaleString('zh-CN');

export default function LoginPasskeyPanel(){
 const titleId=useId();
 const [state,setState]=useState<KeyState|null>(null),[loaded,setLoaded]=useState(false);
 const [order,setOrder]=useState<'newest'|'oldest'>('newest');
 const [edit,setEdit]=useState<Edit|null>(null),[name,setName]=useState('');
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[dialogError,setDialogError]=useState(''),[notice,setNotice]=useState('');
 const runRef=useRef<AbortController|null>(null),opener=useRef<HTMLButtonElement|null>(null);
 const addRef=useRef<HTMLButtonElement|null>(null),heading=useRef<HTMLHeadingElement|null>(null);
 useEffect(()=>{
  const controller=new AbortController();
  void request<KeyState>(route,'GET',undefined,controller.signal).then(value=>{if(!controller.signal.aborted)setState(value);}).catch((reason:unknown)=>{
   if(!controller.signal.aborted&&!(reason instanceof ApiError&&(reason.status===403||reason.status===404)))setError('暂时无法读取登录通行密钥。');
  }).finally(()=>{if(!controller.signal.aborted)setLoaded(true);});
  return()=>{controller.abort();runRef.current?.abort();};
 },[]);
 function open(mode:Edit,event:React.MouseEvent<HTMLButtonElement>){opener.current=event.currentTarget;setEdit(mode);setName(mode.mode==='rename'?mode.row.name:'');setDialogError('');setError('');setNotice('');}
 function close(){setEdit(null);setDialogError('');requestAnimationFrame(()=>{const button=opener.current;if(button?.isConnected)button.focus();else (addRef.current??heading.current)?.focus();});}
 async function operate(operation:(signal:AbortSignal)=>Promise<void>,message:string,inDialog=false){
  if(runRef.current)return;
  const controller=new AbortController();runRef.current=controller;
  setBusy(true);setError('');setDialogError('');setNotice('');
  try{
   await operation(controller.signal);
   if(controller.signal.aborted)return;
   if(inDialog)close();
   setNotice(message);
  }catch(reason){
   if(controller.signal.aborted)return;
   const cancelled=reason instanceof DOMException&&(reason.name==='NotAllowedError'||reason.name==='AbortError');
   const label=cancelled?'未完成通行密钥操作。你可以重试。':reason instanceof Error?reason.message:'通行密钥操作未完成。';
   (inDialog?setDialogError:setError)(label);
  }finally{
   // A registration may already have been saved if a later UI operation was
   // cancelled. Re-read instead of guessing its state from client events.
   if(!controller.signal.aborted){
    try{const next=await request<KeyState>(route,'GET',undefined,controller.signal);if(!controller.signal.aborted)setState(next);}
    catch{if(!controller.signal.aborted)setError('暂时无法刷新通行密钥列表，请重新打开个人资料。');}
    if(!controller.signal.aborted)setBusy(false);
   }
   if(runRef.current===controller)runRef.current=null;
  }
 }
 if(!loaded)return null;
 if(!state)return error?<ErrorMessage message={error}/>:null;
 if(!state.eligible&&!state.keys.length)return null;
 const rows=[...state.keys].sort((a,b)=>{
  const left=a.last_used_at?Date.parse(a.last_used_at):null,right=b.last_used_at?Date.parse(b.last_used_at):null;
  if(left===null||right===null)return left===right?0:left===null?1:-1;
  return order==='newest'?right-left:left-right;
 });
 const dialogTitle=edit?.mode==='add'?'添加登录通行密钥':edit?.mode==='rename'?'编辑登录通行密钥名称':'删除登录通行密钥';
 function submit(event:React.FormEvent){
  event.preventDefault();
  if(!edit||!state?.can_change||busy)return;
  if(edit.mode==='add'){
   void operate(signal=>registerLoginPasskey(name.trim(),signal),'已绑定。请在列表中选择「验证并启用」，之后才能用它登录。',true);
  }else if(edit.mode==='rename'){
   if(!name.trim())return;
   void operate(async signal=>{await request(`${route}/${encodeURIComponent(edit.row.id)}`,'PATCH',{name:name.trim()},signal);},'已更新通行密钥名称。',true);
  }else{
   void operate(async signal=>{await request(`${route}/${encodeURIComponent(edit.row.id)}`,'DELETE',undefined,signal);},'已删除该通行密钥。',true);
  }
 }
 return <section className="login-passkey-panel" aria-labelledby={titleId}>
  <h3 id={titleId} ref={heading} tabIndex={-1}>登录通行密钥</h3>
  <p className="muted">可从登录页选择已启用的通行密钥，不必输入账号名。已启用的多因素认证仍照常进行。</p>
  {!state.eligible&&<p className="muted">当前账号不使用通行密钥直接登录。</p>}
  {!state.can_change&&<p className="muted">使用原登录方式重新登录，并完成已启用的多因素认证后，即可更改登录通行密钥。</p>}
  {notice&&<p role="status">{notice}</p>}
  <ErrorMessage message={error}/>
  <div className="login-passkey-actions">
   {state.eligible&&<button ref={addRef} type="button" disabled={!state.can_change||busy||!supportsPasskey()} onClick={e=>open({mode:'add'},e)}>添加登录通行密钥</button>}
   {rows.length>0&&<label>使用顺序<select value={order} onChange={e=>setOrder(e.target.value==='oldest'?'oldest':'newest')}><option value="newest">最近使用在前</option><option value="oldest">最早使用在前</option></select></label>}
  </div>
  {rows.length===0?<p className="muted">尚未添加登录通行密钥。</p>:<ul className="login-passkey-rows">{rows.map(row=><li key={row.id}>
   <div><strong>{row.name}</strong><small>{row.activated_at?(row.last_used_at?'上次使用：'+format(row.last_used_at):'从未用于登录'):'待验证启用'}</small>{!row.current_origin&&<small>这把通行密钥在另一站点地址登记，不能用于当前地址。</small>}</div>
   <div className="login-passkey-actions">
    {!row.activated_at&&row.current_origin&&state.eligible&&<button type="button" disabled={!state.can_change||busy||!supportsPasskey()} aria-label={'验证并启用通行密钥：'+row.name} onClick={()=>void operate(signal=>activateLoginPasskey(row.id,signal),'已启用。现在可以用这把通行密钥登录。')}>验证并启用</button>}
    <button type="button" className="secondary" disabled={!state.can_change||busy} aria-label={'编辑登录通行密钥名称：'+row.name} onClick={e=>open({mode:'rename',row},e)}>编辑名称</button>
    <button type="button" className="secondary" disabled={!state.can_change||busy} aria-label={'删除登录通行密钥：'+row.name} onClick={e=>open({mode:'remove',row},e)}>删除</button>
   </div>
  </li>)}</ul>}
  {edit&&<Modal title={dialogTitle} onDismiss={()=>{if(!busy)close();}}><form className="dialog" onSubmit={submit}>
   <h2>{dialogTitle}</h2>
   {edit.mode==='remove'?<p>删除「{edit.row.name}」后，使用这把通行密钥登录的会话将退出。原有登录方式和多因素认证不受影响。</p>:<label>登录通行密钥名称<input autoFocus value={name} onChange={e=>setName(e.target.value)} placeholder={edit.mode==='add'?'留空时按当前设备命名':undefined} maxLength={100} required={edit.mode==='rename'} disabled={busy}/></label>}
   <ErrorMessage message={dialogError}/>
   <div className="actions"><button type="button" className="secondary" autoFocus={edit.mode==='remove'} onClick={close} disabled={busy}>取消</button><button type="submit" disabled={busy||(edit.mode==='rename'&&!name.trim())}>{busy?'处理中…':edit.mode==='remove'?'确认删除':edit.mode==='add'?'绑定通行密钥':'保存名称'}</button></div>
  </form></Modal>}
 </section>;
}
