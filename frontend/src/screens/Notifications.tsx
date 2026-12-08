import {UserIdentity} from '../components/UserAvatar';
import {useEffect,useState} from 'react';
import {request,type ApiRequestPath} from '../lib/api';
import {PageHeading,Panel,Empty,ErrorMessage} from '../components/ui';
import {notificationDestination,type WorkspaceDestination} from '../lib/workspaceRoute';

type Message={id:number;title:string;body:string;kind:string;created_at:string;read_at:string|null;class_id:string|null;author?:string|null;author_username?:string|null;author_avatar_asset_id?:string|null};
type Inbox={items:Message[];unread:number;more:boolean};
type LoadedInbox=Inbox&{cursor?:number};
const labels:Record<string,string>={announcement:'公告',assessment:'考核',grade:'成绩',membership:'教学班成员',discussion:'讨论',learning:'学习预警'};

export default function Notifications({onUnreadChange,onOpenClass}:{onUnreadChange:(count:number)=>void;onOpenClass?:(id:string,destination?:WorkspaceDestination)=>void}){
 const [data,setData]=useState<LoadedInbox|null>(null),[unreadOnly,setUnreadOnly]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 async function load(only=unreadOnly,before?:number,signal?:AbortSignal){
  setBusy(true);setError('');
  try{const params=new URLSearchParams();if(only)params.set('unread','true');if(before!==undefined)params.set('before',String(before));const value=await request<Inbox>(('/notifications?'+params) as ApiRequestPath,'GET',undefined,signal);if(!signal?.aborted){setData(old=>{const known=new Set(old?.items.map(item=>item.id));return {...value,items:before!==undefined&&old?[...old.items,...value.items.filter(item=>!known.has(item.id))]:value.items,cursor:value.items.at(-1)?.id??before};});onUnreadChange(value.unread);}}
  catch(e){if(!signal?.aborted)setError((e as Error).message);}finally{if(!signal?.aborted)setBusy(false);}
 }
 useEffect(()=>{const c=new AbortController();void load(unreadOnly,undefined,c.signal);return()=>c.abort();},[unreadOnly]);
 async function mark(id?:number){
  if(!data||busy)return;
  setBusy(true);setError('');
  try{
   const result=await request<{updated?:number}>((id!==undefined?'/notifications/'+id+'/read':'/notifications/read-all') as ApiRequestPath,'POST',{});
   if(id===undefined&&unreadOnly){await load(true);return;}
   const readAt=new Date().toISOString();
   const items=data.items.map(item=>(id===undefined||item.id===id)&&!item.read_at?{...item,read_at:readAt}:item);
   const changed=id===undefined?(result.updated??data.unread):Number(data.items.some(item=>item.id===id&&!item.read_at));
   const unread=Math.max(0,data.unread-changed);
   setData({...data,items:unreadOnly?items.filter(item=>!item.read_at):items,unread});
   onUnreadChange(unread);
   try{
    const count=await request<{unread:number}>('/notifications?count_only=true');
    setData(old=>old?{...old,unread:count.unread,more:unreadOnly?old.more&&count.unread>old.items.length:old.more}:old);
    onUnreadChange(count.unread);
   }catch(e){setError('消息已标为已读，但未能刷新未读数量：'+(e as Error).message);}
  }catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 return <><PageHeading eyebrow="NOTIFICATIONS" title="消息中心" description={data?('未读消息 '+data.unread+' 条'):'查看全站公告及教学活动通知。'}><button className="secondary" disabled={busy} onClick={()=>void load()}>刷新</button><button disabled={busy||!data?.unread} onClick={()=>void mark()}>全部标为已读</button></PageHeading><ErrorMessage message={error}/><Panel><label className="checkbox"><input type="checkbox" checked={unreadOnly} disabled={busy} onChange={e=>{setData(null);setBusy(true);setUnreadOnly(e.target.checked);}}/>仅查看未读消息</label>{!data?.items.length?<Empty>{busy?'正在加载…':data?.more?'当前消息已处理，可继续加载更早的消息。':error?'未能读取消息，请刷新重试。':'暂无消息。'}</Empty>:<div className="notification-list">{data.items.map(item=><article key={item.id} className={'notification-entry'+(item.read_at?'':' unread')}><div className="section-actions"><div><small className="muted">{labels[item.kind]||item.kind} · <time dateTime={item.created_at}>{new Date(item.created_at).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})}</time> · {item.read_at?'已读':'未读'}</small><h3>{item.title}</h3>{item.author&&<UserIdentity className="notification-author" name={item.author} username={item.author_username} assetId={item.author_avatar_asset_id} size={24}/>}</div>{!item.read_at&&<button className="secondary" disabled={busy} onClick={()=>void mark(item.id)}>标为已读</button>}</div><p className="notification-body">{item.body}</p>{item.class_id&&onOpenClass&&<button type="button" className="text-button" disabled={busy} onClick={()=>onOpenClass(item.class_id!,notificationDestination(item.kind))}>查看相关教学班</button>}</article>)}</div>}{data?.more&&<button className="secondary" disabled={busy} onClick={()=>void load(unreadOnly,data.cursor)}>加载更多</button>}</Panel></>;
}
