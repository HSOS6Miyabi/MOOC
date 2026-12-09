import './discussion.css';
import {randomUuid} from '../lib/uuid';
import UserAvatar,{UserIdentity,UserIdentityText} from './UserAvatar';
import {retryAssetMedia} from '../lib/assetMedia';
import {useContext,useEffect,useMemo,useRef,useState} from 'react';
import {LatestRequest} from '../lib/latestRequest';
import {discussionQuery,mergeDiscussionAttachments,mergeDiscussionComments,type DiscussionCursor} from '../lib/discussionPage';
import {NavigationGuardContext} from '../lib/navigationGuard';
import Modal from './Modal';
import {Paperclip,MessageCircle,Pencil,Reply,RotateCcw,Trash2,X} from 'lucide-react';
import {ApiError,request,upload,type Asset} from '../lib/api';
import {ErrorMessage,Empty} from './ui';

type Comment={id:string;author_id:string;author_name:string;author_username?:string|null;author_avatar_asset_id?:string|null;parent_id:string|null;parent?:{author_name:string;body:string;deleted:boolean}|null;body:string;deleted:boolean;purged?:boolean;created_at:string;images:Asset[]};
type DiscussionPage={items:Comment[];attachment_max_bytes:number;more:boolean;next_before:DiscussionCursor|null};
type PendingImage={id:string;file:File;asset?:Asset;progress:number;uploading:boolean;error:string;lossless:boolean;phase:'compressing'|'checking'|'uploading'|'processing'};

type DiscussionDraft={body:string;images:Asset[];reply:Comment|null;editing:Comment|null;editBody:string};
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
 const [loading,setLoading]=useState(true);
 const [attachmentLimit,setAttachmentLimit]=useState<number|null>(null);
 const active=useRef(false),requests=useRef(new LatestRequest()).current;
 const mutationLock=useRef(false),retryAction=useRef<(()=>Promise<void>)|null>(null);
 const uploads=useRef(new Map<string,AbortController>()).current;
 const composerRef=useRef<HTMLTextAreaElement>(null);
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

 async function readPage(signal:AbortSignal,before?:DiscussionCursor,commentId?:string){
  return request<DiscussionPage>(`${path}?${discussionQuery(kind,itemId,before,commentId)}`,'GET',undefined,signal);
 }
 async function load(before?:DiscussionCursor){
  if(!active.current)return;
  const controller=requests.begin();
  retryAction.current=null;setLoading(true);setError('');
  try{
   const data=await readPage(controller.signal,before);
   if(!requests.isCurrent(controller))return;
   setComments(old=>mergeDiscussionComments(old,data.items));
   setAttachmentLimit(data.attachment_max_bytes);
   setNextBefore(data.next_before);
   if(!before&&editing&&!data.items.some(comment=>comment.id===editing.id)){
    const draft=await readPage(controller.signal,undefined,editing.id);
    if(requests.isCurrent(controller))setComments(old=>mergeDiscussionComments(old,draft.items));
   }
  }catch(e){if(requests.isCurrent(controller)){retryAction.current=()=>load(before);setError((e as Error).message);}}
  finally{if(requests.isCurrent(controller))setLoading(false);}
 }
 async function refreshComment(id:string){
  if(!active.current)return;
  const controller=requests.begin();
  retryAction.current=null;setLoading(true);setError('');
  try{
   const data=await readPage(controller.signal,undefined,id);
   if(!requests.isCurrent(controller))return;
   setComments(old=>data.items.length?mergeDiscussionComments(old,data.items):old.filter(comment=>comment.id!==id));
   setAttachmentLimit(data.attachment_max_bytes);
  }catch(e){if(requests.isCurrent(controller)){retryAction.current=()=>refreshComment(id);setError('评论已保存，但未能刷新显示：'+(e as Error).message);}}
  finally{if(requests.isCurrent(controller))setLoading(false);}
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
 async function mutate(write:()=>Promise<string>){
  if(mutationLock.current||loading||!active.current)return;
  mutationLock.current=true;setBusy(true);setError('');retryAction.current=null;
  try{const id=await write();if(active.current)await refreshComment(id);}
  catch(e){if(active.current)setError((e as Error).message);}
  finally{mutationLock.current=false;if(active.current)setBusy(false);}
 }
 async function send(){
  if(busy||pending.length||(!body.trim()&&!images.length))return;
  await mutate(async()=>{
   const value=await request<{id:string}>(path,'POST',{target_kind:kind,item_id:itemId,body,images:images.map(i=>i.id),parent_id:reply?.id});
   draftSnapshot.current={...draftSnapshot.current,body:'',images:[],reply:null};setBody('');setImages([]);setReply(null);persistDraft();
   return value.id;
  });
 }
 async function saveEdit(comment:Comment){
  await mutate(async()=>{
   await request(`${path}/${comment.id}`,'PATCH',{body:editBody});
   clearEditing();return comment.id;
  });
 }
 async function setDeleted(comment:Comment,deleted:boolean){
  if(deleted&&editing?.id===comment.id&&editingChanged&&!window.confirm('删除此评论并放弃未保存的修改？'))return;
  await mutate(async()=>{
   await request(`${path}/${comment.id}`,'PATCH',{deleted});
   if(deleted&&editing?.id===comment.id)clearEditing();
   if(deleted&&reply?.id===comment.id){draftSnapshot.current={...draftSnapshot.current,reply:null};setReply(null);persistDraft();}
   return comment.id;
  });
 }

 function updatePending(id:string,value:Partial<PendingImage>){
  setPending(old=>old.map(item=>item.id===id?{...item,...value}:item));
 }
 async function uploadPending(item:PendingImage){
  if(uploads.has(item.id)||!active.current)return;
  const controller=new AbortController();
  uploads.set(item.id,controller);
  const current=()=>active.current&&uploads.get(item.id)===controller&&!controller.signal.aborted;
  updatePending(item.id,{progress:0,uploading:true,error:'',phase:item.asset?'processing':'uploading'});
  let asset=item.asset;
  try{
   if(!asset)asset=await upload(item.file,item.lossless,progress=>{if(current())updatePending(item.id,{progress});},controller.signal,attachmentLimit??undefined,classId,phase=>{if(current())updatePending(item.id,{phase,progress:0});});
   if(!current())return;
   if(asset.state==='processing')updatePending(item.id,{asset,phase:'processing',progress:100});
   for(let attempt=0;asset.state==='processing'&&attempt<120;attempt++){
    await new Promise(resolve=>setTimeout(resolve,1000));
    controller.signal.throwIfAborted();
    asset={...asset,...await request<Asset>(`/assets/${asset.id}/metadata`,'GET',undefined,controller.signal)};
   }
   if(asset.state==='failed')throw new Error('附件处理失败，请检查文件后重试。');
   if(asset.state!=='ready')throw new Error('附件尚未处理完成，请稍后重试。');
   const attachment={...asset,name:asset.name||item.file.name};
   if(!current())return;
   setImages(old=>mergeDiscussionAttachments(old,[attachment]));
   setPending(old=>old.filter(value=>value.id!==item.id));
  }catch(e){
   if(current()){
    const available=asset?.state==='processing'&&!(e instanceof ApiError&&[403,404,410].includes(e.status));
    updatePending(item.id,{asset:available?asset:undefined,uploading:false,error:(e as Error).message||'附件上传失败'});
   }
  }finally{if(uploads.get(item.id)===controller)uploads.delete(item.id);}
 }
 function removePending(id:string){
  const controller=uploads.get(id);
  uploads.delete(id);controller?.abort();
  setPending(old=>old.filter(value=>value.id!==id));
 }
 function attach(files:FileList|null){
  if(!files||busy||attachmentLimit===null)return;
  setError('');
  const selected=Array.from(files);
  if(selected.length+images.length+pending.length>8){setError('每条评论最多 8 个附件。');return;}
  const created:PendingImage[]=selected.map(file=>({id:randomUuid(),file,progress:0,uploading:true,error:'',lossless,phase:'uploading'}));
  setPending(old=>[...old,...created]);
  for(const item of created)void uploadPending(item);
 }

 return <div className="discussion">
  <div className="section-actions"><h2><MessageCircle size={20}/> 自由讨论</h2><span className="muted">交流思路，分享发现</span></div>
  <ErrorMessage message={error}/>
  {compose&&<div className="comment-compose">
   {reply&&<div className="reply-target"><UserIdentity name={reply.author_name} username={reply.author_username} assetId={reply.author_avatar_asset_id} size={24} prefix="回复 "/><button className="icon" aria-label="取消回复" disabled={busy} onClick={()=>setReply(null)}><X size={15}/></button></div>}
   <textarea ref={composerRef} aria-label="讨论内容" placeholder="有什么想和同学们讨论的？" rows={4} disabled={busy} value={body} onChange={e=>setBody(e.target.value)}/>
   {images.length>0&&<div className="image-list discussion-attachments">{images.map(image=><div className={(image.media_type==='image/avif'||image.media_type==='image/webp')?'discussion-image':'discussion-file'} key={image.id}>{(image.media_type==='image/avif'||image.media_type==='image/webp')?<img crossOrigin="anonymous" onError={event=>retryAssetMedia(event.currentTarget)} src={image.url} alt="待发布图片"/>:<a href={image.url} title={image.name||'附件'} target="_blank" rel="noreferrer"><Paperclip size={16}/><span>{image.name||'附件'}</span></a>}<button className="icon" aria-label="移除附件" disabled={busy} onClick={()=>setImages(old=>old.filter(i=>i.id!==image.id))}><X size={14}/></button></div>)}</div>}
   {pending.length>0&&<div className="pending-images" aria-live="polite">{pending.map(item=><div className="pending-image" key={item.id}><div><strong>{item.file.name}</strong><small>{item.error||(item.phase==='compressing'?(item.progress>0?`正在压缩媒体文件 · ${Math.round(item.progress)}%`:'正在压缩媒体文件…'):item.phase==='checking'?`正在校验文件 · ${Math.round(item.progress)}%`:item.phase==='processing'?'正在处理附件…':`上传中 · ${Math.round(item.progress)}%`)}</small></div>{item.uploading?<progress aria-label={item.phase==='compressing'?'媒体压缩':item.phase==='checking'?'文件校验':item.phase==='processing'?'附件处理':'附件上传'} max={100} value={item.phase==='uploading'||item.phase==='checking'||(item.phase==='compressing'&&item.progress>0)?item.progress:undefined}/>:<button type="button" className="text-button" onClick={()=>void uploadPending(item)}>重试</button>}<button type="button" className="icon" aria-label={`移除${item.file.name}`} onClick={()=>removePending(item.id)}><X size={14}/></button></div>)}</div>}
   <p className="attachment-limit-hint muted">{attachmentLimit===null?(loading?'正在读取附件限制…':'暂时无法读取附件限制，请重新加载讨论。'):`每个附件最多 ${attachmentLimit/1024/1024} MiB，每条讨论最多 8 个附件。图片和超限视频将自动压缩。`}</p>
   <div className="section-actions"><div className="actions"><label className="file-button" aria-disabled={busy||uploading||attachmentLimit===null}><Paperclip size={17}/>添加附件<input type="file" accept="image/*,video/*,.pdf,.docx,.pptx,.xlsx,.txt,.java,.zip,.vtt" multiple disabled={busy||uploading||attachmentLimit===null} onChange={e=>{attach(e.target.files);e.currentTarget.value='';}}/></label><label className="checkbox"><input type="checkbox" checked={lossless} disabled={busy||uploading} onChange={e=>setLossless(e.target.checked)}/>优先无损 AVIF</label></div><button disabled={busy||loading||pending.length>0||(!body.trim()&&!images.length)} onClick={()=>void send()}>{busy?'正在发布…':pending.length?'等待附件上传':'发布讨论'}</button></div>
  </div>}
  <div className="comment-list">
   {nextBefore&&<button className="secondary" disabled={loading||busy} onClick={()=>void load(nextBefore)}>{loading?'正在加载…':'加载更早的讨论'}</button>}
   {editing&&!loading&&(!commentsById.has(editing.id)||commentsById.get(editing.id)?.deleted)&&<div className="comment-edit"><p className="muted">此前编辑的评论已不可用。可以复制草稿内容，或放弃此次修改。</p><textarea aria-label="未保存的评论草稿" readOnly value={editBody} rows={4}/><button type="button" className="secondary" disabled={busy} onClick={()=>{if(window.confirm('确定放弃未保存的修改？'))clearEditing();}}>放弃修改</button></div>}
   {comments.map(comment=>{const parent=comment.parent_id?(commentsById.get(comment.parent_id)??comment.parent):undefined,canManage=manage||comment.author_id===userId;return <article className={'comment '+(comment.parent_id?'comment-reply':'')} key={comment.id}><UserAvatar name={comment.author_name} assetId={comment.author_avatar_asset_id} size={36}/><div className="comment-content"><div className="section-actions comment-heading"><UserIdentityText name={comment.author_name} username={comment.author_username} size={36}/><small className="muted">{new Date(comment.created_at).toLocaleString()}</small></div>{parent&&<p className="comment-quote">回复 {parent.author_name}：{parent.deleted?'评论已删除':parent.body.slice(0,100)}</p>}{editing?.id===comment.id&&!comment.deleted?<div className="comment-edit"><textarea aria-label="编辑评论内容" rows={4} disabled={busy} value={editBody} onChange={e=>setEditBody(e.target.value)}/><div className="actions"><button type="button" className="secondary" disabled={busy} onClick={()=>{if(editingChanged&&!window.confirm('评论尚未保存，是否放弃修改？'))return;clearEditing();}}>取消</button><button type="button" disabled={busy||loading||(!editBody.trim()&&!comment.images.length)} onClick={()=>void saveEdit(comment)}>保存修改</button></div></div>:<p className={comment.deleted?'muted':'comment-text'}>{comment.deleted?'此评论已删除':comment.body}</p>}<div className="image-list discussion-attachments">{comment.images.map(image=>(image.media_type==='image/avif'||image.media_type==='image/webp')?<button key={image.id} className="image-preview" onClick={()=>setZoom(image.url)}><img crossOrigin="anonymous" onError={event=>retryAssetMedia(event.currentTarget)} src={image.url} alt={`${comment.author_name} 上传的图片`} loading="lazy"/></button>:image.media_type?.startsWith('video/')?<video className="discussion-video" key={image.id} controls playsInline crossOrigin="anonymous" onError={event=>retryAssetMedia(event.currentTarget)} preload="metadata" src={image.url}/>:<a className="discussion-file" key={image.id} href={image.url} title={image.name||'附件'} target="_blank" rel="noreferrer"><Paperclip size={16}/><span>{image.name||'附件'}</span></a>)}</div>{comment.deleted?canManage&&!comment.purged&&<div className="row-actions"><button className="text-button" disabled={busy||loading} onClick={()=>void setDeleted(comment,false)}><RotateCcw size={14}/>恢复</button></div>:<div className="row-actions">{compose&&<button className="text-button" disabled={busy} onClick={()=>{setReply(comment);composerRef.current?.focus({preventScroll:true});composerRef.current?.scrollIntoView({behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'center'});}}><Reply size={14}/>回复</button>}{compose&&comment.author_id===userId&&<button className="text-button" disabled={busy} onClick={()=>{if(editing&&editing.id===comment.id)return;if(editing&&editBody!==editing.body&&!window.confirm('当前评论尚未保存，是否放弃修改？'))return;setEditing(comment);setEditBody(comment.body);}}><Pencil size={14}/>编辑</button>}{canManage&&<button className="text-button" title="移入回收站" disabled={busy||loading} onClick={()=>void setDeleted(comment,true)}><Trash2 size={14}/>删除</button>}</div>}</div></article>;})}
   {comments.length===0&&<Empty>{loading?'正在加载讨论…':error?'暂时无法读取讨论。':'还没有讨论，分享你的第一个问题或发现。'}</Empty>}{error&&!loading&&retryAction.current&&<button className="secondary" disabled={busy} onClick={()=>void retryAction.current?.()}>重新加载讨论</button>}
  </div>
  {zoom&&<Modal title="讨论图片预览" variant="image" onDismiss={()=>setZoom(null)}><button className="icon" aria-label="关闭图片" onClick={()=>setZoom(null)}><X/></button><img crossOrigin="anonymous" onError={event=>retryAssetMedia(event.currentTarget)} src={zoom} alt="放大的讨论图片"/></Modal>}
 </div>;
}
