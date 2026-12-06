import UserAvatar from './UserAvatar';
import {retryAssetMedia} from '../lib/assetMedia';
import {useEffect,useMemo,useState} from 'react';
import Modal from './Modal';
import {ImagePlus,MessageCircle,Pencil,Reply,RotateCcw,Trash2,X} from 'lucide-react';
import {request,upload,type Asset} from '../lib/api';
import {ErrorMessage,Empty} from './ui';

type Comment={id:string;author_id:string;author_name:string;author_avatar_asset_id?:string|null;parent_id:string|null;body:string;deleted:boolean;purged?:boolean;created_at:string;images:Asset[]};
type PendingImage={id:string;file:File;progress:number;uploading:boolean;error:string;lossless:boolean};

export default function Discussion({classId,itemId,kind='class',userId,manage=false,compose=true}:{classId:string;itemId?:string;kind?:'class'|'course'|'resource';userId:string;manage?:boolean;compose?:boolean}){
 const [comments,setComments]=useState<Comment[]>([]),[body,setBody]=useState(''),[images,setImages]=useState<Asset[]>([]),[pending,setPending]=useState<PendingImage[]>([]),[reply,setReply]=useState<Comment|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[offset,setOffset]=useState(0),[more,setMore]=useState(false),[zoom,setZoom]=useState<string|null>(null),[lossless,setLossless]=useState(false),[editing,setEditing]=useState<Comment|null>(null),[editBody,setEditBody]=useState('');
 const commentsById=useMemo(()=>{
  const byId=new Map<string,Comment>();
  for(const comment of comments)if(!byId.has(comment.id))byId.set(comment.id,comment);
  return byId;
 },[comments]);
 const path=`/classes/${classId}/comments` as const;
 const uploading=pending.some(item=>item.uploading);

 async function load(start=0){
  try{
   const query=new URLSearchParams({target_kind:kind,offset:String(start),limit:'100'});
   if(itemId)query.set('item_id',itemId);
   const data=await request(`${path}?${query}`);
   setComments(old=>start?[...old,...data.items]:data.items);setOffset(start);setMore(data.items.length===100);
  }catch(e){setError((e as Error).message);}
 }
 useEffect(()=>{setComments([]);setReply(null);setPending([]);void load();},[classId,itemId,kind]);

 async function send(){
  setBusy(true);setError('');
  try{
   await request(path,'POST',{target_kind:kind,item_id:itemId,body,images:images.map(i=>i.id),parent_id:reply?.id});
   setBody('');setImages([]);setReply(null);await load();
  }catch(e){setError((e as Error).message);}
  finally{setBusy(false);}
 }

 function updatePending(id:string,value:Partial<PendingImage>){
  setPending(old=>old.map(item=>item.id===id?{...item,...value}:item));
 }
 async function uploadPending(item:PendingImage){
  updatePending(item.id,{progress:0,uploading:true,error:''});
  try{
   const asset=await upload(item.file,item.lossless,progress=>updatePending(item.id,{progress}));
   setImages(old=>[...old,asset]);
   setPending(old=>old.filter(value=>value.id!==item.id));
  }catch(e){
   updatePending(item.id,{uploading:false,error:(e as Error).message||'图片上传失败'});
  }
 }
 function attach(files:FileList|null){
  if(!files)return;
  setError('');
  const selected=Array.from(files);
  if(selected.length+images.length+pending.length>8){setError('每条评论最多 8 张图片。');return;}
  const created=selected.map(file=>({id:crypto.randomUUID(),file,progress:0,uploading:true,error:'',lossless}));
  setPending(old=>[...old,...created]);
  for(const item of created)void uploadPending(item);
 }

 return <div className="discussion">
  <div className="section-actions"><h2><MessageCircle size={20}/> 自由讨论</h2><span className="muted">交流思路，分享发现</span></div>
  <ErrorMessage message={error}/>
  {compose&&<div className="comment-compose">
   {reply&&<div className="reply-target"><UserAvatar name={reply.author_name} assetId={reply.author_avatar_asset_id} size={24}/>回复 {reply.author_name}<button className="icon" aria-label="取消回复" onClick={()=>setReply(null)}><X size={15}/></button></div>}
   <textarea aria-label="讨论内容" placeholder="有什么想和同学们讨论的？" rows={4} value={body} onChange={e=>setBody(e.target.value)}/>
   {images.length>0&&<div className="image-list">{images.map(image=><div key={image.id}><img crossOrigin="anonymous" onError={event=>retryAssetMedia(event.currentTarget)} src={image.url} alt="待发布图片"/><button className="icon" aria-label="移除图片" onClick={()=>setImages(old=>old.filter(i=>i.id!==image.id))}><X size={14}/></button></div>)}</div>}
   {pending.length>0&&<div className="pending-images" aria-live="polite">{pending.map(item=><div className="pending-image" key={item.id}><div><strong>{item.file.name}</strong><small>{item.error||`上传中 · ${Math.round(item.progress)}%`}</small></div>{item.uploading?<progress max={100} value={item.progress}/>:<button type="button" className="text-button" onClick={()=>void uploadPending(item)}>重试</button>}<button type="button" className="icon" aria-label={`移除${item.file.name}`} onClick={()=>setPending(old=>old.filter(value=>value.id!==item.id))}><X size={14}/></button></div>)}</div>}
   <div className="section-actions"><div className="actions"><label className="file-button"><ImagePlus size={17}/>添加图片<input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={busy||uploading} onChange={e=>{attach(e.target.files);e.currentTarget.value='';}}/></label><label className="checkbox"><input type="checkbox" checked={lossless} disabled={busy||uploading} onChange={e=>setLossless(e.target.checked)}/>无损 WebP</label></div><button disabled={busy||pending.length>0||(!body.trim()&&!images.length)} onClick={()=>void send()}>{busy?'正在发布…':pending.length?'等待图片上传':'发布讨论'}</button></div>
  </div>}
  <div className="comment-list">
   {comments.map(comment=>{const parent=comment.parent_id?commentsById.get(comment.parent_id):undefined,canManage=manage||comment.author_id===userId;return <article className={'comment '+(comment.parent_id?'comment-reply':'')} key={comment.id}><UserAvatar name={comment.author_name} assetId={comment.author_avatar_asset_id} size={36}/><div className="comment-content"><div className="section-actions"><strong>{comment.author_name}</strong><small className="muted">{new Date(comment.created_at).toLocaleString()}</small></div>{parent&&<p className="comment-quote">回复 {parent.author_name}：{parent.deleted?'评论已删除':parent.body.slice(0,100)}</p>}{editing?.id===comment.id?<div className="comment-edit"><textarea aria-label="编辑评论内容" rows={4} value={editBody} onChange={e=>setEditBody(e.target.value)}/><div className="actions"><button type="button" className="secondary" onClick={()=>{setEditing(null);setEditBody('');}}>取消</button><button type="button" disabled={busy||!editBody.trim()} onClick={async()=>{setBusy(true);setError('');try{await request(`${path}/${comment.id}`,'PATCH',{body:editBody,images:comment.images.map(image=>image.id)});setEditing(null);setEditBody('');await load();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}>保存修改</button></div></div>:<p className={comment.deleted?'muted':'comment-text'}>{comment.deleted?'此评论已删除':comment.body}</p>}<div className="image-list">{comment.images.map(image=><button key={image.id} className="image-preview" onClick={()=>setZoom(image.url)}><img crossOrigin="anonymous" onError={event=>retryAssetMedia(event.currentTarget)} src={image.url} alt={`${comment.author_name} 上传的图片`} loading="lazy"/></button>)}</div>{comment.deleted?canManage&&!comment.purged&&<div className="row-actions"><button className="text-button" onClick={async()=>{try{await request(`${path}/${comment.id}`,'PATCH',{deleted:false});await load();}catch(e){setError((e as Error).message);}}}><RotateCcw size={14}/>恢复</button></div>:<div className="row-actions">{compose&&<button className="text-button" onClick={()=>{setReply(comment);document.querySelector('.comment-compose textarea')?.scrollIntoView({behavior:'smooth',block:'center'});}}><Reply size={14}/>回复</button>}{comment.author_id===userId&&<button className="text-button" onClick={()=>{setEditing(comment);setEditBody(comment.body);}}><Pencil size={14}/>编辑</button>}{canManage&&<button className="text-button" title="移入回收站" onClick={async()=>{try{await request(`${path}/${comment.id}`,'PATCH',{deleted:true});await load();}catch(e){setError((e as Error).message);}}}><Trash2 size={14}/>删除</button>}</div>}</div></article>;})}
   {comments.length===0&&<Empty>还没有讨论，分享你的第一个问题或发现。</Empty>}
   {more&&<button className="secondary" onClick={()=>void load(offset+100)}>加载更多</button>}
  </div>
  {zoom&&<Modal title="讨论图片预览" variant="image" onDismiss={()=>setZoom(null)}><button className="icon" aria-label="关闭图片" onClick={()=>setZoom(null)}><X/></button><img crossOrigin="anonymous" onError={event=>retryAssetMedia(event.currentTarget)} src={zoom} alt="放大的讨论图片"/></Modal>}
 </div>;
}
