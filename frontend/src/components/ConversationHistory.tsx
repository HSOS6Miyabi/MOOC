import {useEffect,useRef,useState} from 'react';
import {MessageSquare,Plus,Search,Pencil,Trash2,Check,X,ArrowLeft} from 'lucide-react';
import {request,type ApiRequestPath} from '../lib/api';
import {ErrorMessage} from './ui';

export type ConversationSummary={id:string;title:string;context_title:string;item_id:string|null;assessment_id:string|null;updated_at:string};
export default function ConversationHistory({classId,selected,onSelect,onNew,onBack,onRename,onDelete}:{classId:string;selected:string|null;onSelect:(id:string)=>Promise<void>;onNew:()=>void;onBack:()=>void;onRename:(id:string,title:string)=>void;onDelete:(id:string)=>void}){
 const [items,setItems]=useState<ConversationSummary[]>([]),[query,setQuery]=useState(''),[applied,setApplied]=useState(''),[offset,setOffset]=useState(0),[more,setMore]=useState(false),[loading,setLoading]=useState(true),[busy,setBusy]=useState(''),[error,setError]=useState(''),[editing,setEditing]=useState(''),[title,setTitle]=useState(''),[version,setVersion]=useState(0),[loadError,setLoadError]=useState('');
 const generation=useRef(0);
 useEffect(()=>{
  const current=++generation.current,controller=new AbortController();
  setLoading(true);setError('');setLoadError('');
  void request<{items:ConversationSummary[];has_more:boolean}>(('/assistant/conversations?class_id='+encodeURIComponent(classId)+'&q='+encodeURIComponent(applied)+'&offset='+offset) as ApiRequestPath,'GET',undefined,controller.signal).then(value=>{
   if(current!==generation.current)return;
   setItems(value.items);setMore(value.has_more);
   if(offset>0&&value.items.length===0)setOffset(Math.max(0,offset-30));
  }).catch(e=>{if(e.name!=='AbortError'&&current===generation.current)setLoadError(e.message);}).finally(()=>{if(current===generation.current)setLoading(false);});
  return()=>{generation.current++;controller.abort();};
 },[classId,applied,offset,version]);
 async function select(id:string){
  setBusy(id);setError('');
  try{await onSelect(id);}catch(e){setError((e as Error).message);}finally{setBusy('');}
 }
 async function rename(id:string){
  if(!title.trim()||busy)return;
  setBusy(id);setError('');
  try{const value=await request<{title:string}>(('/assistant/conversations/'+id) as ApiRequestPath,'PATCH',{title:title.trim()});onRename(id,value.title);setEditing('');setVersion(v=>v+1);}
  catch(e){setError((e as Error).message);}finally{setBusy('');}
 }
 async function remove(id:string){
  if(busy||!window.confirm('确定将此会话移入回收站？在自动清理前可以恢复会话及其消息。'))return;
  setBusy(id);setError('');
  try{await request(('/assistant/conversations/'+id) as ApiRequestPath,'DELETE');onDelete(id);setEditing('');setVersion(v=>v+1);}
  catch(e){setError((e as Error).message);}finally{setBusy('');}
 }
 return <div className="ai-history" aria-label="历史会话管理">
  <div className="ai-history-toolbar"><button type="button" className="text-button" disabled={!!busy} onClick={onBack}><ArrowLeft size={16}/>返回对话</button><button type="button" onClick={onNew} disabled={!!busy}><Plus size={16}/>新对话</button></div>
  <form className="knowledge-search" onSubmit={e=>{e.preventDefault();setOffset(0);setApplied(query.trim());setVersion(v=>v+1);}}>
   <input aria-label="搜索历史会话" value={query} maxLength={250} onChange={e=>setQuery(e.target.value)} placeholder="搜索标题或消息内容"/>
   <button className="secondary" type="submit" disabled={loading||!!busy} aria-label="检索历史会话"><Search size={16}/></button>
  </form>
  <ErrorMessage message={error}/>
  {loading?<p className="muted" role="status">正在读取历史会话…</p>:loadError?<div><ErrorMessage message={loadError}/><button type="button" className="secondary" onClick={()=>setVersion(v=>v+1)}>重新加载历史会话</button></div>:items.length===0?<div className="ai-history-empty"><MessageSquare size={26}/><strong>{applied?'没有匹配的会话':'还没有历史会话'}</strong><p className="muted">{applied?'尝试其他关键词。':'发送问题后，会话将自动保存到你的账号。'}</p></div>:<div className="ai-history-list">
   {items.map(item=><article className={'ai-history-card'+(selected===item.id?' current':'')} key={item.id}>
    {editing===item.id?<form onSubmit={e=>{e.preventDefault();void rename(item.id);}} className="ai-history-edit">
     <label>会话名称<input aria-label="会话名称" required maxLength={120} value={title} onChange={e=>setTitle(e.target.value)} autoFocus/></label>
     <div className="section-actions"><button type="submit" disabled={!!busy||!title.trim()}><Check size={14}/>保存名称</button><button type="button" className="secondary" onClick={()=>setEditing('')} disabled={!!busy}><X size={14}/>取消</button></div>
    </form>:<>
     <button type="button" className="ai-history-select" disabled={!!busy} onClick={()=>void select(item.id)}><strong>{item.title||'未命名会话'}</strong><span>{item.context_title||'教学班学习辅导'}</span><small>{new Date(item.updated_at).toLocaleString()}{selected===item.id?' · 当前会话':''}</small></button>
     <div className="ai-history-actions"><button type="button" className="secondary" disabled={!!busy} aria-label={'重命名会话 '+(item.title||'未命名会话')} onClick={()=>{setTitle(item.title||'未命名会话');setEditing(item.id);}}><Pencil size={15}/></button><button type="button" className="secondary" disabled={!!busy} aria-label={'删除会话 '+(item.title||'未命名会话')} onClick={()=>void remove(item.id)}><Trash2 size={15}/></button></div>
    </>}
   </article>)}
  </div>}
  {!loadError&&(offset>0||more)&&<div className="knowledge-pagination"><button className="secondary" disabled={!offset||loading||!!busy} onClick={()=>setOffset(v=>Math.max(0,v-30))}>上一页</button><span>第 {Math.floor(offset/30)+1} 页</span><button className="secondary" disabled={!more||loading||!!busy} onClick={()=>setOffset(v=>v+30)}>下一页</button></div>}
 </div>;
}
