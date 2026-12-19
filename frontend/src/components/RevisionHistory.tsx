import {useEffect,useState} from 'react';
import {request,type Course} from '../lib/api';
import Modal from './Modal';
import {ErrorMessage,Empty} from './ui';

type Revision={revision:number;asset_id:string|null;body_markdown:string;snapshot:Partial<Course>};

export default function RevisionHistory({collectionId,item,onRestore,disabled=false}:{collectionId:string;item:Course;onRestore:(value:Course)=>boolean;disabled?:boolean}){
 const [open,setOpen]=useState(false),[items,setItems]=useState<Revision[]|null>(null),[error,setError]=useState(''),[restoreError,setRestoreError]=useState(''),[retry,setRetry]=useState(0);
 useEffect(()=>{
  if(!open)return;
  const controller=new AbortController();
  setItems(null);setError('');setRestoreError('');
  void request<{items:Revision[]}>(`/collections/${collectionId}/items/${item.id}/revisions`,'GET',undefined,controller.signal).then(value=>{if(!controller.signal.aborted)setItems(value.items);}).catch(e=>{if(!controller.signal.aborted)setError((e as Error).message);});
  return()=>controller.abort();
 },[open,collectionId,item.id,item.content_revision,retry]);
 function restore(revision:Revision){
  setRestoreError('');
  try{if(onRestore({...item,...revision.snapshot,id:item.id,revision:item.revision,content_revision:item.content_revision,blocks:revision.snapshot.blocks,asset_id:revision.asset_id,body_markdown:revision.body_markdown,deleted:false}))setOpen(false);}catch(e){setRestoreError((e as Error).message);}
 }
 return <><button type="button" className="text-button" disabled={disabled} aria-haspopup="dialog" onClick={()=>{setItems(null);setError('');setRestoreError('');setOpen(true);}}>修订历史</button>{open&&<Modal title="修订历史" className="revision-modal" onDismiss={()=>setOpen(false)}><div className="dialog"><h2>修订历史</h2><p className="muted revision-title">{item.title}</p><div className="revision-history"><ErrorMessage message={error}/><ErrorMessage message={restoreError}/>{error?<button type="button" className="secondary" onClick={()=>{setError('');setRetry(value=>value+1);}}>重新加载</button>:items===null?<p className="muted" role="status">正在读取修订历史…</p>:items.length===0?<Empty>暂无修订记录。</Empty>:items.map(revision=><details key={revision.revision}><summary>修订 {revision.revision}{revision.revision===item.content_revision?' · 当前版本':''}</summary><pre>{Array.isArray(revision.snapshot.blocks)?(revision.body_markdown||revision.snapshot.blocks.length+' 个内容块'):revision.body_markdown||'此版本主要内容为视频或文档。'}</pre><button type="button" className="secondary" onClick={()=>restore(revision)}>在编辑器中恢复此版本</button></details>)}</div><div className="actions"><button type="button" className="secondary" onClick={()=>setOpen(false)}>关闭</button></div></div></Modal>}</>;
}
