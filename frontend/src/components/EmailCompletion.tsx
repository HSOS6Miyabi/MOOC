import {useEffect,useState,type FormEvent} from 'react';
import {ApiError,request} from '../lib/api';
import Modal from './Modal';
import {ErrorMessage} from './ui';
import './email-completion.css';

export type ProfileCompletion={eligible:boolean;mode:'off'|'remind'|'required';verification_required:boolean;email_verified:boolean;needs_email:boolean};

export type ProfileEmailProof={token:string;email:string};

type Props={
 proof?:ProfileEmailProof|null;
 onDiscardProof?:()=>void;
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

export default function EmailCompletion({email,verificationRequired,onSaved,onDismiss,onLogout,editing=false,readOnly=false,proof,onDiscardProof}:Props){
 const [value,setValue]=useState(email),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [retryAt,setRetryAt]=useState(0),[remaining,setRemaining]=useState(0);
 const title=editing?'修改电子邮箱':'补全电子邮箱';
 const address=(proof?.email??value).trim();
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
 async function sendLink(){
  if(disabled||!validEmail||remaining>0)return;
  setBusy(true);setError('');setNotice('');
  try{
   await request('/me/profile/email','POST',{action:'send',email:address});
   startCooldown();setNotice('验证链接已发送，24 小时内有效。请打开邮件中的链接并确认。');
  }catch(e){
   if(e instanceof ApiError&&e.status===429)startCooldown();
   setError((e as Error).message);
  }finally{setBusy(false);}
 }
 async function save(event:FormEvent){
  event.preventDefault();event.stopPropagation();
  if(disabled||!validEmail||(verificationRequired&&!proof))return;
  setBusy(true);setError('');setNotice('');
  try{
   await request('/me/profile/email','POST',{action:'save',email:address,...(verificationRequired&&proof?{token:proof.token}: {})});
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
   <p className="email-completion-description">{verificationRequired?(proof?'请确认下面的邮箱地址。':'请输入电子邮箱，并打开收到的验证链接。'):'请填写用于接收系统通知的电子邮箱。'}</p>
   {!onDismiss&&<p className="email-completion-required">完成邮箱资料后即可继续使用系统。</p>}
   {readOnly&&<p className="notice" role="status">系统维护期间暂时无法保存资料。</p>}
   <label>电子邮箱<input type="email" autoComplete="email" autoFocus required maxLength={254} value={proof?.email??value} disabled={disabled} readOnly={!!proof} onChange={e=>{setValue(e.target.value);setError('');setNotice('');}}/></label>
   {verificationRequired&&<>
    <div className="email-completion-code">
     {!proof&&<button type="button" className="secondary" disabled={disabled||!validEmail||remaining>0} onClick={()=>void sendLink()}>{remaining>0?String(remaining)+' 秒后重发':'发送验证链接'}</button>}
     {proof&&onDiscardProof&&<button type="button" className="secondary" disabled={busy} onClick={onDiscardProof}>返回重新发送</button>}
    </div>
    {!proof&&<p className="email-completion-hint">验证链接有效期为 24 小时，需要使用此账号登录确认。</p>}
   </>}
   <ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}
   <div className="actions">
    {onDismiss&&<button type="button" className="secondary" disabled={busy} onClick={onDismiss}>{editing?'取消':'稍后填写'}</button>}
    {onLogout&&<button type="button" className="secondary" disabled={busy} onClick={()=>void logout()}>退出登录</button>}
    <button type="submit" disabled={disabled||!validEmail||(verificationRequired&&!proof)}>{busy?'正在处理…':proof?'确认验证':'保存邮箱'}</button>
   </div>
  </form>
 </Modal>;
}
