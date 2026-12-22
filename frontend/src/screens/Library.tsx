import PlainTextArea from "../components/PlainTextArea";
import {GripVertical} from 'lucide-react';
import {UserIdentity,CurrentAvatarContext} from '../components/UserAvatar';
import {NavigationGuardContext} from '../lib/navigationGuard';
import Modal from '../components/Modal';
import ConfirmationDialog from '../components/ConfirmationDialog';
import {useContext,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {LatestRequest} from '../lib/latestRequest';
import {ArrowLeft,BookOpen,FileText,Plus,Save,Trash2} from 'lucide-react';
import {ApiError,request,type Collection,type Course} from '../lib/api';
import {PageHeading,Panel,ErrorMessage,Empty} from '../components/ui';
import CourseBlocksEditor from '../components/CourseBlocksEditor';
import CollectionSettings from '../components/CollectionSettings';
import RevisionHistory from '../components/RevisionHistory';
import {archivedDraftKey,draftChanged,draftHistory} from '../lib/courseDraft';
import {compileCourseBlocks,courseDraftBlocks,type AuthorCourseBlock} from '../lib/courseBlocks';
import {useCourseDraftAttachments} from '../lib/courseDraftAttachments';
import {registerCodeEditorSave} from '../lib/editorPageShortcuts';
import {EditorDraftSaveHint} from '../components/EditorPreferencesButton';
import './course-author.css';

type AuthorDraft=Omit<Partial<Course>,'blocks'>&{blocks?:AuthorCourseBlock[]|null};
const normalizedDraft=(value:AuthorDraft):AuthorDraft=>{
 const {body_html:_,...draft}=value;
 return {...draft,blocks:courseDraftBlocks(draft)};
};
const initial=():AuthorDraft=>({title:'',description:'',chapter:'',position:0,reading_seconds:60,completion_ratio:0.9,blocks:[]});
function useCourseSaveClearance(editing:boolean){
 const saveRef=useRef<HTMLDivElement>(null);
 useLayoutEffect(()=>{
  const bar=saveRef.current, workspace=bar?.closest<HTMLElement>('.workspace');
  if(!editing||!bar||!workspace)return;
  const desktop=window.matchMedia('(min-width:761px)');
  const bottomProperty='--course-author-ai-bottom',heightProperty='--course-author-ai-max-height';
  let frame=0,appliedBottom='',appliedHeight='';
  const apply=(bottom:string,height:string)=>{
   if(appliedBottom===bottom&&appliedHeight===height)return;
   appliedBottom=bottom;appliedHeight=height;
   if(bottom){workspace.style.setProperty(bottomProperty,bottom);workspace.style.setProperty(heightProperty,height);}
   else{workspace.style.removeProperty(bottomProperty);workspace.style.removeProperty(heightProperty);}
  };
  const update=()=>{
   frame=0;
   if(!desktop.matches){apply('','');return;}
   const bounds=bar.getBoundingClientRect(),viewport=window.innerHeight;
   if(bounds.height===0||bounds.bottom<=0||bounds.top>=viewport){apply('','');return;}
   const edge=24,gap=12,topEdge=12;
   const aboveBottom=Math.max(edge,Math.ceil(viewport-bounds.top+gap));
   const aboveHeight=Math.max(0,viewport-aboveBottom-topEdge);
   const belowHeight=Math.max(0,Math.floor(viewport-edge-bounds.bottom-gap));
   // Sticky save normally leaves the larger area above. For a short form
   // scrolled near the top, keep the assistant usable in free space below.
   const below=aboveHeight<220&&belowHeight>aboveHeight;
   apply((below?edge:aboveBottom)+'px',(below?belowHeight:aboveHeight)+'px');
  };
  const schedule=()=>{if(!frame)frame=requestAnimationFrame(update);};
  const observer=new ResizeObserver(schedule);observer.observe(bar);
  window.addEventListener('scroll',schedule,{capture:true,passive:true});
  window.addEventListener('resize',schedule);
  update();
  return ()=>{
   observer.disconnect();window.removeEventListener('scroll',schedule,true);window.removeEventListener('resize',schedule);
   if(frame)cancelAnimationFrame(frame);
   apply('','');
  };
 },[editing]);
 return saveRef;
}
export default function Library({initialCollection,onReturn,routeCollectionId,onRouteCollection}:{initialCollection?:Collection;onReturn?:()=>void;routeCollectionId?:string;onRouteCollection?:(id?:string)=>void}={}){
 const [collections,setCollections]=useState<Collection[]>([]),[selected,setSelected]=useState<Collection|null>(initialCollection??null),[items,setItems]=useState<Course[]>([]),[draft,setDraft]=useState<AuthorDraft|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[draftSavedAt,setDraftSavedAt]=useState(''),[trash,setTrash]=useState(!!initialCollection?.deleted),[settings,setSettings]=useState(false),[newCollection,setNewCollection]=useState(false),[form,setForm]=useState({name:'',description:'',kind:'course'});
 const singleBlock=draft?.blocks?.length===1?draft.blocks[0]:undefined;
 // Match the server's legacy learning bridge without altering either saved threshold.
 const usesVideoCompletion=singleBlock?.kind==='video'&&!!singleBlock.asset_id&&!singleBlock.url?.trim();
 const {userId}=useContext(CurrentAvatarContext),navigation=useContext(NavigationGuardContext);
 const courseSaveRef=useCourseSaveClearance(!!draft);
 const [invalidBlock,setInvalidBlock]=useState<string>();
 const originalHadBlocks=useRef(false);
 const mutationLock=useRef(false);
 const directoryRequest=useRef(new LatestRequest()).current,itemRequest=useRef(new LatestRequest()).current;
 const [loadingCollections,setLoadingCollections]=useState(true),[directoryError,setDirectoryError]=useState('');
 const [loadingItems,setLoadingItems]=useState(!!initialCollection),[itemsError,setItemsError]=useState(''),[savingCourse,setSavingCourse]=useState(false),[storageError,setStorageError]=useState('');
 const originalDraft=useRef<AuthorDraft|null>(null),lastStoredDraft=useRef<AuthorDraft|null>(null);
 const [discardOpen,setDiscardOpen]=useState(false),[editorGeneration,setEditorGeneration]=useState(0);
 const attachments=useCourseDraftAttachments(draft?(selected?.id??'')+':'+(draft.id??'new')+':'+editorGeneration:'',draft?.blocks??[]);
 const [draftHistoryOpen,setDraftHistoryOpen]=useState(false),[historyEntries,setHistoryEntries]=useState<{key:string;updated_at:string}[]>([]);
 const pendingDraft=useRef<{key:string;value:AuthorDraft}|null>(null);
 const draftTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const selectedId=useRef<string|null>(initialCollection?.id??null),initialRouteRestored=useRef(!routeCollectionId),initialRouteId=useRef(routeCollectionId).current;
 async function load(){const controller=directoryRequest.begin();setLoadingCollections(true);setDirectoryError('');try{const content=await request(`/collections?include_deleted=${trash}`,'GET',undefined,controller.signal);if(directoryRequest.isCurrent(controller)){setCollections(content.items);if(initialRouteId&&!initialRouteRestored.current){initialRouteRestored.current=true;const collection=content.items.find((c:Collection)=>c.id===initialRouteId);if(collection)void loadItems(collection);else setError('指定集合已不可访问。');}}}catch(e){if(directoryRequest.isCurrent(controller)){setCollections([]);setDirectoryError((e as Error).message);}}finally{if(directoryRequest.isCurrent(controller))setLoadingCollections(false);}}
 function closeCollection(checkNavigation=true){if((checkNavigation&&!navigation.check())||!flushDraft())return false;itemRequest.cancel();selectedId.current=null;onRouteCollection?.();setSelected(null);setItems([]);setDraft(null);setSettings(false);setLoadingItems(false);setDraftSavedAt('');return true;}
 function localDraftKey(value:AuthorDraft){return selected&&userId?`smartcourse-course-draft:${userId}:${selected.id}:${value.id||'new'}`:'';}
 function clearPendingDraft(){
  if(draftTimer.current)clearTimeout(draftTimer.current);
  draftTimer.current=undefined;pendingDraft.current=null;
 }
 function flushDraft(show=true){
  if(draftTimer.current)clearTimeout(draftTimer.current);
  draftTimer.current=undefined;
  const snapshot=pendingDraft.current;
  if(!snapshot)return true;
  try{
   const updated_at=new Date().toISOString();
   localStorage.setItem(snapshot.key,JSON.stringify({updated_at,base_revision:snapshot.value.content_revision??null,value:snapshot.value}));
   pendingDraft.current=null;lastStoredDraft.current=snapshot.value;
   if(show){setDraftSavedAt(updated_at);setStorageError('');}
   return true;
  }catch{
   if(show){setDraftSavedAt('');setStorageError('浏览器无法保存本地草稿。请保存课程内容，或明确放弃草稿后退出编辑。');}
   return false;
  }
 }
 function removeLocalDraft(key:string){
  if(!key)return true;
  try{localStorage.removeItem(key);setStorageError('');return true;}
  catch{setStorageError('无法删除本地草稿记录。');return false;}
 }
 function openDraft(input:AuthorDraft){
  if(busy||!flushDraft())return;
  const value=normalizedDraft(input);
  originalHadBlocks.current=Array.isArray(input.blocks);
  setStorageError('');setInvalidBlock(undefined);
  setError('');setDraftSavedAt('');originalDraft.current=value;lastStoredDraft.current=null;
  const key=localDraftKey(value);
  if(!key){setDraft(value);return;}
  let raw:string|null;
  try{raw=localStorage.getItem(key);}catch{setStorageError('浏览器无法读取本地草稿，仍可在线编辑和保存课程。');setDraft(value);return;}
  if(!raw){setDraft(value);return;}
  try{
   const saved=JSON.parse(raw),updatedAt=Date.parse(saved.updated_at||'');
   if(!Number.isFinite(updatedAt)||Date.now()-updatedAt>30*24*60*60*1000){removeLocalDraft(key);setDraft(value);return;}
   const stale=!!value.id&&saved.base_revision!==value.content_revision;
   if(window.confirm(stale?`发现 ${new Date(updatedAt).toLocaleString()} 保存的旧版本草稿。是否将其作为当前版本的编辑内容恢复？`:`发现 ${new Date(updatedAt).toLocaleString()} 自动保存的本地草稿，是否恢复？`)){
    const savedDraft=saved.value as AuthorDraft;
    const restored=normalizedDraft({...value,...savedDraft,
     blocks:Array.isArray(savedDraft?.blocks)?savedDraft.blocks:originalHadBlocks.current?value.blocks:undefined,
     id:value.id,revision:value.revision,content_revision:value.content_revision});
    if(stale)localStorage.setItem(archivedDraftKey(key,saved.updated_at),raw);
    lastStoredDraft.current=stale?null:restored;setDraft(restored);setDraftSavedAt(saved.updated_at);return;
   }
   localStorage.setItem(archivedDraftKey(key,saved.updated_at),raw);
   localStorage.removeItem(key);
   setNotice('原草稿已保存在本机草稿历史中。');
  }catch{setStorageError('无法读取或归档本地草稿，请检查浏览器存储设置。');setDraft(null);return;}
  setDraft(value);
 }
 function showDraftHistory(){
  if(!draft||busy||!flushDraft())return;
  try{setHistoryEntries(draftHistory(localStorage,localDraftKey(draft)));setDraftHistoryOpen(true);}
  catch{setStorageError('无法读取本地草稿历史。');}
 }
 function restoreArchived(entry:{key:string;updated_at:string}){
  if(!draft||busy||!flushDraft())return;
  const key=localDraftKey(draft);if(!key)return;
  try{
   const raw=localStorage.getItem(entry.key);if(!raw)throw new Error('草稿已不存在');
   const saved=JSON.parse(raw);
   const current=localStorage.getItem(key);
   if(current){const record=JSON.parse(current);localStorage.setItem(archivedDraftKey(key,record.updated_at),current);}
   const savedDraft=saved.value as AuthorDraft;
   const restored=normalizedDraft({...draft,...savedDraft,
    blocks:Array.isArray(savedDraft?.blocks)?savedDraft.blocks:originalHadBlocks.current?draft.blocks:undefined,
    id:draft.id,revision:draft.revision,content_revision:draft.content_revision});
   originalDraft.current={};lastStoredDraft.current=null;setEditorGeneration(n=>n+1);setDraft(restored);setDraftHistoryOpen(false);setNotice('已恢复本地草稿，请检查内容后保存。');
  }catch{setStorageError('无法恢复本地草稿。');}
 }
 function restoreRevision(value:Course){
  if(busy||!navigation.check()||!flushDraft())return false;
  const key=localDraftKey(value);
  if(key){
   try{if(localStorage.getItem(key)&&!window.confirm('此课程已有本地草稿，是否用选中的历史版本替换该草稿？'))return false;}
   catch{throw new Error('无法读取本地草稿，请检查浏览器存储设置后重试。');}
  }
  setSettings(false);setError('');setStorageError('');setDraftSavedAt('');setInvalidBlock(undefined);originalHadBlocks.current=Array.isArray(value.blocks);originalDraft.current={};lastStoredDraft.current=null;setEditorGeneration(n=>n+1);setDraft(normalizedDraft(value));
  return true;
 }
 async function loadItems(c:Collection){
  initialRouteRestored.current=true;
  const controller=itemRequest.begin();
  if(selectedId.current!==c.id){setSettings(false);onRouteCollection?.(c.id);}
  selectedId.current=c.id;setError('');setItemsError('');setSelected(c);setItems([]);setDraft(null);setDraftSavedAt('');setLoadingItems(true);
  try{const content=await request(`/collections/${c.id}/items?include_deleted=${trash}`,'GET',undefined,controller.signal);if(itemRequest.isCurrent(controller))setItems(content.items);}
  catch(e){if(itemRequest.isCurrent(controller))setItemsError((e as Error).message);}
  finally{if(itemRequest.isCurrent(controller))setLoadingItems(false);}
 }
 useEffect(()=>{void load();if(selected)void loadItems(selected);return()=>{directoryRequest.cancel();itemRequest.cancel();};},[trash]);
 useEffect(()=>{
  if(!selected||!draft)return;
  const key=localDraftKey(draft);if(!key)return;
  if(!draftChanged(lastStoredDraft.current??originalDraft.current,draft)){clearPendingDraft();return;}
  pendingDraft.current={key,value:draft};
  const timer=setTimeout(()=>flushDraft(),800);draftTimer.current=timer;
  return()=>clearTimeout(timer);
 },[selected?.id,userId,draft]);
 useEffect(()=>{
  if(!draft)return;
  return registerCodeEditorSave(()=>{if(!busy&&!discardOpen&&!mutationLock.current)flushDraft();});
 },[draft,busy,discardOpen]);
 useEffect(()=>navigation.register(()=>!busy&&!discardOpen&&!mutationLock.current&&flushDraft()),[navigation,busy,discardOpen]);
 useEffect(()=>{
  const leave=(event:BeforeUnloadEvent)=>{if(!flushDraft(false)){event.preventDefault();event.returnValue='';}};
  window.addEventListener('beforeunload',leave);
  return()=>{window.removeEventListener('beforeunload',leave);flushDraft(false);};
 },[]);
 async function saveCollection(){if(busy||mutationLock.current)return;if(!form.name.trim()){setError('请输入集合名称。');return;}mutationLock.current=true;setBusy(true);setError('');try{await request('/collections','POST',{...form,name:form.name.trim()});setNewCollection(false);setForm({name:'',description:'',kind:'course'});await load();}catch(e){setError((e as Error).message);}finally{mutationLock.current=false;setBusy(false);}}
 async function saveCourse(){
  if(!draft||!selected||busy||mutationLock.current||attachments.blockedReason)return;
  setInvalidBlock(undefined);
  if(!draft.title?.trim()){
   setError('请输入课程标题。');document.getElementById('course-author-title')?.focus();return;
  }
  const position=draft.position??0;
  if(!Number.isInteger(position)||position<-2147483648||position>2147483647){
   setError('排序必须为 -2147483648 至 2147483647 之间的整数。');document.getElementById('course-author-sort')?.focus();return;
  }
  const content=compileCourseBlocks(draft.blocks??[]);
  if(!content.ok){setError(content.message);setInvalidBlock(content.id);return;}
  mutationLock.current=true;setBusy(true);setSavingCourse(true);setError('');
  // Persist the exact submitted snapshot, not an older debounced draft. A local failure must not block online save.
  const key=localDraftKey(draft);
  if(key){pendingDraft.current={key,value:draft};flushDraft();}
  try{
   await request(`/collections/${selected.id}/items${draft.id?'/'+draft.id:''}`,draft.id?'PATCH':'POST',{
    title:draft.title.trim(),description:draft.description??'',chapter:draft.chapter??'',position,
    reading_seconds:draft.reading_seconds??60,completion_ratio:draft.completion_ratio??0.9,
    blocks:content.blocks,...(draft.id&&draft.content_revision!=null?{expected_content_revision:draft.content_revision}:{})
   });
   clearPendingDraft();removeLocalDraft(localDraftKey(draft));
   if(selectedId.current===selected.id){await loadItems(selected);setNotice(selected.kind==='resource'?'资料已保存。':'课程已保存。');}
  }catch(e){
   if(pendingDraft.current)flushDraft();
   setError(e instanceof ApiError&&e.status===409?'这个内容有较新的版本，当前编辑仍留在草稿中。请备份草稿或刷新后对照。':(e as Error).message);
  }finally{mutationLock.current=false;setSavingCourse(false);setBusy(false);}
 }
 async function publish(){if(!selected||busy||mutationLock.current)return;if(!navigation.check())return;setSettings(false);mutationLock.current=true;setBusy(true);setError('');try{const next={...selected,published:!selected.published};await request(`/collections/${selected.id}`,'PATCH',{name:next.name,description:next.description,published:next.published});if(selectedId.current===next.id)setSelected(next);await load();setNotice(next.published?'已发布，关联教学班将自动使用最新内容。':'集合已取消发布。');}catch(e){setError((e as Error).message);}finally{mutationLock.current=false;setBusy(false);}}
 const dragItem=useRef('');
 const [dropTarget,setDropTarget]=useState('');
 async function moveItem(from:string,to:string){
  if(!selected||busy||mutationLock.current||from===to)return;
  const list=items.filter(i=>!i.deleted);
  const start=list.findIndex(i=>i.id===from),end=list.findIndex(i=>i.id===to);
  if(start<0||end<0)return;
  if(selected.kind==='resource'&&list[start].chapter!==list[end].chapter){
   setError('请在同一目录内调整顺序。');return;
  }
  const expected=list.map(i=>i.id);
  list.splice(end,0,list.splice(start,1)[0]);
  mutationLock.current=true;setBusy(true);setError('');setNotice('');
  try{
   await request(`/collections/${selected.id}/items/${from}`,'PATCH',{ordered_ids:list.map(i=>i.id),expected_ids:expected});
   if(selectedId.current===selected.id){await loadItems(selected);setNotice('内容顺序已保存。');}
  }catch(e){setError((e as Error).message);}
  finally{mutationLock.current=false;setBusy(false);}
 }
 function itemRow(item:Course){
  const movable=!busy&&!item.deleted&&items.length>1;
  return <div className={'content-row'+(dropTarget===item.id?' drop-target':'')} key={item.id}
   draggable={movable}
   onDragStart={e=>{dragItem.current=item.id;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',item.id);}}
   onDragOver={e=>{if(movable&&dragItem.current){e.preventDefault();setDropTarget(item.id);}}}
   onDragEnd={()=>{dragItem.current='';setDropTarget('');}}
   onDrop={e=>{e.preventDefault();setDropTarget('');if(movable)void moveItem(dragItem.current,item.id);dragItem.current='';}}>
   <div>{movable&&<GripVertical size={17} aria-label="拖动调整顺序" className="order-grip"/>}<small className="muted">{item.deleted?'回收站 · ':''}{selected?.kind==='resource'?(item.chapter||'根目录'):(item.chapter||'未分章节')} · 内容修订 {item.content_revision}</small><h3>{item.title}</h3><p className="muted">{Array.isArray(item.blocks)?`${item.blocks.length} 个内容块`:({content:'Markdown 正文',video:'视频',document:'文档',file:'附件'})[item.kind]}</p></div><div className="row-actions">{!item.deleted&&<><RevisionHistory collectionId={selected!.id} item={item} disabled={busy} onRestore={restoreRevision}/><button className="secondary" disabled={busy} onClick={()=>{if(navigation.check()){setSettings(false);openDraft(item);}}}>编辑</button></>}<button className="icon" aria-label={item.deleted?`恢复${item.title}`:`删除${item.title}`} disabled={busy} onClick={async()=>{const collection=selected!;setBusy(true);try{await request(`/collections/${collection.id}/items/${item.id}`,'PATCH',{deleted:!item.deleted});if(selectedId.current===collection.id){await loadItems(collection);setNotice(item.deleted?'内容已恢复。':'内容已移入回收站。');}}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}>{item.deleted?'恢复':<Trash2 size={17}/>}</button></div></div>;}
 const resourceGroups=selected?.kind==='resource'?Array.from(items.reduce((map,item)=>{const directory=item.chapter||'';const group=map.get(directory)||[];group.push(item);map.set(directory,group);return map;},new Map<string,Course[]>()).entries()).sort(([a],[b])=>a.localeCompare(b,'zh-CN')):[];
 return <><PageHeading eyebrow="CONTENT LIBRARY" title={selected?selected.name:'课程与资料内容库'} description={selected?selected.description:'集中组织共享内容及教学班专属集合。专属集合仅用于所属教学班。'}>{selected?<button className="secondary" disabled={busy} onClick={()=>{if(closeCollection()&&onReturn)onReturn();}}><ArrowLeft size={16}/>{onReturn?'返回课程与资料管理':'返回内容库'}</button>:<button disabled={busy} onClick={()=>{setError('');setNewCollection(true);}}><Plus size={16}/>创建集合</button>}</PageHeading><label className="checkbox"><input type="checkbox" checked={trash} disabled={busy||!!draft} onChange={e=>setTrash(e.target.checked)}/>显示回收站内容</label>{!draft&&<ErrorMessage message={error}/>}<ErrorMessage message={storageError}/>{notice&&<p className="notice" role="status">{notice}</p>}
 {!selected?<>{loadingCollections?<p className="muted" role="status">正在读取集合…</p>:directoryError?<Panel><ErrorMessage message={directoryError}/><button className="secondary" onClick={()=>void load()}>重新加载</button></Panel>:<div className="grid">{collections.map(c=><button key={c.id} className="class-card" onClick={()=>void loadItems(c)}><div className={'cover '+(c.kind==='resource'?'cover-1':'cover-0')}>{c.kind==='course'?<BookOpen/>:<FileText/>}<span>{c.deleted?'回收站':c.published?'已发布':'草稿'}</span></div><div className="card-body"><h2>{c.name}</h2><span className="muted">{c.exclusive_class_id?'课程专属 · 随教学班回收':'共享集合'}</span><p>{c.description||'添加内容，组织你的教学资源。'}</p>{c.owner_name&&<UserIdentity className="class-owner" name={c.owner_name} username={c.owner_username} assetId={c.owner_avatar_asset_id} size={30} prefix="负责人 · "/>}<span className="card-action">{c.kind==='course'?'课程集':'资料集'}</span></div></button>)}{collections.length===0&&<Panel><Empty>还没有可管理的集合。可创建共享集合，或在教学班内创建专属集合。</Empty></Panel>}</div>}</>:<>
 <div className="section-actions"><span className="muted">{selected.kind==='course'?'课程集':'资料集'} · {loadingItems?'正在加载内容…':itemsError?'内容读取失败':`${items.length} 项内容`} · {selected.published?'已发布':'草稿'}</span><div><button className="secondary" disabled={busy||!!draft} onClick={()=>{if(!settings||navigation.check())setSettings(!settings);}}>集合设置</button> <button className="secondary" disabled={busy||!!draft} onClick={()=>void publish()}>{selected.published?'取消发布':'发布集合'}</button> <button disabled={busy||loadingItems||!!draft} onClick={()=>{if(navigation.check()){setSettings(false);openDraft({...initial(),position:Math.min(2147483647,items.reduce((max,i)=>Math.max(max,(i.position??0)+1),0))});}}}><Plus size={16}/>添加内容</button></div></div>
 {settings&&<CollectionSettings key={selected.id} collection={selected} onChange={value=>{if(selectedId.current===value.id)setSelected(value);void load();}} onTransferred={()=>{if(selectedId.current!==selected.id||!closeCollection(false))return;if(onReturn)onReturn();else void load();}}/>}
 {draft?<div className="course-author-page"><Panel title={selected.kind==='resource'?(draft.id?'编辑资料':'添加资料'):(draft.id?'编辑课程':'添加课程')}>
  <div className="course-author-meta">
   <div className="course-author-meta-grid">
    <section className="course-author-identity" aria-labelledby="course-author-meta-title">
     <h3 id="course-author-meta-title">基本信息</h3>
     <div className="course-author-meta-fields">
      <label>标题<input id="course-author-title" maxLength={200} disabled={busy} value={draft.title||''} onChange={e=>setDraft({...draft,title:e.currentTarget.value})}/></label>
      <label>{selected.kind==='resource'?'目录路径':'章节'}<input placeholder={selected.kind==='resource'?'例如：实验/第一周/附件':'例如：第一章'} disabled={busy} value={draft.chapter||''} onChange={e=>setDraft({...draft,chapter:e.currentTarget.value})}/></label>
      <label>排序<input id="course-author-sort" type="number" step={1} min={-2147483648} max={2147483647} disabled={busy} value={draft.position??0} onChange={e=>setDraft({...draft,position:Number(e.currentTarget.value)})}/></label>
     </div>
    </section>
    <details className="course-author-conditions">
     <summary>简介与完成条件</summary>
     <div className="course-author-condition-body">
      <PlainTextArea label="简介（可选）" rows={2} disabled={busy} value={draft.description??''} onChange={e=>setDraft({...draft,description:e.currentTarget.value})}/>
      <p className="muted" role="status">{usesVideoCompletion?'达到有效观看比例即可完成。':'按有效阅读时长计，学生需要点击“确认完成”。仅单个上传视频可用观看比例。'}</p>
      <div className="course-author-condition-fields">
       {usesVideoCompletion?<label>完成观看比例（%）<input type="number" min={0} max={100} step={1} disabled={busy}
        value={Math.round((draft.completion_ratio??0.9)*100)} onChange={e=>setDraft({...draft,completion_ratio:Math.max(0,Math.min(100,Number(e.currentTarget.value)))/100})}/></label>:
       <label>最低阅读秒数<input type="number" min={0} max={86400} step={1} disabled={busy} value={draft.reading_seconds??60} onChange={e=>setDraft({...draft,reading_seconds:Math.max(0,Math.min(86400,Math.trunc(Number(e.currentTarget.value))))})}/></label>}
      </div>
     </div>
    </details>
   </div>
  </div>
  <EditorDraftSaveHint.Provider value={busy||discardOpen?null:'course'}>
  <CourseBlocksEditor key={(draft.id||'new')+':'+editorGeneration} blocks={draft.blocks??[]} disabled={busy} externalImages={selected.kind==='course'}
   invalidId={invalidBlock} attachments={attachments} change={fn=>setDraft(d=>d?{...d,blocks:fn(d.blocks??[])}:d)} onTransfer={setBusy}
    historyScope={{collectionId:selected.id,itemId:draft.id,resetBlocks:originalDraft.current?.blocks??undefined}}/>
  </EditorDraftSaveHint.Provider>
  <div className="course-author-save" ref={courseSaveRef}>
   {error&&<div className="course-author-error" role="alert">{error}</div>}
   <div className="course-author-save-main">
    <small className="course-author-draft-status" role="status">{savingCourse?'正在保存内容…':busy?'文件操作进行中…':attachments.blockedReason?attachments.blockedReason:draftSavedAt?`本机草稿已保存 · ${new Date(draftSavedAt).toLocaleTimeString()}`:'内容保存后，其顺序将用于课程阅读。'}</small>
    <div className="course-author-save-actions">
     <button type="button" className="secondary" disabled={busy} onClick={()=>{if(!flushDraft())return;setDraft(null);setError('');setDraftSavedAt('');setNotice('本地草稿已保留，可在再次编辑时恢复。');}}>退出编辑</button>
     <details className="course-draft-actions"><summary>草稿选项</summary><button type="button" className="secondary" disabled={busy} onClick={showDraftHistory}>草稿历史</button>
      <button type="button" className="secondary" disabled={busy} onClick={()=>setDiscardOpen(true)}>放弃草稿</button></details>
     <button type="button" disabled={busy||!!attachments.blockedReason} onClick={()=>void saveCourse()}><Save size={16} aria-hidden="true"/>{savingCourse?'正在保存…':'保存内容'}</button>
    </div>
   </div>
  </div>
 </Panel></div>:<Panel>{selected.kind==='resource'?resourceGroups.map(([directory,group])=><section className="resource-directory" key={directory||'/' }><h3>{directory||'根目录'}</h3>{group.map(itemRow)}</section>):items.map(itemRow)}{loadingItems?<p className="muted" role="status">正在加载内容…</p>:itemsError?<><ErrorMessage message={itemsError}/><button type="button" className="secondary" disabled={busy} onClick={()=>void loadItems(selected)}>重新加载内容</button></>:items.length===0&&<Empty>集合中还没有内容。</Empty>}</Panel>}</>}
 {discardOpen&&draft&&<ConfirmationDialog title="放弃当前草稿" confirmLabel="确认放弃" onCancel={()=>setDiscardOpen(false)} onConfirm={()=>{if(!removeLocalDraft(localDraftKey(draft))){setDiscardOpen(false);return;}clearPendingDraft();setDiscardOpen(false);setDraft(null);setDraftSavedAt('');setNotice('本地草稿已放弃。');}}><p>当前未保存的修改将被删除，已发布的课程及草稿历史将保留。</p></ConfirmationDialog>}
 {draftHistoryOpen&&draft&&<Modal title="本地草稿历史" onDismiss={()=>setDraftHistoryOpen(false)}><div className="dialog"><h2>本地草稿历史</h2><ErrorMessage message={storageError}/>{historyEntries.length?historyEntries.map(entry=><div className="section-actions" key={entry.key}><span>{new Date(entry.updated_at).toLocaleString()}</span><div className="actions"><button type="button" className="secondary" onClick={()=>restoreArchived(entry)}>恢复</button><button type="button" className="text-button" onClick={()=>{if(!window.confirm('确定删除此历史草稿？'))return;try{localStorage.removeItem(entry.key);setHistoryEntries(previous=>previous.filter(item=>item.key!==entry.key));}catch{setStorageError('无法删除本地草稿。');}}}>删除</button></div></div>):<Empty>没有历史草稿。</Empty>}<button type="button" className="secondary" onClick={()=>setDraftHistoryOpen(false)}>关闭</button></div></Modal>}
  {newCollection&&<Modal title="创建共享集合" className="collection-create-modal" onDismiss={()=>{if(!busy&&!mutationLock.current)setNewCollection(false);}}><form className="dialog collection-create-form" onSubmit={e=>{e.preventDefault();void saveCollection();}}><h2>创建共享集合</h2><div className="collection-create-fields"><label>名称<input required maxLength={200} disabled={busy} value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label><label>集合类型<select disabled={busy} value={form.kind} onChange={e=>setForm({...form,kind:e.target.value})}><option value="course">课程集</option><option value="resource">资料集</option></select></label></div><PlainTextArea label="介绍" rows={3} disabled={busy} value={form.description} onChange={e=>setForm({...form,description:e.target.value})}/><ErrorMessage message={error}/><div className="actions"><button type="button" className="secondary" disabled={busy} onClick={()=>setNewCollection(false)}>取消</button><button disabled={busy||!form.name.trim()} type="submit">{busy?'正在创建…':'创建集合'}</button></div></form></Modal>}</>;
}
