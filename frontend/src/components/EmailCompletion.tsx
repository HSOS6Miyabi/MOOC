import {useEffect,useState,type FormEvent} from 'react';
import {ApiError,request} from '../lib/api';
import Modal from './Modal';
import {ErrorMessage} from './ui';
import './email-completion.css';

export type ProfileCompletion={eligible:boolean;mode:'off'|'remind'|'required';verification_required:boolean;email_verified:boolean;needs_email:boolean};

type Props={
 email:string;
 verificationRequired:boolean;
 onSaved:()=>void;
 onDismiss?:()=>void;
 onLogout?:()=>Promise<void>;
 editing?:boolean;
 readOnly?:boolean;
};

function validAddress(address:string){
 const parts=address.split('@');
 if(parts.length!==2||address.length>254)return false;
 const [local,host]=parts;
 return local.length>0&&local.length<=64&&/^[a-zA-Z0-9.+_%\-]+$/.test(local)&&!local.startsWith('.')&&!local.endsWith('.')&&!local.includes('..')
  &&host.split('.').every(label=>label.length>0&&label.length<=63&&/^[a-zA-Z0-9\-]+$/.test(label)&&!label.startsWith('-')&&!label.endsWith('-'));
}

export default function EmailCompletion({email,verificationRequired,onSaved,onDismiss,onLogout,editing=false,readOnly=false}:Props){
 const [value,setValue]=useState(email),[code,setCode]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [retryAt,setRetryAt]=useState(0),[remaining,setRemaining]=useState(0);
 const title=editing?'修改电子邮箱':'补全电子邮箱';
 const address=value.trim();
 const validEmail=validAddress(address);
 const disabled=busy||readOnly;
 useEffect(()=>{
  if(!retryAt)return;
  const update=()=>{const seconds=Math.max(0,Math.ceil((retryAt-Date.now())/1000));setRemaining(seconds);if(!seconds)setRetryAt(0);};
  update();
  const timer=window.setInterval(update,1000);
  return()=>window.clearInterval(timer);
 },[retryAt]);
 function startCooldown(){setRemaining(60);setRetryAt(Date.now()+60000);}
 async function sendCode(){
  if(disabled||!validEmail||remaining>0)return;
  setBusy(true);setError('');setNotice('');
  try{
   await request('/me/profile/email','POST',{action:'send',email:address});
   setCode('');startCooldown();setNotice('验证码已发送，10 分钟内有效。');
  }catch(e){
   if(e instanceof ApiError&&e.status===429)startCooldown();
   setError((e as Error).message);
  }finally{setBusy(false);}
 }
 async function save(event:FormEvent){
  event.preventDefault();event.stopPropagation();
  if(disabled||!validEmail||(verificationRequired&&code.length!==8))return;
  setBusy(true);setError('');setNotice('');
  try{
   await request('/me/profile/email','POST',{action:'save',email:address,...(verificationRequired?{code}: {})});
   onSaved();
  }catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 async function logout(){
  if(!onLogout||busy)return;
  setBusy(true);setError('');
  try{await onLogout();}catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 return <Modal title={title} className="email-completion-modal" onDismiss={()=>{if(!busy)onDismiss?.();}}>
  <form className="dialog email-completion-form" onSubmit={save} aria-busy={busy}>
   <h2>{title}</h2>
   <p className="email-completion-description">{verificationRequired?'请输入电子邮箱，并填写收到的验证码。':'请填写用于接收系统通知的电子邮箱。'}</p>
   {!onDismiss&&<p className="email-completion-required">完成邮箱资料后即可继续使用系统。</p>}
   {readOnly&&<p className="notice" role="status">系统维护期间暂时无法保存资料。</p>}
   <label>电子邮箱<input type="email" autoComplete="email" autoFocus required maxLength={254} value={value} disabled={disabled} onChange={e=>{setValue(e.target.value);setCode('');setError('');setNotice('');}}/></label>
   {verificationRequired&&<>
    <div className="email-completion-code">
     <label>邮箱验证码<input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{8}" maxLength={8} value={code} disabled={disabled||!validEmail} onChange={e=>{setCode(e.target.value.replace(/[^0-9]/g,''));setError('');}}/></label>
     <button type="button" className="secondary" disabled={disabled||!validEmail||remaining>0} onClick={()=>void sendCode()}>{remaining>0?`${remaining} 秒后重发`:'发送验证码'}</button>
    </div>
    <p className="email-completion-hint">验证码为 8 位数字，有效期为 10 分钟。</p>
   </>}
   <ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}
   <div className="actions">
    {onDismiss&&<button type="button" className="secondary" disabled={busy} onClick={onDismiss}>{editing?'取消':'稍后填写'}</button>}
    {onLogout&&<button type="button" className="secondary" disabled={busy} onClick={()=>void logout()}>退出登录</button>}
    <button type="submit" disabled={disabled||!validEmail||(verificationRequired&&code.length!==8)}>{busy?'正在处理…':'保存邮箱'}</button>
   </div>
  </form>
 </Modal>;
}
