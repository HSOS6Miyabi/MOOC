import PlainTextArea from "../components/PlainTextArea";
import FileDrop from '../components/FileDrop';
import {GripVertical} from 'lucide-react';
import {UserIdentity,CurrentAvatarContext} from '../components/UserAvatar';
import {NavigationGuardContext} from '../lib/navigationGuard';
import Modal from '../components/Modal';
import ConfirmationDialog from '../components/ConfirmationDialog';
import {useContext,useEffect,useRef,useState,lazy,Suspense} from 'react';
import {LatestRequest} from '../lib/latestRequest';
import {ArrowLeft,BookOpen,FileText,Plus,Save,Trash2,Upload} from 'lucide-react';
import {request,upload,type Collection,type Course,type Asset} from '../lib/api';
import {PageHeading,Panel,ErrorMessage,Empty} from '../components/ui';
import VideoUpload from '../components/VideoUpload';
import CollectionSettings from '../components/CollectionSettings';
import RevisionHistory from '../components/RevisionHistory';
import {archivedDraftKey,draftChanged,draftHistory} from '../lib/courseDraft';
import {watchDraftAsset} from '../lib/draftAsset';
const MarkdownEditor=lazy(()=>import('../components/MarkdownEditor'));
const initial=():Partial<Course>=>({title:'',description:'',kind:'content',body_markdown:'',chapter:'',position:0,reading_seconds:60,completion_ratio:0.9,asset_id:null,subtitle_asset_id:null});
export default function Library({initialCollection,onReturn,routeCollectionId,onRouteCollection}:{initialCollection?:Collection;onReturn?:()=>void;routeCollectionId?:string;onRouteCollection?:(id?:string)=>void}={}){
 const [collections,setCollections]=useState<Collection[]>([]),[selected,setSelected]=useState<Collection|null>(initialCollection??null),[items,setItems]=useState<Course[]>([]),[draft,setDraft]=useState<Partial<Course>|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[assetInfo,setAsset]=useState<Asset|null>(null),[notice,setNotice]=useState(''),[draftSavedAt,setDraftSavedAt]=useState(''),[trash,setTrash]=useState(!!initialCollection?.deleted),[settings,setSettings]=useState(false),[newCollection,setNewCollection]=useState(false),[form,setForm]=useState({name:'',description:'',kind:'course'});
 const {userId}=useContext(CurrentAvatarContext),navigation=useContext(NavigationGuardContext);
 const draftAssetId=draft?.asset_id??null,asset=assetInfo?.id===draftAssetId?assetInfo:null;
 const [assetFailure,setAssetFailure]=useState<{id:string;message:string}|null>(null),[assetRefresh,setAssetRefresh]=useState(0);
 const assetError=assetFailure?.id===draftAssetId?assetFailure.message:'';
 const mutationLock=useRef(false);
 const directoryRequest=useRef(new LatestRequest()).current,itemRequest=useRef(new LatestRequest()).current;
 const [loadingCollections,setLoadingCollections]=useState(true),[directoryError,setDirectoryError]=useState('');
 const [loadingItems,setLoadingItems]=useState(!!initialCollection),[itemsError,setItemsError]=useState(''),[savingCourse,setSavingCourse]=useState(false),[storageError,setStorageError]=useState('');
 const originalDraft=useRef<Partial<Course>|null>(null),lastStoredDraft=useRef<Partial<Course>|null>(null);
 const [discardOpen,setDiscardOpen]=useState(false),[editorGeneration,setEditorGeneration]=useState(0);
 const [draftHistoryOpen,setDraftHistoryOpen]=useState(false),[historyEntries,setHistoryEntries]=useState<{key:string;updated_at:string}[]>([]);
 const pendingDraft=useRef<{key:string;value:Partial<Course>}|null>(null);
 const draftTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const selectedId=useRef<string|null>(initialCollection?.id??null),initialRouteRestored=useRef(!routeCollectionId),initialRouteId=useRef(routeCollectionId).current;
 async function load(){const controller=directoryRequest.begin();setLoadingCollections(true);setDirectoryError('');try{const content=await request(`/collections?include_deleted=${trash}`,'GET',undefined,controller.signal);if(directoryRequest.isCurrent(controller)){setCollections(content.items);if(initialRouteId&&!initialRouteRestored.current){initialRouteRestored.current=true;const collection=content.items.find((c:Collection)=>c.id===initialRouteId);if(collection)void loadItems(collection);else setError('指定共享集合已不可访问。');}}}catch(e){if(directoryRequest.isCurrent(controller)){setCollections([]);setDirectoryError((e as Error).message);}}finally{if(directoryRequest.isCurrent(controller))setLoadingCollections(false);}}
 function closeCollection(checkNavigation=true){if((checkNavigation&&!navigation.check())||!flushDraft())return false;itemRequest.cancel();selectedId.current=null;onRouteCollection?.();setSelected(null);setItems([]);setDraft(null);setAsset(null);setSettings(false);setLoadingItems(false);setDraftSavedAt('');return true;}
 function localDraftKey(value:Partial<Course>){return selected&&userId?`smartcourse-course-draft:${userId}:${selected.id}:${value.id||'new'}`:'';}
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
 function openDraft(value:Partial<Course>){
  if(busy||!flushDraft())return;
  setStorageError('');
  setAsset(null);setError('');setDraftSavedAt('');originalDraft.current=value;lastStoredDraft.current=null;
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
    const restored={...value,...saved.value,id:value.id,revision:value.revision,content_revision:value.content_revision};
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
   const restored={...draft,...saved.value,id:draft.id,revision:draft.revision,content_revision:draft.content_revision};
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
  setSettings(false);setAsset(null);setError('');setStorageError('');setDraftSavedAt('');originalDraft.current={};lastStoredDraft.current=null;setDraft(value);
  return true;
 }
 async function loadItems(c:Collection){
  initialRouteRestored.current=true;
  const controller=itemRequest.begin();
  if(selectedId.current!==c.id){setSettings(false);setAsset(null);onRouteCollection?.(c.id);}
  selectedId.current=c.id;setError('');setItemsError('');setSelected(c);setItems([]);setDraft(null);setDraftSavedAt('');setLoadingItems(true);
  try{const content=await request(`/collections/${c.id}/items?include_deleted=${trash}`,'GET',undefined,controller.signal);if(itemRequest.isCurrent(controller))setItems(content.items);}
  catch(e){if(itemRequest.isCurrent(controller))setItemsError((e as Error).message);}
  finally{if(itemRequest.isCurrent(controller))setLoadingItems(false);}
 }
 useEffect(()=>{void load();if(selected)void loadItems(selected);return()=>{directoryRequest.cancel();itemRequest.cancel();};},[trash]);
 useEffect(()=>{
  setAssetFailure(null);
  if(!draftAssetId)return;
  return watchDraftAsset(draftAssetId,(id,signal)=>request<Asset>(`/assets/${id}/metadata`,'GET',undefined,signal),
   value=>{setAsset({...value,url:`/api/v1/assets/${value.id}`});setAssetFailure(null);},
   error=>{setAsset(previous=>previous?.id===draftAssetId?null:previous);setAssetFailure({id:draftAssetId,message:(error as Error).message});});
 },[draftAssetId,assetRefresh]);
 useEffect(()=>{
  if(!selected||!draft)return;
  const key=localDraftKey(draft);if(!key)return;
  if(!draftChanged(lastStoredDraft.current??originalDraft.current,draft)){clearPendingDraft();return;}
  pendingDraft.current={key,value:draft};
  const timer=setTimeout(()=>flushDraft(),800);draftTimer.current=timer;
  return()=>clearTimeout(timer);
 },[selected?.id,userId,draft]);
 useEffect(()=>navigation.register(()=>!busy&&!discardOpen&&!mutationLock.current&&flushDraft()),[navigation,busy,discardOpen]);
 useEffect(()=>{
  const leave=(event:BeforeUnloadEvent)=>{if(!flushDraft(false)){event.preventDefault();event.returnValue='';}};
  window.addEventListener('beforeunload',leave);
  return()=>{window.removeEventListener('beforeunload',leave);flushDraft(false);};
 },[]);
 async function saveCollection(){if(busy||mutationLock.current)return;if(!form.name.trim()){setError('请输入集合名称。');return;}mutationLock.current=true;setBusy(true);setError('');try{await request('/collections','POST',{...form,name:form.name.trim()});setNewCollection(false);setForm({name:'',description:'',kind:'course'});await load();}catch(e){setError((e as Error).message);}finally{mutationLock.current=false;setBusy(false);}}
 async function saveCourse(){
  if(!draft||!selected||busy||mutationLock.current)return;
  if(!draft.title?.trim()){setError('请输入课程标题。');return;}
  const position=draft.position??0;if(!Number.isInteger(position)||position<-2147483648||position>2147483647){setError('排序必须为 -2147483648 至 2147483647 之间的整数。');return;}
  mutationLock.current=true;setBusy(true);setSavingCourse(true);setError('');
  try{
   if(draft.asset_id&&asset?.state!=='ready')throw new Error('请确认主要文件已就绪后再保存课程。');
   await request(`/collections/${selected.id}/items${draft.id?'/'+draft.id:''}`,draft.id?'PATCH':'POST',{...draft,title:draft.title.trim(),position});
   clearPendingDraft();removeLocalDraft(localDraftKey(draft));
   if(selectedId.current===selected.id){await loadItems(selected);setNotice('课程已保存。');}
  }catch(e){setError((e as Error).message);}
  finally{mutationLock.current=false;setSavingCourse(false);setBusy(false);}
 }
 async function publish(){if(!selected||busy||mutationLock.current)return;if(!navigation.check())return;setSettings(false);mutationLock.current=true;setBusy(true);setError('');try{const next={...selected,published:!selected.published};await request(`/collections/${selected.id}`,'PATCH',{name:next.name,description:next.description,published:next.published});if(selectedId.current===next.id)setSelected(next);await load();setNotice(next.published?'已发布，关联教学班将自动使用最新内容。':'集合已取消发布。');}catch(e){setError((e as Error).message);}finally{mutationLock.current=false;setBusy(false);}}
 const [fileTransfer,setFileTransfer]=useState<{file:File;phase:string;percent:number;subtitle:boolean;failed:boolean}|null>(null);
 const transfer=useRef<AbortController|null>(null);
 useEffect(()=>()=>{transfer.current?.abort();transfer.current=null;},[]);
 const transferScope=draft?localDraftKey(draft)+':'+draft.kind:null;
 useEffect(()=>{setFileTransfer(null);},[transferScope]);
 async function sendFile(file:File,subtitle:boolean){
  if(busy||transfer.current)return;
  const ctrl=new AbortController();transfer.current=ctrl;setBusy(true);setError('');
  let phase='上传';const status=(percent:number)=>{if(transfer.current===ctrl)setFileTransfer({file,phase,percent:Math.round(percent),subtitle,failed:false});};
  status(0);
  try{
   if(subtitle&&!file.name.toLowerCase().endsWith('.vtt'))throw new Error('请选择 WebVTT（.vtt）字幕文件。');
   const value=await upload(file,false,status,ctrl.signal,undefined,undefined,p=>{phase=p==='compressing'?'压缩':p==='checking'?'校验':'上传';status(0);});
   if(transfer.current!==ctrl||ctrl.signal.aborted)return;
   if(subtitle&&value.media_type!=='text/vtt')throw new Error('字幕文件格式无效。');
   if(subtitle){setDraft(d=>({...d,subtitle_asset_id:value.id}));setNotice('字幕已上传。');}
   else{setAsset(value);setDraft(d=>({...d,asset_id:value.id}));}
   setFileTransfer(null);
  }catch(e){if(transfer.current===ctrl){setError(ctrl.signal.aborted?'上传已取消，草稿未更改。':file.name+'：'+(e as Error).message);setFileTransfer({file,phase,percent:0,subtitle,failed:true});}}
  finally{if(transfer.current===ctrl){transfer.current=null;setBusy(false);}}
 }
 const attach=(file:File)=>sendFile(file,false),attachSubtitle=(file:File)=>sendFile(file,true);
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
   <div>{movable&&<GripVertical size={17} aria-label="拖动调整顺序" className="order-grip"/>}<small className="muted">{item.deleted?'回收站 · ':''}{selected?.kind==='resource'?(item.chapter||'根目录'):(item.chapter||'未分章节')} · 内容修订 {item.content_revision}</small><h3>{item.title}</h3><p className="muted">{({content:'Markdown 正文',video:'视频',document:'文档',file:'附件'})[item.kind]}</p></div><div className="row-actions">{!item.deleted&&<><RevisionHistory collectionId={selected!.id} item={item} disabled={busy} onRestore={restoreRevision}/><button className="secondary" disabled={busy} onClick={()=>{if(navigation.check()){setSettings(false);openDraft(item);}}}>编辑</button></>}<button className="icon" aria-label={item.deleted?`恢复${item.title}`:`删除${item.title}`} disabled={busy} onClick={async()=>{const collection=selected!;setBusy(true);try{await request(`/collections/${collection.id}/items/${item.id}`,'PATCH',{deleted:!item.deleted});if(selectedId.current===collection.id){await loadItems(collection);setNotice(item.deleted?'内容已恢复。':'内容已移入回收站。');}}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}>{item.deleted?'恢复':<Trash2 size={17}/>}</button></div></div>;}
 const resourceGroups=selected?.kind==='resource'?Array.from(items.reduce((map,item)=>{const directory=item.chapter||'';const group=map.get(directory)||[];group.push(item);map.set(directory,group);return map;},new Map<string,Course[]>()).entries()).sort(([a],[b])=>a.localeCompare(b,'zh-CN')):[];
 return <><PageHeading eyebrow="CONTENT LIBRARY" title={selected?selected.name:'共享内容库'} description={selected?selected.description:'集中组织课程与资料，在多个教学班之间共享。'}>{selected?<button className="secondary" disabled={busy} onClick={()=>{if(closeCollection()&&onReturn)onReturn();}}><ArrowLeft size={16}/>{onReturn?'返回课程与资料管理':'返回内容库'}</button>:<button disabled={busy} onClick={()=>{setError('');setNewCollection(true);}}><Plus size={16}/>创建集合</button>}</PageHeading><label className="checkbox"><input type="checkbox" checked={trash} disabled={busy||!!draft} onChange={e=>setTrash(e.target.checked)}/>显示回收站内容</label><ErrorMessage message={error}/><ErrorMessage message={storageError}/>{notice&&<p className="notice" role="status">{notice}</p>}
 {!selected?<>{loadingCollections?<p className="muted" role="status">正在读取共享集合…</p>:directoryError?<Panel><ErrorMessage message={directoryError}/><button className="secondary" onClick={()=>void load()}>重新加载</button></Panel>:<div className="grid">{collections.map(c=><button key={c.id} className="class-card" onClick={()=>void loadItems(c)}><div className={'cover '+(c.kind==='resource'?'cover-1':'cover-0')}>{c.kind==='course'?<BookOpen/>:<FileText/>}<span>{c.deleted?'回收站':c.published?'已发布':'草稿'}</span></div><div className="card-body"><h2>{c.name}</h2><p>{c.description||'添加内容，组织你的教学资源。'}</p>{c.owner_name&&<UserIdentity className="class-owner" name={c.owner_name} username={c.owner_username} assetId={c.owner_avatar_asset_id} size={30} prefix="负责人 · "/>}<span className="card-action">{c.kind==='course'?'课程集':'资料集'}</span></div></button>)}{collections.length===0&&<Panel><Empty>还没有共享集合，点击上方按钮开始创建。</Empty></Panel>}</div>}</>:<>
 <div className="section-actions"><span className="muted">{selected.kind==='course'?'课程集':'资料集'} · {loadingItems?'正在加载内容…':itemsError?'内容读取失败':`${items.length} 项内容`} · {selected.published?'已发布':'草稿'}</span><div><button className="secondary" disabled={busy||!!draft} onClick={()=>{if(!settings||navigation.check())setSettings(!settings);}}>集合设置</button> <button className="secondary" disabled={busy||!!draft} onClick={()=>void publish()}>{selected.published?'取消发布':'发布集合'}</button> <button disabled={busy||loadingItems||!!draft} onClick={()=>{if(navigation.check()){setSettings(false);openDraft({...initial(),position:Math.min(2147483647,items.reduce((max,i)=>Math.max(max,(i.position??0)+1),0))});}}}><Plus size={16}/>添加内容</button></div></div>
 {settings&&<CollectionSettings key={selected.id} collection={selected} onChange={value=>{if(selectedId.current===value.id)setSelected(value);void load();}} onTransferred={()=>{if(selectedId.current!==selected.id||!closeCollection(false))return;if(onReturn)onReturn();else void load();}}/>}
 {draft?<Panel title={draft.id?'编辑课程':'添加课程'}><div className="form-grid"><label>标题<input disabled={busy} value={draft.title||''} onChange={e=>setDraft({...draft,title:e.target.value})}/></label><label>主要内容<select disabled={busy} value={draft.kind} onChange={e=>{const kind=e.target.value as Course['kind'];setDraft({...draft,kind,asset_id:null,subtitle_asset_id:kind==='video'?draft.subtitle_asset_id:null});setAsset(null);}}><option value="content">Markdown 正文</option><option value="video">视频与正文</option><option value="document">文档与正文</option>{selected.kind==='resource'&&<option value="file">附件与正文</option>}</select></label><label>{selected.kind==='resource'?'目录路径':'章节'}<input placeholder={selected.kind==='resource'?'例如：实验/第一周/附件':'例如：第一章'} disabled={busy} value={draft.chapter||''} onChange={e=>setDraft({...draft,chapter:e.target.value})}/></label><label>排序<input type="number" step={1} min={-2147483648} max={2147483647} disabled={busy} value={draft.position||0} onChange={e=>setDraft({...draft,position:Number(e.target.value)})}/></label></div>
 {draft.kind==='video'&&<div inert={savingCourse}><VideoUpload key={draft.id||'new'} onBusy={setBusy} onAsset={value=>{setAsset(value);setDraft(d=>({...d,asset_id:value.id}));}}/></div>}
 {draft.kind==='video'&&draftAssetId&&<p className="muted" role="status">{assetError?'视频状态读取失败。':!asset?'正在读取视频状态…':asset.state==='ready'?'视频已就绪，可以保存课程。':asset.state==='failed'?'视频处理失败，请重新上传。':'正在准备视频，完成后即可保存课程。'}</p>}
 {fileTransfer&&<div className="attachment-recovery"><span role="status">{fileTransfer.file.name} · {fileTransfer.failed?'未完成':fileTransfer.phase+' '+fileTransfer.percent+'%'}</span>
 {fileTransfer.failed?<><button type="button" className="secondary" disabled={busy} onClick={()=>void sendFile(fileTransfer.file,fileTransfer.subtitle)}>重试上传</button><button type="button" className="text-button" onClick={()=>setFileTransfer(null)}>移除待传文件</button></>:<button type="button" className="text-button" onClick={()=>transfer.current?.abort()}>取消上传</button>}</div>}
 {draft.kind==='video'&&<FileDrop disabled={busy} onFile={attachSubtitle}><label><Upload size={18}/> 上传 WebVTT 字幕<input type="file" accept=".vtt,text/vtt" disabled={busy} onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value='';if(file)void attachSubtitle(file);}}/></label>{draft.subtitle_asset_id&&<div className="section-actions"><span className="muted">字幕已配置</span><button type="button" className="text-button" disabled={busy} onClick={()=>setDraft({...draft,subtitle_asset_id:null})}>移除字幕</button></div>}</FileDrop>}
 {draft.kind!=='content'&&draft.kind!=='video'&&<FileDrop disabled={busy} onFile={attach}><label><Upload size={18}/> 上传主要文件<input type="file" disabled={busy} onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value='';if(file)void attach(file);}}/></label>{draftAssetId&&<p className={asset?.state==='failed'?'error':'asset-status'} role="status"><strong>{asset?.name||'已关联主要文件'}</strong> · {assetError?'状态读取失败':!asset?'正在读取状态…':asset.state==='ready'?'已就绪':asset.state==='failed'?'处理失败，请重新上传':'正在处理'}</p>}</FileDrop>}
 {draftAssetId&&<><ErrorMessage message={assetError}/>{asset?.state!=='ready'&&<button type="button" className="secondary" disabled={busy} onClick={()=>setAssetRefresh(n=>n+1)}>刷新文件状态</button>}</>}
 <div className="section-actions"><label>课程正文</label>{draftSavedAt&&<small className="muted" role="status">草稿已自动保存至本机 · {new Date(draftSavedAt).toLocaleTimeString()}</small>}</div><div inert={busy}><Suspense fallback={<p className="muted">正在加载编辑器…</p>}><MarkdownEditor key={(draft.id||'new')+':'+editorGeneration} value={draft.body_markdown||''} onChange={value=>setDraft(d=>({...d,body_markdown:value}))}/></Suspense></div>
 <div className="form-grid">{draft.kind!=='video'&&<label>最低阅读秒数<input type="number" disabled={busy} min={0} max={86400} value={draft.reading_seconds??60} onChange={e=>setDraft({...draft,reading_seconds:Number(e.target.value)})}/></label>}{draft.kind==='video'&&<label>完成观看比例（%）<input type="number" disabled={busy} min={0} max={100} step={1} value={Math.round((draft.completion_ratio??0.9)*100)} onChange={e=>setDraft({...draft,completion_ratio:Math.max(0,Math.min(100,Number(e.target.value)))/100})}/></label>}</div><div className="editor-actions"><span className="muted">{draft.title||'未命名课程'}</span><div className="actions"><button className="secondary" disabled={busy} onClick={()=>{if(!flushDraft())return;setDraft(null);setDraftSavedAt('');setNotice('本地草稿已保留，可在再次编辑时恢复。');}}>取消</button><button className="text-button" type="button" disabled={busy} onClick={showDraftHistory}>草稿历史</button><button className="text-button" type="button" disabled={busy} onClick={()=>setDiscardOpen(true)}>放弃草稿</button><button disabled={busy||!!draftAssetId&&asset?.state!=='ready'} onClick={()=>void saveCourse()}><Save size={16}/>{busy?'处理中…':'保存内容'}</button></div></div></Panel>:<Panel>{selected.kind==='resource'?resourceGroups.map(([directory,group])=><section className="resource-directory" key={directory||'/' }><h3>{directory||'根目录'}</h3>{group.map(itemRow)}</section>):items.map(itemRow)}{loadingItems?<p className="muted" role="status">正在加载内容…</p>:itemsError?<><ErrorMessage message={itemsError}/><button type="button" className="secondary" disabled={busy} onClick={()=>void loadItems(selected)}>重新加载内容</button></>:items.length===0&&<Empty>集合中还没有内容。</Empty>}</Panel>}</>}
 {discardOpen&&draft&&<ConfirmationDialog title="放弃当前草稿" confirmLabel="确认放弃" onCancel={()=>setDiscardOpen(false)} onConfirm={()=>{if(!removeLocalDraft(localDraftKey(draft))){setDiscardOpen(false);return;}clearPendingDraft();setDiscardOpen(false);setDraft(null);setDraftSavedAt('');setNotice('本地草稿已放弃。');}}><p>当前未保存的修改将被删除，已发布的课程及草稿历史将保留。</p></ConfirmationDialog>}
 {draftHistoryOpen&&draft&&<Modal title="本地草稿历史" onDismiss={()=>setDraftHistoryOpen(false)}><div className="dialog"><h2>本地草稿历史</h2><ErrorMessage message={storageError}/>{historyEntries.length?historyEntries.map(entry=><div className="section-actions" key={entry.key}><span>{new Date(entry.updated_at).toLocaleString()}</span><div className="actions"><button type="button" className="secondary" onClick={()=>restoreArchived(entry)}>恢复</button><button type="button" className="text-button" onClick={()=>{if(!window.confirm('确定删除此历史草稿？'))return;try{localStorage.removeItem(entry.key);setHistoryEntries(previous=>previous.filter(item=>item.key!==entry.key));}catch{setStorageError('无法删除本地草稿。');}}}>删除</button></div></div>):<Empty>没有历史草稿。</Empty>}<button type="button" className="secondary" onClick={()=>setDraftHistoryOpen(false)}>关闭</button></div></Modal>}
  {newCollection&&<Modal title="创建共享集合" onDismiss={()=>{if(!busy&&!mutationLock.current)setNewCollection(false);}}><form className="dialog" onSubmit={e=>{e.preventDefault();void saveCollection();}}><h2>创建共享集合</h2><label>名称<input required maxLength={200} disabled={busy} value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label><label>集合类型<select disabled={busy} value={form.kind} onChange={e=>setForm({...form,kind:e.target.value})}><option value="course">课程集</option><option value="resource">资料集</option></select></label><PlainTextArea label="介绍" rows={3} disabled={busy} value={form.description} onChange={e=>setForm({...form,description:e.target.value})}/><ErrorMessage message={error}/><div className="actions"><button type="button" className="secondary" disabled={busy} onClick={()=>setNewCollection(false)}>取消</button><button disabled={busy||!form.name.trim()} type="submit">{busy?'正在创建…':'创建集合'}</button></div></form></Modal>}</>;
}
