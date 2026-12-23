import {waitForAssetReady} from '../lib/draftAsset';
import AdaptiveVideo from './AdaptiveVideo';
import {ResizableCourseVideo} from './EmbeddedViewportResize';
import './discussion.css';
import {randomUuid} from '../lib/uuid';
import UserAvatar,{UserIdentity,UserIdentityText} from './UserAvatar';
import {retryAssetMedia} from '../lib/assetMedia';
import {useContext,useEffect,useId,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {LatestRequest} from '../lib/latestRequest';
import {compareDiscussionComments,discussionQuery,mergeDiscussionAttachments,mergeDiscussionComments,type DiscussionCursor} from '../lib/discussionPage';
import {NavigationGuardContext} from '../lib/navigationGuard';
import Modal from './Modal';
import UploadPicker from './UploadPicker';
import {Paperclip,MessageCircle,Pencil,Reply,RotateCcw,Trash2,X} from 'lucide-react';
import {ApiError,request,upload,type Asset} from '../lib/api';
import {ErrorMessage,Empty} from './ui';

type Comment={id:string;author_id:string;author_name:string;author_username?:string|null;author_avatar_asset_id?:string|null;parent_id:string|null;parent?:{author_name:string;body:string;deleted:boolean}|null;body:string;deleted:boolean;purged?:boolean;created_at:string;images:Asset[]};
type DiscussionPage={items:Comment[];attachment_max_bytes:number;more:boolean;next_before:DiscussionCursor|null};
type ReadFailure={message:string;retry:()=>Promise<void>};
type PendingImage={id:string;file:File;asset?:Asset;progress:number;uploading:boolean;error:string;lossless:boolean;phase:'compressing'|'checking'|'uploading'|'processing'};

type DiscussionDraft={body:string;images:Asset[];reply:Comment|null;editing:Comment|null;editBody:string};

function DiscussionVideo({image}:{image:Asset}){
 return <ResizableCourseVideo label={'视频附件高度：'+(image.name||'视频附件')} className="discussion-video-frame">
  <AdaptiveVideo className="discussion-video" controls playsInline crossOrigin="anonymous" preload="metadata" src={image.url} codec={image.metadata?.codec}/>
 </ResizableCourseVideo>;
}
function DiscussionDraftFileName({name,url}:{name:string;url:string}){
 const id=useId(),nameRef=useRef<HTMLSpanElement>(null),linkRef=useRef<HTMLAnchorElement>(null),toggleRef=useRef<HTMLButtonElement>(null);
 const [expandedName,setExpandedName]=useState<string>(),[truncated,setTruncated]=useState(false);
 const expanded=expandedName===name;
 useLayoutEffect(()=>{
  if(expanded)return;
  const element=nameRef.current;if(!element)return;
  let active=true;
  const measure=()=>{
   if(!active)return;
   const clipped=element.scrollHeight>element.clientHeight+1;
   if(!clipped&&document.activeElement===toggleRef.current)linkRef.current?.focus({preventScroll:true});
   setTruncated(clipped);
  };
  measure();
  const observer=typeof ResizeObserver==='undefined'?undefined:new ResizeObserver(measure);
  observer?.observe(element);window.addEventListener('resize',measure);
  void document.fonts?.ready.then(measure);
  return ()=>{active=false;observer?.disconnect();window.removeEventListener('resize',measure);};
 },[name,expanded]);
 return <div className={'discussion-draft-name'+(expanded?' is-expanded':'')} onKeyDown={event=>{
  if(!expanded||event.key!=='Escape'||event.defaultPrevented||event.nativeEvent.isComposing)return;
  event.preventDefault();event.stopPropagation();setExpandedName(undefined);toggleRef.current?.focus({preventScroll:true});
 }}>
  <a ref={linkRef} href={url} title={name} target="_blank" rel="noreferrer"><Paperclip size={16}/><span id={id} ref={nameRef}>{name}</span></a>
  {(truncated||expanded)&&<button ref={toggleRef} className="text-button discussion-draft-name-toggle" type="button" aria-expanded={expanded} aria-controls={id} aria-describedby={id}
   onClick={()=>setExpandedName(expanded?undefined:name)}>{expanded?'收起完整文件名':'展开完整文件名'}</button>}
 </div>;
}
function readDraft(key:string):DiscussionDraft{
 const empty={body:'',images:[],reply:null,editing:null,editBody:''};
 try{
  const raw=localStorage.getItem(key);if(!raw)return empty;
  const value=JSON.parse(raw);
  return {...empty,...value,images:mergeDiscussionAttachments<Asset>([],(value.images||[]).map((image:Asset)=>({...image,url:'/api/v1/assets/'+image.id})))};
 }catch{return empty;}
}
type DiscussionProps={classId:string;itemId?:string;kind?:'class'|'course'|'resource';userId:string;manage?:boolean;compose?:boolean};
export default function Discussion(props:DiscussionProps){
 return <DiscussionThread key={JSON.stringify([props.classId,props.itemId,props.kind,props.userId])} {...props}/>;
}
function DiscussionThread({classId,itemId,kind='class',userId,manage=false,compose=true}:DiscussionProps){
 const navigation=useContext(NavigationGuardContext);
 const draftKey='smartcourse-discussion-draft:'+JSON.stringify([userId,classId,itemId??null,kind]);
 const [initialDraft]=useState(()=>readDraft(draftKey));
 const [comments,setComments]=useState<Comment[]>([]),[body,setBody]=useState(initialDraft.body),[images,setImages]=useState<Asset[]>(initialDraft.images),[pending,setPending]=useState<PendingImage[]>([]),[reply,setReply]=useState<Comment|null>(initialDraft.reply),[busy,setBusy]=useState(false),[error,setError]=useState(''),[nextBefore,setNextBefore]=useState<DiscussionCursor|null>(null),[zoom,setZoom]=useState<string|null>(null),[lossless,setLossless]=useState(false),[editing,setEditing]=useState<Comment|null>(initialDraft.editing),[editBody,setEditBody]=useState(initialDraft.editBody);
 const [loading,setLoading]=useState(true),[initialReady,setInitialReady]=useState(false),[readFailures,setReadFailures]=useState<Record<string,ReadFailure>>({}),[notice,setNotice]=useState(''),[postedId,setPostedId]=useState<string|null>(null);
 const [attachmentLimit,setAttachmentLimit]=useState<number|null>(null);
 const active=useRef(false),requests=useRef(new LatestRequest()).current;
 const mutationLock=useRef(false),latestBoundary=useRef<Comment|null>(null);
 const uploads=useRef(new Map<string,AbortController>()).current;
 const composerRef=useRef<HTMLTextAreaElement>(null);
 const pickerButtonRef=useRef<HTMLButtonElement>(null), composeRef=useRef<HTMLDivElement>(null);
 const qualityHintId=useId();
 const restoreAttachmentFocus=useRef<{origin:HTMLElement;kind:'picker'|'pending'|'attached'|'retry'|'remove-attached';id?:string}|null>(null);
 useLayoutEffect(()=>{
  const request=restoreAttachmentFocus.current;if(!request)return;
  restoreAttachmentFocus.current=null;
  const focused=document.activeElement;
  const initialPickerDisabled=request.kind==='pending'&&request.origin===pickerButtonRef.current&&pickerButtonRef.current.disabled;
  if(focused!==request.origin&&!(focused===document.body&&(!request.origin.isConnected||initialPickerDisabled)))return;
  const attached=request.kind==='attached'||request.kind==='remove-attached';
  const row=request.id?composeRef.current?.querySelector<HTMLElement>(`[data-discussion-${attached?'asset':'pending'}="${CSS.escape(request.id)}"]`):null;
  const retry=row?.querySelector<HTMLButtonElement>('[data-discussion-retry]');
  const target=request.kind==='remove-attached'?row?.querySelector<HTMLElement>('[data-discussion-remove-attached]'):
   request.kind==='attached'?row?.querySelector<HTMLElement>('a,button'):request.kind==='retry'?retry:request.kind==='pending'?(retry??row):null;
  (target??(!pickerButtonRef.current?.disabled?pickerButtonRef.current:null)??composerRef.current)?.focus();
 },[images,pending]);
 const commentsById=useMemo(()=>{
  const byId=new Map<string,Comment>();
  for(const comment of comments)if(!byId.has(comment.id))byId.set(comment.id,comment);
  return byId;
 },[comments]);
 const path=`/classes/${classId}/comments` as const;
 const uploading=pending.some(item=>item.uploading);
 const editingChanged=!!editing&&editBody!==editing.body;
 const draftSnapshot=useRef({body,images,reply,editing,editBody,pending,busy});draftSnapshot.current={body,images,reply,editing,editBody,pending,busy};
 function persistDraft(){
  const value=draftSnapshot.current;
  try{
   if(value.body||value.images.length||value.reply||value.editing)localStorage.setItem(draftKey,JSON.stringify({body:value.body,images:value.images,reply:value.reply,editing:value.editing,editBody:value.editBody}));
   else localStorage.removeItem(draftKey);
   return true;
  }catch{return !(value.body||value.images.length||value.reply||value.editing);}
 }
 useEffect(()=>{
  const timer=setTimeout(persistDraft,300);return()=>clearTimeout(timer);
 },[body,images,reply,editing,editBody]);
 useEffect(()=>{
  const leave=(event:BeforeUnloadEvent)=>{const value=draftSnapshot.current;if(value.busy||value.pending.length||!persistDraft()){event.preventDefault();event.returnValue='';}};
  window.addEventListener('beforeunload',leave);
  const unregister=navigation.register(()=>{const value=draftSnapshot.current;if(value.busy)return false;if(value.pending.length&&!window.confirm('尚有附件未上传完成，确定离开讨论？'))return false;return persistDraft()||window.confirm('浏览器无法保存讨论草稿，确定放弃未保存的内容？');});
  return()=>{unregister();window.removeEventListener('beforeunload',leave);persistDraft();};
 },[navigation,draftKey]);

 function rememberFailure(key:string,message:string,retry:()=>Promise<void>){
  setReadFailures(old=>({...old,[key]:{message,retry}}));
 }
 function clearFailure(key:string){
  setReadFailures(old=>{if(!old[key])return old;const next={...old};delete next[key];return next;});
 }
 function mergePage(data:DiscussionPage){
  setComments(old=>mergeDiscussionComments(old,data.items));
  setAttachmentLimit(data.attachment_max_bytes);
  setReadFailures(old=>{
   const next={...old};
   for(const row of data.items){delete next['comment:'+row.id];delete next['draft:'+row.id];}
   return next;
  });
 }
 async function readPage(signal:AbortSignal,before?:DiscussionCursor,commentId?:string){
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  if(signal.aborted)cancel();else signal.addEventListener('abort',cancel,{once:true});
  let timedOut=false;
  const timer=window.setTimeout(()=>{timedOut=true;cancel();},30000);
  try{return await request<DiscussionPage>(`${path}?${discussionQuery(kind,itemId,before,commentId)}`,'GET',undefined,controller.signal);}
  catch(e){if(timedOut)throw new Error('读取讨论超时，请重试。');throw e;}
  finally{window.clearTimeout(timer);signal.removeEventListener('abort',cancel);}
 }
 async function load(before?:DiscussionCursor){
  if(!active.current)return;
  const key=before?'older':'initial',controller=requests.begin();
  setLoading(true);
  try{
   const data=await readPage(controller.signal,before);
   if(!requests.isCurrent(controller))return;
   mergePage(data);setNextBefore(data.next_before);clearFailure(key);
   if(!before){
    latestBoundary.current=data.items[0]??null;setInitialReady(true);
    const editingId=draftSnapshot.current.editing?.id;
    if(editingId&&!data.items.some(comment=>comment.id===editingId)){
     try{
      const draft=await readPage(controller.signal,undefined,editingId);
      if(requests.isCurrent(controller)){mergePage(draft);clearFailure('draft:'+editingId);}
     }catch(e){if(requests.isCurrent(controller))rememberFailure('draft:'+editingId,'未能读取编辑中的评论：'+(e as Error).message,()=>refreshComment(editingId,true));}
    }
   }
  }catch(e){if(requests.isCurrent(controller))rememberFailure(key,(e as Error).message,()=>load(before));}
  finally{if(requests.isCurrent(controller))setLoading(false);}
 }
 async function refreshComment(id:string,draft=false){
  if(!active.current)return;
  const controller=requests.begin(),key=(draft?'draft:':'comment:')+id;
  setLoading(true);
  try{
   const data=await readPage(controller.signal,undefined,id);
   if(!requests.isCurrent(controller))return;
   mergePage(data);
   if(!data.items.length)setComments(old=>old.filter(comment=>comment.id!==id));
   clearFailure(key);
  }catch(e){if(requests.isCurrent(controller))rememberFailure(key,(draft?'未能读取编辑中的评论：':'评论已保存，但未能刷新显示：')+(e as Error).message,()=>refreshComment(id,draft));}
  finally{if(requests.isCurrent(controller))setLoading(false);}
 }
 async function refreshLatest(){
  if(!active.current)return;
  const controller=requests.begin(),previous=latestBoundary.current;
  setLoading(true);
  try{
   let before:DiscussionCursor|undefined,newest:Comment|null=null;
   do{
    const data=await readPage(controller.signal,before);
    if(!requests.isCurrent(controller))return;
    if(!before){newest=data.items[0]??null;if(!previous)setNextBefore(data.next_before);}
    mergePage(data);
    if(!previous||!data.next_before||data.items.some(row=>compareDiscussionComments(row,previous)<=0))break;
    before=data.next_before;
   }while(before);
   latestBoundary.current=newest??previous;clearFailure('latest');
  }catch(e){if(requests.isCurrent(controller))rememberFailure('latest','未能刷新最新讨论：'+(e as Error).message,refreshLatest);}
  finally{if(requests.isCurrent(controller))setLoading(false);}
 }
 async function retryFailedReads(){
  if(mutationLock.current||loading||!active.current)return;
  mutationLock.current=true;setBusy(true);
  try{for(const failure of Object.values(readFailures)){if(!active.current)break;await failure.retry();}}
  finally{mutationLock.current=false;if(active.current)setBusy(false);}
 }
 useEffect(()=>{
  active.current=true;
  void load();
  return()=>{active.current=false;requests.cancel();for(const controller of uploads.values())controller.abort();uploads.clear();};
 },[]);

 function clearEditing(){
  draftSnapshot.current={...draftSnapshot.current,editing:null,editBody:''};
  setEditing(null);setEditBody('');persistDraft();
 }
 async function mutate(write:()=>Promise<string>,message:string,publish=false){
  if(mutationLock.current||loading||!initialReady||!active.current)return;
  mutationLock.current=true;setBusy(true);setError('');setNotice('');setPostedId(null);
  try{
   const id=await write();
   if(active.current){
    setNotice(message);if(publish)setPostedId(id);
    await refreshComment(id);
    if(publish&&active.current)await refreshLatest();
   }
  }catch(e){if(active.current)setError((e as Error).message);}
  finally{mutationLock.current=false;if(active.current)setBusy(false);}
 }
 async function send(){
  if(busy||pending.length||(!body.trim()&&!images.length))return;
  await mutate(async()=>{
   const value=await request<{id:string}>(path,'POST',{target_kind:kind,item_id:itemId,body,images:images.map(i=>i.id),parent_id:reply?.id});
   draftSnapshot.current={...draftSnapshot.current,body:'',images:[],reply:null};setBody('');setImages([]);setReply(null);persistDraft();
   return value.id;
  },'评论已发布。',true);
 }
 async function saveEdit(comment:Comment){
  await mutate(async()=>{
   await request(`${path}/${comment.id}`,'PATCH',{body:editBody});
   clearEditing();return comment.id;
  },'评论已保存。');
 }
 async function setDeleted(comment:Comment,deleted:boolean){
  if(deleted&&editing?.id===comment.id&&editingChanged&&!window.confirm('删除此评论并放弃未保存的修改？'))return;
  await mutate(async()=>{
   await request(`${path}/${comment.id}`,'PATCH',{deleted});
   if(deleted&&editing?.id===comment.id)clearEditing();
   if(deleted&&reply?.id===comment.id){draftSnapshot.current={...draftSnapshot.current,reply:null};setReply(null);persistDraft();}
   return comment.id;
  },deleted?'评论已删除。':'评论已恢复。');
 }

 function updatePending(id:string,value:Partial<PendingImage>){
  setPending(old=>old.map(item=>item.id===id?{...item,...value}:item));
 }
 async function uploadPending(item:PendingImage,focusOwner?:HTMLElement,followInitialSelection=false){
  const currentFocusOwner=()=>focusOwner??(followInitialSelection
   ?composeRef.current?.querySelector<HTMLElement>('[data-discussion-pending="'+CSS.escape(item.id)+'"]'):null);
  if(uploads.has(item.id)||!active.current)return;
  const controller=new AbortController();
  uploads.set(item.id,controller);
  const current=()=>active.current&&uploads.get(item.id)===controller&&!controller.signal.aborted;
  updatePending(item.id,{progress:0,uploading:true,error:'',phase:item.asset?'processing':'uploading'});
  let asset=item.asset;
  try{
   if(!asset)asset=await upload(item.file,item.lossless,progress=>{if(current())updatePending(item.id,{progress});},controller.signal,attachmentLimit??undefined,classId,phase=>{if(current())updatePending(item.id,{phase,progress:0});},false);
   if(!current())return;
   if(asset.state==='processing')updatePending(item.id,{asset,phase:'processing',progress:100});
   asset=await waitForAssetReady(asset,controller.signal);
   if(asset.state==='failed')throw new Error('附件处理失败，请检查文件后重试。');
   if(asset.state!=='ready')throw new Error('附件尚未处理完成，请稍后重试。');
   if(asset.media_type.startsWith('video/')){
    if(attachmentLimit===null)throw new Error('附件大小限制尚未加载。');
    updatePending(item.id,{asset,phase:'compressing',progress:0});
    const {optimizeUploadedVideo}=await import('../lib/videoUploadOptimization');
    asset=await optimizeUploadedVideo(asset,attachmentLimit,progress=>{if(current())updatePending(item.id,{progress});},controller.signal,phase=>{if(current())updatePending(item.id,{phase,progress:0});});
   }
   const attachment={...asset,name:asset.name||item.file.name};
   if(!current())return;
   const owner=currentFocusOwner();
   if(owner&&document.activeElement===owner)restoreAttachmentFocus.current={origin:owner,kind:'attached',id:attachment.id};
   setImages(old=>mergeDiscussionAttachments(old,[attachment]));
   setPending(old=>old.filter(value=>value.id!==item.id));
  }catch(e){
   if(current()){
    const available=!!asset&&['processing','ready'].includes(asset.state)&&!(e instanceof ApiError&&[403,404,410].includes(e.status));
    const owner=currentFocusOwner();
    if(owner&&document.activeElement===owner)restoreAttachmentFocus.current={origin:owner,kind:'retry',id:item.id};
    updatePending(item.id,{asset:available?asset:undefined,uploading:false,error:(e as Error).message||'附件上传失败'});
   }
  }finally{if(uploads.get(item.id)===controller)uploads.delete(item.id);}
 }
 function retryPending(item:PendingImage,button:HTMLButtonElement){
  const row=button.closest<HTMLElement>('.pending-image');
  if(row&&document.activeElement===button){row.focus();void uploadPending(item,row);}
  else void uploadPending(item);
 }
 function removePending(id:string,button:HTMLButtonElement){
  if(document.activeElement===button)restoreAttachmentFocus.current={origin:button,kind:'picker'};
  const controller=uploads.get(id);
  uploads.delete(id);controller?.abort();
  setPending(old=>old.filter(value=>value.id!==id));
 }
 function removeAttached(id:string,button:HTMLButtonElement){
  if(document.activeElement===button){
   const index=images.findIndex(image=>image.id===id),neighbor=images[index+1]??images[index-1];
   restoreAttachmentFocus.current={origin:button,kind:neighbor?'remove-attached':'picker',id:neighbor?.id};
  }
  setImages(old=>old.filter(image=>image.id!==id));
 }
 function attach(files:File[],fromPicker=false){
  if(!files.length||busy||uploading||attachmentLimit===null)return;
  setError('');
  const selected=Array.from(files);
  if(selected.length+images.length+pending.length>8){setError('每条评论最多 8 个附件。');return;}
  const created:PendingImage[]=selected.map(file=>({id:randomUuid(),file,progress:0,uploading:true,error:'',lossless,phase:'uploading'}));
  const picker=pickerButtonRef.current;
  const first=fromPicker&&picker&&document.activeElement===picker?created[0]:undefined;
  if(first&&picker)restoreAttachmentFocus.current={origin:picker,kind:'pending',id:first.id};
  setPending(old=>[...old,...created]);
  for(const item of created)void uploadPending(item,undefined,item===first);
 }

 return <div className="discussion">
  <div className="section-actions"><h2><MessageCircle size={20}/> 自由讨论</h2><button type="button" className="secondary" disabled={busy||loading||!initialReady} onClick={()=>void refreshLatest()}>刷新最新讨论</button></div>
  <ErrorMessage message={error}/>
  {Object.entries(readFailures).map(([key,failure])=><ErrorMessage key={key} message={failure.message}/>)}
  {Object.keys(readFailures).length>0&&!loading&&<button type="button" className="secondary" disabled={busy} onClick={()=>void retryFailedReads()}>重新加载讨论</button>}
  {notice&&<div className="section-actions"><p className="notice" role="status">{notice}</p>{postedId&&commentsById.has(postedId)&&<button type="button" className="text-button" onClick={()=>{const el=document.getElementById('discussion-comment-'+postedId);el?.focus({preventScroll:true});el?.scrollIntoView({block:'center',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});}}>查看新评论</button>}</div>}
  {compose&&<div className="comment-compose" ref={composeRef} onDragOver={e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();e.dataTransfer.dropEffect=busy||uploading||attachmentLimit===null?'none':'copy';}}} onDrop={e=>{if(!e.dataTransfer.types.includes('Files'))return;e.preventDefault();if(!uploading)attach(Array.from(e.dataTransfer.files));}}>
   {reply&&<div className="reply-target"><UserIdentity name={reply.author_name} username={reply.author_username} assetId={reply.author_avatar_asset_id} size={24} prefix="回复 "/><button className="icon" aria-label="取消回复" disabled={busy} onClick={()=>setReply(null)}><X size={15}/></button></div>}
   <textarea ref={composerRef} aria-label="讨论内容" placeholder="有什么想和同学们讨论的？" rows={4} disabled={busy} value={body} onChange={e=>setBody(e.target.value)}/>
   {images.length>0&&<div className="image-list discussion-attachments">{images.map((image,index)=><div className={(image.media_type==='image/avif'||image.media_type==='image/webp')?'discussion-image':image.media_type?.startsWith('video/')?'discussion-video-attachment':'discussion-file'} key={image.id} data-discussion-asset={image.id}>{(image.media_type==='image/avif'||image.media_type==='image/webp')?<img crossOrigin="anonymous" onError={event=>retryAssetMedia(event.currentTarget)} src={image.url} alt="待发布图片"/>:image.media_type?.startsWith('video/')?<><DiscussionVideo image={image}/><a href={image.url} title={image.name||'视频附件'} target="_blank" rel="noreferrer">{image.name||'视频附件'}</a></>:<DiscussionDraftFileName name={image.name||'附件'} url={image.url}/>}<button type="button" className="icon" data-discussion-remove-attached aria-label={image.name?'移除附件：'+image.name:`移除第 ${index+1} 个附件`} disabled={busy} onClick={e=>removeAttached(image.id,e.currentTarget)}><X size={14}/></button></div>)}</div>}
   {pending.length>0&&<div className="pending-images" aria-live="polite">{pending.map(item=><div className="pending-image" key={item.id} tabIndex={-1} data-discussion-pending={item.id}><div><strong>{item.file.name}</strong><small>{item.error||(item.phase==='compressing'?(item.progress>0?`正在压缩媒体文件 · ${Math.round(item.progress)}%`:'正在压缩媒体文件…'):item.phase==='checking'?`正在校验文件 · ${Math.round(item.progress)}%`:item.phase==='processing'?'正在处理附件…':`上传中 · ${Math.round(item.progress)}%`)}</small></div>{item.uploading?<progress aria-label={item.phase==='compressing'?'媒体压缩':item.phase==='checking'?'文件校验':item.phase==='processing'?'附件处理':'附件上传'} max={100} value={item.phase==='uploading'||item.phase==='checking'||(item.phase==='compressing'&&item.progress>0)?item.progress:undefined}/>:<button type="button" className="text-button" data-discussion-retry onClick={e=>retryPending(item,e.currentTarget)}>重试</button>}<button type="button" className="icon" aria-label={`移除${item.file.name}`} onClick={e=>removePending(item.id,e.currentTarget)}><X size={14}/></button></div>)}</div>}
   <p className="attachment-limit-hint muted">{attachmentLimit===null?(loading?'正在读取附件限制…':'暂时无法读取附件限制，请重新加载讨论。'):`每个附件最多 ${attachmentLimit/1024/1024} MiB，每条讨论最多 8 个附件。图片和视频将自动压缩。`}</p>
   <div className="section-actions discussion-composer-actions"><div className="actions discussion-attachment-tools"><UploadPicker buttonRef={pickerButtonRef} label="讨论附件" inputLabel="选择或拖入附件" buttonLabel="选择或拖入附件" accept="image/*,video/*,.pdf,.docx,.pptx,.xlsx,.txt,.java,.zip,.vtt" multiple compact drop={false} disabled={busy||uploading||attachmentLimit===null} onFiles={files=>attach(files,true)}/><label className="checkbox discussion-quality-option" title="仅影响图片压缩，可能增大文件体积。"><input type="checkbox" aria-label="优先保留画质" aria-describedby={qualityHintId} checked={lossless} disabled={busy||uploading} onChange={e=>setLossless(e.target.checked)}/><span>优先保留画质</span><small id={qualityHintId}>仅图片</small></label></div><button disabled={busy||loading||!initialReady||pending.length>0||(!body.trim()&&!images.length)} onClick={()=>void send()}>{busy?'正在处理…':pending.length?'等待附件上传':'发布讨论'}</button></div>
  </div>}
  <div className="comment-list">
   {nextBefore&&<button className="secondary" disabled={loading||busy} onClick={()=>void load(nextBefore)}>{loading?'正在加载…':'加载更早的讨论'}</button>}
   {editing&&initialReady&&!loading&&!readFailures['draft:'+editing.id]&&(!commentsById.has(editing.id)||commentsById.get(editing.id)?.deleted)&&<div className="comment-edit"><p className="muted">此前编辑的评论已不可用。可以复制草稿内容，或放弃此次修改。</p><textarea aria-label="未保存的评论草稿" readOnly value={editBody} rows={4}/><button type="button" className="secondary" disabled={busy} onClick={()=>{if(window.confirm('确定放弃未保存的修改？'))clearEditing();}}>放弃修改</button></div>}
   {comments.map(comment=>{const parent=comment.parent_id?(commentsById.get(comment.parent_id)??comment.parent):undefined,canManage=manage||comment.author_id===userId;return <article className={'comment '+(comment.parent_id?'comment-reply':'')} key={comment.id} id={'discussion-comment-'+comment.id} tabIndex={-1}><UserAvatar name={comment.author_name} assetId={comment.author_avatar_asset_id} size={36}/><div className="comment-content"><div className="section-actions comment-heading"><UserIdentityText name={comment.author_name} username={comment.author_username} size={36}/><small className="muted">{new Date(comment.created_at).toLocaleString()}</small></div>{parent&&<p className="comment-quote">回复 {parent.author_name}：{parent.deleted?'评论已删除':parent.body.slice(0,100)}</p>}{editing?.id===comment.id&&!comment.deleted?<div className="comment-edit"><textarea aria-label="编辑评论内容" rows={4} disabled={busy} value={editBody} onChange={e=>setEditBody(e.target.value)}/><div className="actions"><button type="button" className="secondary" disabled={busy} onClick={()=>{if(editingChanged&&!window.confirm('评论尚未保存，是否放弃修改？'))return;clearEditing();}}>取消</button><button type="button" disabled={busy||loading||(!editBody.trim()&&!comment.images.length)} onClick={()=>void saveEdit(comment)}>保存修改</button></div></div>:<p className={comment.deleted?'muted':'comment-text'}>{comment.deleted?'此评论已删除':comment.body}</p>}<div className="image-list discussion-attachments">{comment.images.map(image=>(image.media_type==='image/avif'||image.media_type==='image/webp')?<button key={image.id} className="image-preview" onClick={()=>setZoom(image.url)}><img crossOrigin="anonymous" onError={event=>retryAssetMedia(event.currentTarget)} src={image.url} alt={`${comment.author_name} 上传的图片`} loading="lazy"/></button>:image.media_type?.startsWith('video/')?<DiscussionVideo key={image.id} image={image}/>:<a className="discussion-file" key={image.id} href={image.url} title={image.name||'附件'} target="_blank" rel="noreferrer"><Paperclip size={16}/><span>{image.name||'附件'}</span></a>)}</div>{comment.deleted?canManage&&!comment.purged&&<div className="row-actions"><button className="text-button" disabled={busy||loading} onClick={()=>void setDeleted(comment,false)}><RotateCcw size={14}/>恢复</button></div>:<div className="row-actions">{compose&&<button className="text-button" disabled={busy} onClick={()=>{setReply(comment);composerRef.current?.focus({preventScroll:true});composerRef.current?.scrollIntoView({behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'center'});}}><Reply size={14}/>回复</button>}{compose&&comment.author_id===userId&&<button className="text-button" disabled={busy} onClick={()=>{if(editing&&editing.id===comment.id)return;if(editing&&editBody!==editing.body&&!window.confirm('当前评论尚未保存，是否放弃修改？'))return;setEditing(comment);setEditBody(comment.body);}}><Pencil size={14}/>编辑</button>}{canManage&&<button className="text-button" title="移入回收站" disabled={busy||loading} onClick={()=>void setDeleted(comment,true)}><Trash2 size={14}/>删除</button>}</div>}</div></article>;})}
   {comments.length===0&&<Empty>{loading?'正在加载讨论…':!initialReady?'暂时无法读取讨论。':'还没有讨论，分享你的第一个问题或发现。'}</Empty>}
  </div>
  {zoom&&<Modal title="讨论图片预览" variant="image" onDismiss={()=>setZoom(null)}><button className="icon" aria-label="关闭图片" onClick={()=>setZoom(null)}><X/></button><img crossOrigin="anonymous" onError={event=>retryAssetMedia(event.currentTarget)} src={zoom} alt="放大的讨论图片"/></Modal>}
 </div>;
}
