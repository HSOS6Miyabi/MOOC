import {useEffect,useRef,useState} from 'react';
import {request} from '../lib/api';
import {Panel,ErrorMessage} from './ui';
import SettingsNotice from './SettingsNotice';

type Preferences={system:Record<string,boolean>;personal:Record<string,boolean>;effective:Record<string,boolean>;smtp_enabled:boolean};
const categories=[
 ['announcement','学校公告'],['membership','入班与成员资格'],['assessment','作业与考试发布'],['grade','成绩更新'],['discussion','讨论回复'],['learning','学情辅导']
] as const;

export default function EmailPreferences({admin=false,onBusyChange}:{admin?:boolean;onBusyChange?:(busy:boolean)=>void}){
 const path=admin?'/admin/email-preferences':'/me/email-preferences';
 const [value,setValue]=useState<Preferences|null>(null),[busy,setBusy]=useState(false),[pending,setPending]=useState<{key:string;checked:boolean}|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[reload,setReload]=useState(0);
 const lock=useRef(false);
 useEffect(()=>{const controller=new AbortController();setValue(null);setError('');void request<Preferences>(path,'GET',undefined,controller.signal).then(next=>{if(!controller.signal.aborted)setValue(next);}).catch(e=>{if(!controller.signal.aborted)setError(e.message);});return()=>controller.abort();},[path,reload]);
 async function change(key:string,checked:boolean){
  if(lock.current)return;
  lock.current=true;onBusyChange?.(true);setPending({key,checked});setBusy(true);setError('');setNotice('');
  try{setValue(await request<Preferences>(path,'PATCH',{[key]:checked}));setNotice('邮件通知设置已保存。');}
  catch(e){setError((e as Error).message);}finally{lock.current=false;setPending(null);setBusy(false);onBusyChange?.(false);}
 }
 return <Panel title={admin?'全站邮件通知类型':'邮件通知偏好'}><p className="muted">{admin?'停用后，全站均不再发送该类邮件。':'选择希望接收的邮件类型，修改立即生效。学校停用的通知类型暂不可投递。'} 站内消息不受邮件订阅设置影响。</p><ErrorMessage message={error}/>{busy?<p role="status" className="muted">正在保存邮件通知设置…</p>:<SettingsNotice message={notice}/>}{value?<><p className="muted">{value.smtp_enabled?'SMTP 邮件服务已启用。':'SMTP 邮件服务尚未启用，订阅设置仍会保存。'}</p><fieldset disabled={busy} className="settings-fields"><div className="check-grid">{categories.map(([key,label])=><label key={key} className="checkbox"><input type="checkbox" checked={pending?.key===key?pending.checked:(admin?value.system:value.personal)[key]} onChange={e=>void change(key,e.target.checked)}/><span>{label}{!admin&&!value.system[key]&&<small className="muted">（学校已停用）</small>}</span></label>)}</div></fieldset></>:error?<button type="button" className="secondary" onClick={()=>setReload(n=>n+1)}>重新加载</button>:<p role="status">正在加载邮件通知设置…</p>}</Panel>;
}
