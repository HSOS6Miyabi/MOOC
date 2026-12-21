import {useContext,useEffect,useRef,useState} from 'react';
import {request,type Collection} from '../lib/api';
import {NavigationGuardContext} from '../lib/navigationGuard';
import {Panel,ErrorMessage} from './ui';
function localDate(value:string|null|undefined){if(!value)return '';const date=new Date(value);return Number.isNaN(date.getTime())?'':new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);}
export default function ClassCollectionSettings({classId,collection,onSaved,onUnlinked,onBusyChange}:{classId:string;collection:Collection;onSaved:(value:Collection)=>void;onUnlinked:()=>void;onBusyChange?:(busy:boolean)=>void}){
 const navigation=useContext(NavigationGuardContext),lock=useRef(false),exclusive=!!collection.exclusive_class_id;
 const [open,setOpen]=useState(false),[date,setDate]=useState(()=>localDate(collection.open_at)),[position,setPosition]=useState(String(collection.position??0)),[download,setDownload]=useState(collection.allow_download!==false),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const dirty=date!==localDate(collection.open_at)||position!==String(collection.position??0)||download!==(collection.allow_download!==false);
 useEffect(()=>navigation.register(()=>!lock.current&&(!open||!dirty||window.confirm('集合关联设置尚未保存，是否放弃？'))),[navigation,open,dirty]);
 useEffect(()=>{if(!open){setDate(localDate(collection.open_at));setPosition(String(collection.position??0));setDownload(collection.allow_download!==false);}},[open,collection.open_at,collection.position,collection.allow_download]);
 async function mutate(unlink=false){
  if(lock.current)return;
  if(unlink&&exclusive)return;
  if(unlink&&!window.confirm('确定解除此集合与教学班的关联吗？'))return;
  const order=Number(position);
  if(!unlink&&(!position.trim()||!Number.isInteger(order)||order<-2147483648||order>2147483647)){setError('集合排序必须为有效的整数。');return;}
  lock.current=true;setBusy(true);onBusyChange?.(true);setError('');
  try{
   if(unlink){await request(`/classes/${classId}/collections/${collection.id}`,'DELETE');setOpen(false);onUnlinked();}
   else{const value={...collection,open_at:date?new Date(date).toISOString():null,position:order,allow_download:download};await request(`/classes/${classId}/collections`,'POST',{collection_id:collection.id,open_at:value.open_at,position:order,allow_download:download});setOpen(false);onSaved(value);}
  }catch(e){setError((e as Error).message);}finally{lock.current=false;setBusy(false);onBusyChange?.(false);}
 }
 return <><button className="text-button" disabled={busy} onClick={()=>{if(open&&dirty&&!window.confirm('集合关联设置尚未保存，是否放弃？'))return;setOpen(!open);setError('');}}>教学班关联设置</button>{open&&<Panel title="教学班关联设置"><ErrorMessage message={error}/><form onSubmit={e=>{e.preventDefault();void mutate();}}><div className="form-grid"><label>开放时间（留空立即开放）<input type="datetime-local" disabled={busy} value={date} onChange={e=>setDate(e.target.value)}/></label><label>集合排序<input type="number" required step={1} min={-2147483648} max={2147483647} disabled={busy} value={position} onChange={e=>setPosition(e.target.value)}/></label></div><label className="checkbox"><input type="checkbox" disabled={busy} checked={download} onChange={e=>setDownload(e.target.checked)}/>显示原文件下载入口</label><div className="actions"><button type="submit" disabled={busy}>{busy?'正在处理…':'保存关联设置'}</button>{exclusive?<span className="muted">课程专属集合不能解除关联。</span>:<button type="button" className="secondary" disabled={busy} onClick={()=>void mutate(true)}>解除关联</button>}</div></form></Panel>}</>;
}
