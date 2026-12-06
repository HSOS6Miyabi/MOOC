import {useEffect,useState,type FormEvent} from 'react';
import {request} from '../lib/api';
import {Panel,ErrorMessage} from './ui';

export default function LocalPasswordForm(){
 const [names,setNames]=useState<string[]>([]),[username,setUsername]=useState(''),[current,setCurrent]=useState(''),[password,setPassword]=useState(''),[confirmation,setConfirmation]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{const controller=new AbortController();void request<{items:string[]}>('/me/local-credentials','GET',undefined,controller.signal).then(data=>{if(!controller.signal.aborted){setNames(data.items);setUsername(data.items[0]??'');}}).catch(e=>{if(!controller.signal.aborted)setError(e.message);});return()=>controller.abort();},[]);
 async function save(e:FormEvent){e.preventDefault();setError('');if(password!==confirmation){setError('两次输入的新密码不一致。');return;}setBusy(true);try{await request('/me/local-credentials/password','POST',{username,current_password:current,password});window.location.assign('/');}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 if(!names.length)return error?<ErrorMessage message={error}/>:null;
 return <Panel title="本地账号密码"><p className="muted">修改密码后将撤销现有登录会话，请重新登录。</p><form onSubmit={save}><fieldset disabled={busy} className="settings-fields"><div className="form-grid"><label>登录账号<select value={username} onChange={e=>setUsername(e.target.value)}>{names.map(n=><option key={n}>{n}</option>)}</select></label><label>当前密码<input required type="password" autoComplete="current-password" value={current} onChange={e=>setCurrent(e.target.value)}/></label><label>新密码<input required type="password" minLength={12} maxLength={256} autoComplete="new-password" value={password} onChange={e=>setPassword(e.target.value)}/></label><label>确认新密码<input required type="password" minLength={12} maxLength={256} autoComplete="new-password" value={confirmation} onChange={e=>setConfirmation(e.target.value)}/></label></div></fieldset><ErrorMessage message={error}/><div className="actions"><button disabled={busy} type="submit">{busy?'正在修改…':'修改密码'}</button></div></form></Panel>;
}
