import {useState} from 'react';
import {request,type Course} from '../lib/api';
import {ErrorMessage} from './ui';
export default function RevisionHistory({collectionId,item,onRestore}:{collectionId:string;item:Course;onRestore:(value:Course)=>void}){
 const [open,setOpen]=useState(false),[items,setItems]=useState<any[]>([]),[error,setError]=useState('');
 return <div><button className="text-button" onClick={async()=>{setOpen(!open);if(!open){try{setItems((await request(`/collections/${collectionId}/items/${item.id}/revisions`)).items);}catch(e){setError((e as Error).message);}}}}>修订历史</button>{open&&<div className="revision-history"><ErrorMessage message={error}/>{items.map(revision=><details key={revision.revision}><summary>修订 {revision.revision}{revision.revision===item.content_revision?' · 当前版本':''}</summary><pre>{revision.body_markdown||'此版本主要内容为视频或文档。'}</pre><button className="secondary" onClick={()=>onRestore({...item,...revision.snapshot,id:item.id,asset_id:revision.asset_id,body_markdown:revision.body_markdown,deleted:false})}>在编辑器中恢复此版本</button></details>)}</div>}</div>;
}
