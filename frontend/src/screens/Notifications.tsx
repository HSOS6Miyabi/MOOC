import {UserIdentity} from '../components/UserAvatar';
import {useEffect,useRef,useState} from 'react';
import {request,type ApiRequestPath} from '../lib/api';
import {PageHeading,Panel,Empty,ErrorMessage} from '../components/ui';
import {notificationDestination,type WorkspaceDestination} from '../lib/workspaceRoute';

type Message={id:number;title:string;body:string;kind:string;created_at:string;read_at:string|null;class_id:string|null;assessment_id?:string|null;attempt_id?:string|null;author?:string|null;author_username?:string|null;author_avatar_asset_id?:string|null};
type Inbox={items:Message[];unread:number;more:boolean};
type LoadedInbox=Inbox&{cursor?:number};
const labels:Record<string,string>={announcement:'公告',assessment:'考核',grade:'成绩',membership:'教学班成员',discussion:'讨论',learning:'学习预警'};

export default function Notifications({revision,onUnreadChange,onOpenClass}:{revision:number;onUnreadChange:(count?:number)=>void;onOpenClass?:(id:string,destination?:WorkspaceDestination)=>void}){
 const [data,setData]=useState<LoadedInbox|null>(null),[unreadOnly,setUnreadOnly]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const viewSignal=useRef<AbortSignal|null>(null);
 async function load(only=unreadOnly,before?:number){
  const signal=viewSignal.current;
  if(!signal||signal.aborted)return;
  setBusy(true);setError('');
  try{
   const params=new URLSearchParams();
   if(only)params.set('unread','true');
   if(before!==undefined)params.set('before',String(before));
   const value=await request<Inbox>(('/notifications?'+params) as ApiRequestPath,'GET',undefined,signal);
   if(signal.aborted)return;
   setData(old=>{
    const cursor=value.items.at(-1)?.id??before;
    if(before===undefined||!old)return {...value,cursor};
    const known=new Set(old.items.map(item=>item.id));
    return {...value,cursor,items:[...old.items,...value.items.filter(item=>!known.has(item.id))]};
   });
   onUnreadChange(value.unread);
  }catch(e){if(!signal.aborted)setError((e as Error).message);}
  finally{if(!signal.aborted)setBusy(false);}
 }
 useEffect(()=>{
  const controller=new AbortController();
  viewSignal.current=controller.signal;
  void load(unreadOnly);
  return()=>controller.abort();
 },[unreadOnly,revision]);
 async function mark(id?:number){
  const signal=viewSignal.current;
  if(!data||busy||!signal||signal.aborted)return;
  setBusy(true);setError('');
  let committed=false;
  try{
   await request((id!==undefined?'/notifications/'+id+'/read':'/notifications/read-all') as ApiRequestPath,'POST',{});
   committed=true;
   if(signal.aborted)return;
   const readAt=new Date().toISOString();
   const items=data.items.map(item=>(id===undefined||item.id===id)&&!item.read_at?{...item,read_at:readAt}:item);
   const unread=id===undefined?0:Math.max(0,data.unread-Number(data.items.some(item=>item.id===id&&!item.read_at)));
   if(id===undefined&&unreadOnly){
    setData({items:[],more:false,unread});
    onUnreadChange(unread);
    await load(true);
    return;
   }
   setData({...data,items:unreadOnly?items.filter(item=>!item.read_at):items,unread});
   onUnreadChange(unread);
   const count=await request<{unread:number}>('/notifications?count_only=true','GET',undefined,signal);
   if(signal.aborted)return;
   setData(old=>old?{...old,unread:count.unread}:old);
   onUnreadChange(count.unread);
  }catch(e){
   if(!signal.aborted)setError((committed?'消息已标为已读，但未能刷新未读数量：':'')+(e as Error).message);
  }finally{
   if(!signal.aborted)setBusy(false);
   else if(committed)onUnreadChange();
  }
 }
 return <><PageHeading eyebrow="NOTIFICATIONS" title="消息中心" description={data?('未读消息 '+data.unread+' 条'):'查看全站公告及教学活动通知。'}><button className="secondary" disabled={busy} onClick={()=>void load()}>刷新</button><button disabled={busy||!data?.unread} onClick={()=>void mark()}>全部标为已读</button></PageHeading><ErrorMessage message={error}/><Panel><label className="checkbox"><input type="checkbox" checked={unreadOnly} disabled={busy} onChange={e=>{setData(null);setBusy(true);setUnreadOnly(e.target.checked);}}/>仅查看未读消息</label>{!data?.items.length?<Empty>{busy?'正在加载…':data?.more?'当前消息已处理，可继续加载更早的消息。':error?'未能读取消息，请刷新重试。':'暂无消息。'}</Empty>:<div className="notification-list">{data.items.map(item=><article key={item.id} className={'notification-entry'+(item.read_at?'':' unread')}><div className="section-actions"><div><small className="muted">{labels[item.kind]||item.kind} · <time dateTime={item.created_at}>{new Date(item.created_at).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})}</time> · {item.read_at?'已读':'未读'}</small><h3>{item.title}</h3>{item.author&&<UserIdentity className="notification-author" name={item.author} username={item.author_username} assetId={item.author_avatar_asset_id} size={24}/>}</div>{!item.read_at&&<button className="secondary" disabled={busy} onClick={()=>void mark(item.id)}>标为已读</button>}</div><p className="notification-body">{item.body}</p>{item.class_id&&onOpenClass&&<button type="button" className="text-button" disabled={busy} onClick={()=>onOpenClass(item.class_id!,notificationDestination(item.kind,item.assessment_id,item.attempt_id))}>{item.attempt_id?'查看作答':item.assessment_id?'查看相关考核':'查看相关教学班'}</button>}</article>)}</div>}{data?.more&&<button className="secondary" disabled={busy} onClick={()=>void load(unreadOnly,data.cursor)}>加载更多</button>}</Panel></>;
}
