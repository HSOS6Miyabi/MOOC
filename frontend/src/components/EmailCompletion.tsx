import {useState,type FormEvent} from 'react';
import {request} from '../lib/api';
import Modal from './Modal';
import {ErrorMessage} from './ui';

export type ProfileCompletion={eligible:boolean;mode:'off'|'remind'|'required';verification_required:boolean;email_verified:boolean;needs_email:boolean};

export default function EmailCompletion({email,verificationRequired,onSaved,onDismiss,onLogout,editing=false}:{email:string;verificationRequired:boolean;onSaved:()=>void;onDismiss?:()=>void;onLogout?:()=>void;editing?:boolean}){
 const [value,setValue]=useState(email),[code,setCode]=useState(''),[sentTo,setSentTo]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const title=editing?'修改电子邮箱':'补全电子邮箱';
 const validEmail=value.trim()!==''&&/^[^\s@]+@[^\s@]+$/.test(value.trim());
 async function sendCode(){
  if(busy||!validEmail)return;
  setBusy(true);setError('');setNotice('');
  try{await request('/me/profile/email','POST',{action:'send',email:value.trim()});setSentTo(value.trim());setCode('');setNotice('验证码已发送，10 分钟内有效。');}
  catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 async function save(event:FormEvent){
  event.preventDefault();event.stopPropagation();if(busy||!validEmail)return;
  setBusy(true);setError('');setNotice('');
  try{await request('/me/profile/email','POST',{action:'save',email:value.trim(),...(verificationRequired?{code}: {})});onSaved();}
  catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 return <Modal title={title} onDismiss={()=>{if(!busy)onDismiss?.();}}><form className="dialog" onSubmit={save}>
  <h2>{title}</h2>
  <p className="muted">{verificationRequired?'请输入电子邮箱并完成验证码验证。':'请填写用于接收系统通知的电子邮箱。'}{!onDismiss?'完成后即可继续使用系统。':''}</p>
  <label>电子邮箱<input type="email" autoComplete="email" required maxLength={254} value={value} disabled={busy} onChange={e=>{setValue(e.target.value);setCode('');setSentTo('');setNotice('');}}/></label>
  {verificationRequired&&<><button type="button" className="secondary" disabled={busy||!validEmail} onClick={()=>void sendCode()}>{sentTo===value.trim()?'重新发送验证码':'发送验证码'}</button><label>邮箱验证码<input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{8}" maxLength={8} value={code} disabled={busy||sentTo!==value.trim()} onChange={e=>setCode(e.target.value.replace(/[^0-9]/g,''))}/></label></>}
  <ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}
  <div className="actions">{onDismiss&&<button type="button" className="secondary" disabled={busy} onClick={onDismiss}>{editing?'取消':'稍后填写'}</button>}{onLogout&&<button type="button" className="secondary" disabled={busy} onClick={onLogout}>退出登录</button>}<button type="submit" disabled={busy||!validEmail||(verificationRequired&&(sentTo!==value.trim()||code.length!==8))}>{busy?'正在处理…':'保存邮箱'}</button></div>
 </form></Modal>;
}
