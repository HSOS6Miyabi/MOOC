import {useEffect,useRef,useState,type FormEvent} from 'react';
import {Fingerprint,KeyRound,ShieldCheck,Smartphone,Copy,Trash2} from 'lucide-react';
import {request} from '../lib/api';
import {authenticatePasskey,registerPasskey,supportsPasskey,type MfaStatus} from '../lib/mfa';
import {ErrorMessage} from './ui';
import {useNavigationProtection} from '../lib/navigationGuard';
import './mfa-security.css';

type Mode='login'|'stepup'|'manage';
type Method='passkey'|'totp'|'recovery';
type Setup={challenge_id:string;secret:string};
type Props={mode:Mode;onVerified?:()=>void;onChanged?:()=>void;onLogout?:()=>void};
function describe(error:unknown){
 if(error instanceof DOMException&&['NotAllowedError','AbortError'].includes(error.name))return '已取消 Passkey 操作，可以重新尝试。';
 if(error instanceof TypeError)return '无法连接服务器，请重试。';
 return error instanceof Error?error.message:'认证失败，请重试。';
}

export default function MfaSecurity({mode,onVerified,onChanged,onLogout}:Props){
 const [status,setStatus]=useState<MfaStatus|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [method,setMethod]=useState<Method>('passkey'),[code,setCode]=useState(''),[name,setName]=useState(''),[bootstrap,setBootstrap]=useState('');
 const [setup,setSetup]=useState<Setup|null>(null),[codes,setCodes]=useState<string[]>([]),[busy,setBusy]=useState(false);
 const operation=useRef<AbortController|null>(null),mounted=useRef(true);
 useNavigationProtection(mode==='manage'&&(codes.length>0||!!setup),codes.length?'恢复码尚未确认保存，离开后将无法再次查看。是否离开？':'动态验证码尚未登记完成，是否离开？',mode==='manage'&&busy);
 async function load(signal?:AbortSignal){
  const value=await request<MfaStatus>('/me/mfa','GET',undefined,signal);
  if(!mounted.current)return;
  setStatus(value);
  setMethod(old=>{
   if(old==='passkey'&&value.passkey_available&&value.factors.some(f=>f.kind==='passkey')&&supportsPasskey())return old;
   if(old==='totp'&&value.totp_available&&value.factors.some(f=>f.kind==='totp'))return old;
   if(old==='recovery'&&value.recovery_remaining>0)return old;
   return value.passkey_available&&value.factors.some(f=>f.kind==='passkey')&&supportsPasskey()?'passkey':value.totp_available&&value.factors.some(f=>f.kind==='totp')?'totp':'recovery';
  });
 }
 useEffect(()=>{
  mounted.current=true;const controller=new AbortController();
  void load(controller.signal).catch(e=>{if(!controller.signal.aborted&&mounted.current)setError(describe(e));});
  return()=>{mounted.current=false;controller.abort();operation.current?.abort();};
 },[]);
 async function run(fn:(signal:AbortSignal)=>Promise<void>,refresh=true){
  if(operation.current)return;
  const controller=new AbortController();operation.current=controller;setBusy(true);setError('');setNotice('');
  try{await fn(controller.signal);if(refresh&&mounted.current)await load(controller.signal);}
  catch(e){if(!controller.signal.aborted&&mounted.current){setError(describe(e));if(refresh)await load(controller.signal).catch(()=>{});}}
  finally{if(operation.current===controller)operation.current=null;if(mounted.current)setBusy(false);}
 }
 function complete(){
  setCode('');setBootstrap('');setSetup(null);setName('');setNotice('认证成功。');
  if(mode!=='manage')onVerified?.();else onChanged?.();
 }
 async function verify(e?:FormEvent){
  e?.preventDefault();
  if(method!=='passkey'&&!code.trim())return;
  await run(async signal=>{
   if(method==='passkey')await authenticatePasskey(signal);
   else await request(method==='totp'?'/me/mfa/verify/totp':'/me/mfa/verify/recovery','POST',{code:code.trim()},signal);
   complete();
  },mode==='manage');
 }
 async function startTotp(){
  await run(async signal=>{
   const value=await request<Setup>('/me/mfa/totp/start','POST',{name:name.trim()||'动态验证码',enrollment_token:bootstrap.trim()},signal);
   setSetup(value);setBootstrap('');setCode('');
  },false);
 }
 async function finishTotp(e:FormEvent){
  e.preventDefault();if(!setup)return;
  const challenge=setup.challenge_id;
  await run(async signal=>{
   try{await request('/me/mfa/totp/finish','POST',{challenge_id:challenge,code:code.trim()},signal);}
   finally{setSetup(null);setCode('');}
   complete();
  },mode==='manage');
 }
 async function addPasskey(){
  await run(async signal=>{await registerPasskey({name:name.trim()||'Passkey',enrollment_token:bootstrap.trim()},signal);complete();},mode==='manage');
 }
 async function generateRecovery(){
  if(codes.length||operation.current)return;
  if(status?.recovery_remaining&&!window.confirm('重新生成恢复码将使所有旧恢复码失效。是否继续？'))return;
  await run(async signal=>{const data=await request<{codes:string[]}>('/me/mfa/recovery','POST',{},signal);setCodes(data.codes);setNotice('已生成新的恢复码。');});
 }
 async function remove(id:string,name:string){
  if(!window.confirm('确定移除认证方式“'+name+'”？其他会话将退出登录。'))return;
  await run(async signal=>{await request(`/me/mfa/factors/${id}`,'DELETE',undefined,signal);setNotice('已移除认证方式。');onChanged?.();});
 }
 async function copy(value:string){
  try{await navigator.clipboard.writeText(value);setNotice('已复制。');}catch{setError('无法访问剪贴板，请手动复制。');}
 }
 if(!status)return <section className="mfa-content"><p role="status">{error?'无法读取认证状态。':'正在读取账号安全状态…'}</p><ErrorMessage message={error}/>{error&&<button onClick={()=>void run(async signal=>load(signal),false)}>重新加载</button>}{onLogout&&<button className="secondary" onClick={onLogout}>退出登录</button>}</section>;
 const enrolled=status.factors.length>0;
 const canManage=mode==='manage'&&enrolled&&status.fresh;
 const needsVerification=enrolled&&!canManage;
 const expired=!status.verified&&!status.primary_recent;
 const hasPasskey=status.factors.some(f=>f.kind==='passkey');
 const hasTotp=status.factors.some(f=>f.kind==='totp');
 const availablePasskey=status.passkey_available&&supportsPasskey();
 const insecure=location.protocol==='http:'&&!/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(location.hostname);
 const missingKey=status.admin_enrollment_token_required&&!bootstrap.trim();
 const canRegister=status.enrollment_configured&&(enrolled?status.fresh:status.primary_recent);
 const nameLabel='认证方式名称（可选）';
 return <section className="mfa-content" aria-label="多因素认证">
  {mode!=='manage'&&<div className="mfa-heading"><ShieldCheck size={30} aria-hidden="true"/><div><h2>{mode==='login'?(enrolled?'验证身份':'设置多因素认证'):'确认管理操作'}</h2><p className="muted">{mode==='login'?'完成验证后即可进入教学平台。':'此操作需要最近 10 分钟内完成的身份验证。'}</p></div></div>}
  {mode==='manage'&&<div className="mfa-status"><ShieldCheck size={22} aria-hidden="true"/><div><strong>{enrolled?'已启用多因素认证':'尚未登记认证方式'}</strong><p className="muted">{status.required?'当前账号必须完成多因素认证。':'可登记 Passkey 或动态验证码以保护账号。'}</p></div></div>}
  <ErrorMessage message={error}/>{notice&&<p role="status" className="notice">{notice}</p>}
  {expired?<div className="mfa-block"><p>登录验证已过期，请退出并重新登录后继续。</p>{onLogout&&<button onClick={onLogout}>重新登录</button>}</div>:
  needsVerification?<form className="mfa-block" onSubmit={verify}>
   <h3>选择验证方式</h3>
   <div className="mfa-methods" role="group" aria-label="验证方式">
    {hasPasskey&&<button type="button" className={method==='passkey'?'':'secondary'} aria-pressed={method==='passkey'} disabled={busy||!availablePasskey} onClick={()=>{setMethod('passkey');setCode('');}}><Fingerprint size={18}/>Passkey</button>}
    {hasTotp&&<button type="button" className={method==='totp'?'':'secondary'} aria-pressed={method==='totp'} disabled={busy||!status.totp_available} onClick={()=>{setMethod('totp');setCode('');}}><Smartphone size={18}/>动态验证码</button>}
    {status.recovery_remaining>0&&<button type="button" className={method==='recovery'?'':'secondary'} aria-pressed={method==='recovery'} disabled={busy} onClick={()=>{setMethod('recovery');setCode('');}}><KeyRound size={18}/>恢复码</button>}
   </div>
   {method==='passkey'?<p className="muted">使用设备上的生物识别、PIN 或安全密钥完成验证。</p>:<label>{method==='totp'?'6 位动态验证码':'一次性恢复码'}<input type={method==='recovery'?'password':'text'} inputMode={method==='totp'?'numeric':'text'} autoComplete="one-time-code" value={code} onChange={e=>setCode(e.target.value)} required maxLength={method==='totp'?6:22} pattern={method==='totp'?'[0-9]{6}':undefined}/></label>}
   <button type="submit" disabled={busy||(method==='passkey'?!availablePasskey:method==='totp'?!hasTotp||!status.totp_available:status.recovery_remaining===0)} aria-busy={busy}>{busy?'正在验证…':method==='passkey'?'使用 Passkey 验证':'确认验证'}</button>
  </form>:<div className="mfa-block">
   <h3>{enrolled?'添加认证方式':'登记认证方式'}</h3>
   {!status.enrollment_configured?<p className="error" role="alert">请联系部署管理员配置并提供独立的 MFA 登记密钥。</p>:!canRegister?<p className="muted">请重新登录或验证已有认证方式后再添加。</p>:setup?<form onSubmit={finishTotp} className="mfa-block">
    <p>打开身份验证器应用，手动添加基于时间的验证码，将下方密钥输入应用。此密钥仅在登记期间显示。</p>
    <label>身份验证器密钥<input value={setup.secret} readOnly autoComplete="off" spellCheck={false} onFocus={e=>e.target.select()}/></label><button type="button" className="secondary" onClick={()=>void copy(setup.secret)}><Copy size={16}/>复制密钥</button>
    <label>6 位动态验证码<input value={code} onChange={e=>setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{6}" maxLength={6}/></label>
    <div className="mfa-methods"><button type="submit" disabled={busy}>{busy?'正在验证…':'确认登记'}</button><button type="button" className="secondary" disabled={busy} onClick={()=>{setSetup(null);setCode('');}}>取消</button></div>
   </form>:<>
    {insecure?<p role="alert" className="error">当前使用 HTTP，无法登记认证方式。请通过平台的 HTTPS 地址重新登录。若没有 HTTPS 地址，请联系部署管理员开通。</p>:<>
    {!availablePasskey&&<p className="muted">当前浏览器或站点地址不支持 Passkey。请使用支持 Passkey 的浏览器和站点域名。</p>}
    {!hasTotp&&!status.totp_available&&<p className="muted">动态验证码暂不可用。请联系部署管理员检查站点地址和动态验证码配置。</p>}
    {(availablePasskey||(!hasTotp&&status.totp_available))&&<>
    {status.admin_enrollment_token_required&&<><p className="muted">请填写部署管理员提供的独立登记密钥。使用本地配置文件时，只复制 MFA_ADMIN_ENROLLMENT_TOKEN 等号右侧的值。</p><label>管理员 MFA 登记密钥（必填）<input type="password" required autoComplete="off" value={bootstrap} onChange={e=>{setBootstrap(e.target.value);setError('');}} placeholder="请勿填写登录密码"/></label></>}
    <label>{nameLabel}<input value={name} maxLength={100} onChange={e=>setName(e.target.value)} placeholder="例如：工作电脑或手机"/></label>
    {status.admin_enrollment_token_required&&<p role="status" className="muted">{missingKey?'请先填写上方的 MFA 登记密钥，才能点击下方按钮。':'请选择一种认证方式继续。'}</p>}
    <div className="mfa-methods"><button disabled={busy||!availablePasskey||missingKey} onClick={()=>void addPasskey()}><Fingerprint size={18}/>添加 Passkey</button>
    {!hasTotp&&<button className="secondary" disabled={busy||!status.totp_available||missingKey} onClick={()=>void startTotp()}><Smartphone size={18}/>添加动态验证码</button>}</div>
    </>}
    </>}
    {busy&&<p role="status" className="muted">正在处理认证请求…</p>}
   </>}
  </div>}
  {mode==='manage'&&enrolled&&<div className="mfa-block"><h3>已登记的认证方式</h3><div className="mfa-factor-list">{status.factors.map(f=><div key={f.id} className="mfa-factor"><span className="mfa-factor-icon">{f.kind==='passkey'?<Fingerprint size={21}/>:<Smartphone size={21}/>}</span><div><strong>{f.name}</strong><p className="muted">{f.kind==='passkey'?'Passkey':'动态验证码'} · 登记于 {new Date(f.created_at).toLocaleDateString('zh-CN')}</p></div><button type="button" className="secondary" aria-label={'移除 '+f.name} disabled={!canManage||busy||status.factors.length<=1} onClick={()=>void remove(f.id,f.name)}><Trash2 size={16}/>移除</button></div>)}</div>{status.factors.length===1&&<p className="muted">建议登记备用认证方式。至少保留一种有效的认证方式。</p>}</div>}
  {mode==='manage'&&enrolled&&<div className="mfa-block"><h3>一次性恢复码</h3><p className="muted">认证设备无法使用时，可使用恢复码进行验证。剩余 {status.recovery_remaining} 个。</p><button disabled={!canManage||busy||codes.length>0} className="secondary" onClick={()=>void generateRecovery()}><KeyRound size={16}/>{status.recovery_remaining?'重新生成恢复码':'生成恢复码'}</button>{codes.length>0&&<div className="mfa-recovery"><strong>请立即将恢复码保存在安全的位置，离开页面后无法再次查看。</strong><div className="mfa-code-grid">{codes.map(value=><code key={value}>{value}</code>)}</div><div className="mfa-methods"><button type="button" className="secondary" onClick={()=>void copy(codes.join('\n'))}><Copy size={16}/>复制全部</button><button type="button" onClick={()=>setCodes([])}>已保存</button></div></div>}</div>}
  {onLogout&&!expired&&<button className="secondary mfa-logout" disabled={busy} onClick={onLogout}>退出登录</button>}
 </section>;
}
