import {useEffect,useState,type Ref} from 'react';
import {BookOpen} from 'lucide-react';
import {request,type Collection,type Course} from '../lib/api';
import CourseCollectionNavigation from './CourseCollectionNavigation';
import {UserIdentity} from './UserAvatar';
import {Empty,ErrorMessage,Panel} from './ui';

type Props={
 classId:string;collections:readonly Collection[];loaded:boolean;integrated:boolean;overviewRef?:Ref<HTMLDivElement>;
 onIntegratedChange:(value:boolean)=>void;onOpen:(collection:Collection,item?:Course)=>void;
};

const collectionOwnership=(collection:Collection)=>collection.exclusive_class_id?'课程专属 · 随教学班回收':'共享集合';

function MergedCourseIndex({classId,collection,onOpen}:Pick<Props,'classId'|'onOpen'>&{collection:Collection}){
 const [items,setItems]=useState<Course[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[revision,retry]=useState(0);
 useEffect(()=>{
  let current=true;const controller=new AbortController();
  setItems([]);setLoading(true);setError('');
  void request<{items:Course[]}>(`/collections/${collection.id}/items?class_id=${classId}`,'GET',undefined,controller.signal)
   .then(response=>{if(current)setItems(response.items);})
   .catch(error=>{if(current)setError((error as Error).message);})
   .finally(()=>{if(current)setLoading(false);});
  return()=>{current=false;controller.abort();};
 },[classId,collection.id,revision]);
 return <section className="panel" aria-label={collection.name} style={{gridColumn:'1 / -1'}}>
  <div className="section-actions"><div style={{minWidth:0,overflowWrap:'anywhere'}}><h2>{collection.name}</h2>
   <span className="muted">{collectionOwnership(collection)}</span></div><button type="button" className="secondary"
   data-collection-entry={collection.id} aria-label={'进入课程集 '+collection.name} onClick={()=>onOpen(collection)}>进入课程集</button></div>
  {error?<><ErrorMessage message={error}/><button type="button" className="secondary" onClick={()=>retry(n=>n+1)}>重新读取课程章节</button></>:
   <CourseCollectionNavigation kind="course" items={items} loading={loading} onSelect={item=>onOpen(collection,item)} onDirectoryChange={()=>false}/>}
 </section>;
}

export default function ClassroomCollectionOverview({classId,collections,loaded,integrated,overviewRef,onIntegratedChange,onOpen}:Props){
 // Both modes retain the existing collection order and leave resource groups separate.
 const canIntegrate=collections.filter(c=>c.kind==='course').length>1;
 const merge=integrated&&canIntegrate;
 return <>{canIntegrate&&<div className="section-actions">
  <button type="button" className="secondary" aria-pressed={merge} onClick={()=>onIntegratedChange(!merge)}>整合显示课程集</button>
 </div>}
 <div className="grid classroom-grid" aria-label="课程与资料集合" role="region" tabIndex={-1} ref={overviewRef}>{collections.map(collection=>merge&&collection.kind==='course'?
  <MergedCourseIndex key={collection.id} classId={classId} collection={collection} onOpen={onOpen}/>:
  <button type="button" key={collection.id} className="class-card" data-collection-entry={collection.id} onClick={()=>onOpen(collection)}>
   <div className="card-body"><BookOpen color="#2563eb"/><h2>{collection.name}</h2>
    <span className="muted">{collectionOwnership(collection)}</span><p>{collection.description}</p>
    {collection.owner_name&&<UserIdentity className="class-owner" name={collection.owner_name}
     username={collection.owner_username} assetId={collection.owner_avatar_asset_id} size={30} prefix="负责人 · "/>}
    <span className="card-action">{collection.kind==='course'?'进入课程集':'查看资料集'}</span>
   </div>
  </button>)}
  {!loaded?<Panel><p role="status">正在读取课程与资料…</p></Panel>:collections.length===0&&<Panel><Empty>还没有开放的课程或资料。</Empty></Panel>}
 </div></>;
}
