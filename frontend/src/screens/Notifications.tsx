import UserAvatar from '../components/UserAvatar';
import {useEffect,useState} from 'react';
import {request,type ApiRequestPath} from '../lib/api';
import {PageHeading,Panel,Empty,ErrorMessage} from '../components/ui';

type Message={id:number;title:string;body:string;kind:string;created_at:string;read_at:string|null;class_id:string|null;author?:string|null;author_avatar_asset_id?:string|null};
type Inbox={items:Message[];unread:number;more:boolean};
const labels:Record<string,string>={announcement:'公告',assessment:'考核',grade:'成绩',membership:'教学班成员',discussion:'讨论',learning:'学习预警'};

export default function Notifications({onUnreadChange}:{onUnreadChange:(count:number)=>void}){
 const [data,setData]=useState<Inbox|null>(null),[unreadOnly,setUnreadOnly]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 async function load(only=unreadOnly,before?:number,signal?:AbortSignal){
  setBusy(true);setError('');
  try{const params=new URLSearchParams();if(only)params.set('unread','true');if(before)params.set('before',String(before));const value=await request<Inbox>(('/notifications?'+params) as ApiRequestPath,'GET',undefined,signal);if(!signal?.aborted){setData(old=>before&&old?{...value,items:[...old.items,...value.items]}:value);onUnreadChange(value.unread);}}
  catch(e){if(!signal?.aborted)setError((e as Error).message);}finally{if(!signal?.aborted)setBusy(false);}
 }
 useEffect(()=>{const c=new AbortController();void load(unreadOnly,undefined,c.signal);return()=>c.abort();},[unreadOnly]);
 async function mark(id?:number){
  setBusy(true);setError('');
  try{await request((id?'/notifications/'+id+'/read':'/notifications/read-all') as ApiRequestPath,'POST',{});await load();}
  catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 return <><PageHeading eyebrow="NOTIFICATIONS" title="消息中心" description={data?('未读消息 '+data.unread+' 条'):'查看全站公告及教学活动通知。'}><button className="secondary" disabled={busy} onClick={()=>void load()}>刷新</button><button disabled={busy||!data?.unread} onClick={()=>void mark()}>全部标为已读</button></PageHeading><ErrorMessage message={error}/><Panel><label className="checkbox"><input type="checkbox" checked={unreadOnly} disabled={busy} onChange={e=>setUnreadOnly(e.target.checked)}/>仅查看未读消息</label>{!data?.items.length?<Empty>{busy?'正在加载…':'暂无消息。'}</Empty>:<div className="notification-list">{data.items.map(item=><article key={item.id} className={'notification-entry'+(item.read_at?'':' unread')}><div className="section-actions"><div><small className="muted">{labels[item.kind]||item.kind} · {new Date(item.created_at).toLocaleString()} · {item.read_at?'已读':'未读'}</small><h3>{item.title}</h3>{item.author&&<span className="user-identity notification-author"><UserAvatar name={item.author} assetId={item.author_avatar_asset_id} size={24}/><span>{item.author}</span></span>}</div>{!item.read_at&&<button className="secondary" disabled={busy} onClick={()=>void mark(item.id)}>标为已读</button>}</div><p className="notification-body">{item.body}</p></article>)}</div>}{data?.more&&<button className="secondary" disabled={busy} onClick={()=>void load(unreadOnly,data.items.at(-1)?.id)}>加载更多</button>}</Panel></>;
}
