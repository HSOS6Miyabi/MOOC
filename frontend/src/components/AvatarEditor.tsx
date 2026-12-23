import {useEffect,useId,useRef,useState,type PointerEvent} from 'react';
import {RotateCcw} from 'lucide-react';
import UploadPicker from './UploadPicker';
import Modal from './Modal';
import {ErrorMessage} from './ui';
import {avatarFile,cropRect,initialCrop,renderCrop,type Crop} from '../lib/avatarCrop';

export default function AvatarEditor({onClose,onSave,required=false,prompt,onLogout}:{onClose:()=>void;onSave:(file:File)=>Promise<void>;required?:boolean;prompt?:string;onLogout?:()=>void}){
 const [image,setImage]=useState<HTMLImageElement|null>(null),[crop,setCrop]=useState<Crop>(initialCrop);
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(false),[filename,setFilename]=useState('');
 const [selectionError,setSelectionError]=useState(''),selectionErrorId=useId();
 const generation=useRef(0),preview=useRef<HTMLCanvasElement>(null);
 const drag=useRef<{id:number;x:number;y:number;crop:Crop}|null>(null);
 const points=useRef(new Map<number,{x:number;y:number}>());
 const pinch=useRef<{distance:number;zoom:number}|null>(null);
 const latest=useRef({image,busy,loading});
 latest.current={image,busy,loading};
 useEffect(()=>{
  const canvas=preview.current;if(!canvas)return;
  const wheel=(event:WheelEvent)=>{
   if(!latest.current.image||latest.current.busy||latest.current.loading)return;
   event.preventDefault();
   const delta=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?canvas.clientHeight:1);
   setCrop(v=>({...v,zoom:Math.max(1,Math.min(4,v.zoom*Math.exp(-delta*.002)))}));
  };
  canvas.addEventListener('wheel',wheel,{passive:false});
  return()=>canvas.removeEventListener('wheel',wheel);
 },[image]);
 function end(e:PointerEvent<HTMLCanvasElement>){
  points.current.delete(e.pointerId);pinch.current=null;drag.current=null;
  const remaining=Array.from(points.current.entries())[0];
  if(remaining)drag.current={id:remaining[0],...remaining[1],crop};
 }
 const alive=useRef(true),imageUrl=useRef<string|null>(null);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;generation.current++;if(imageUrl.current){URL.revokeObjectURL(imageUrl.current);imageUrl.current=null;}};},[]);
 useEffect(()=>{if(!image||!preview.current)return;const frame=requestAnimationFrame(()=>{if(!preview.current)return;try{renderCrop(image,crop,preview.current);}catch(e){setError((e as Error).message);}});return()=>cancelAnimationFrame(frame);},[image,crop]);
 async function select(file?:File){
  if(!file||busy)return;
  const token=++generation.current;
  setError('');setSelectionError('');setLoading(true);drag.current=null;points.current.clear();pinch.current=null;
  try{
   if(!['image/jpeg','image/png','image/webp','image/avif'].includes(file.type)&&!(/\.(jpe?g|png|webp|avif)$/i.test(file.name)&&!file.type))throw new Error('请选择 JPEG、PNG、WebP 或 AVIF 图片。');
   if(!file.size)throw new Error('图片不能为空。');
   const url=URL.createObjectURL(file);
   try{
    const next=new Image();next.src=url;
    try{await next.decode();}catch{throw new Error('无法读取这张图片。请确认文件未损坏，再重新选择。');}
    if(next.naturalWidth<1||next.naturalHeight<1||next.naturalWidth*next.naturalHeight>32_000_000)throw new Error('图片像素数量超出限制。');
    if(alive.current&&generation.current===token){if(imageUrl.current)URL.revokeObjectURL(imageUrl.current);imageUrl.current=url;setFilename(file.name);setImage(next);setCrop(initialCrop);}
   }finally{if(imageUrl.current!==url)URL.revokeObjectURL(url);}
  }catch(e){if(alive.current&&generation.current===token)setSelectionError((e as Error).message||'无法读取图片。');}
  finally{if(alive.current&&generation.current===token)setLoading(false);}
 }
 function begin(e:PointerEvent<HTMLCanvasElement>){
  if(!image||busy||loading||e.button!==0)return;
  e.currentTarget.setPointerCapture(e.pointerId);
  points.current.set(e.pointerId,{x:e.clientX,y:e.clientY});
  if(points.current.size===2){
   const [a,b]=Array.from(points.current.values());
   pinch.current={distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y)),zoom:crop.zoom};drag.current=null;
  }else if(points.current.size===1)drag.current={id:e.pointerId,x:e.clientX,y:e.clientY,crop};
  e.preventDefault();
 }
 function move(e:PointerEvent<HTMLCanvasElement>){
  if(points.current.has(e.pointerId))points.current.set(e.pointerId,{x:e.clientX,y:e.clientY});
  if(pinch.current&&points.current.size>=2&&!busy&&!loading){
   const [a,b]=Array.from(points.current.values()),start=pinch.current;
   setCrop(v=>({...v,zoom:Math.max(1,Math.min(4,start.zoom*Math.hypot(a.x-b.x,a.y-b.y)/start.distance))}));return;
  }
  const start=drag.current;
  if(!image||!start||start.id!==e.pointerId||busy||loading)return;
  const rect=e.currentTarget.getBoundingClientRect(),{side}=cropRect(image.naturalWidth,image.naturalHeight,start.crop);
  const dx=(e.clientX-start.x)*side/rect.width,dy=(e.clientY-start.y)*side/rect.height;
  const clamp=(n:number)=>Math.max(0,Math.min(100,n));
  setCrop({...start.crop,x:image.naturalWidth>side?clamp(start.crop.x-dx*100/(image.naturalWidth-side)):50,y:image.naturalHeight>side?clamp(start.crop.y-dy*100/(image.naturalHeight-side)):50});
 }
 async function save(){
  if(!image||busy||loading)return;
  setBusy(true);setError('');setSelectionError('');
  try{await onSave(await avatarFile(image,crop));if(alive.current)onClose();}
  catch(e){if(alive.current)setError((e as Error).message);}
  finally{if(alive.current)setBusy(false);}
 }
 return <Modal title="裁剪头像" className={prompt?"avatar-editor-modal avatar-policy-modal":"avatar-editor-modal"} onDismiss={()=>{if(!busy&&!required)onClose();}}>
  <div className="dialog avatar-editor">
   <h2>裁剪头像</h2>{prompt&&<p className="avatar-policy-explanation" role="note">{prompt}</p>}<p className="muted">选择照片，调整缩放和位置。圆形区域为头像显示范围。</p>
   <UploadPicker label="头像图片" inputLabel="选择头像图片" buttonLabel={image?'更换图片':'选择或拖放图片'} accept="image/jpeg,image/png,image/webp,image/avif" drop disabled={busy}
    description="JPEG、PNG、WebP 或 AVIF" describedBy={selectionError?selectionErrorId:undefined}
    selectedSummary={filename?<><span className="avatar-filename" title={filename}>{filename}</span>{image&&<span> · {image.naturalWidth} × {image.naturalHeight} 像素</span>}</>:undefined}
    onFiles={files=>void select(files[0])}/>
   {selectionError&&<p id={selectionErrorId} className="error" role="alert"><span>{selectionError}</span>{image&&<> <span>已保留原图片和裁剪设置。</span></>}</p>}
   {loading&&<p role="status">正在读取图片…</p>}
   {image&&<><div className="avatar-crop-stage"><canvas ref={preview} width={512} height={512} aria-label="头像裁剪预览" onPointerDown={begin} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}/></div>
    <div className="avatar-crop-controls">
     <label>缩放 ({crop.zoom.toFixed(2)} 倍)<input type="range" min={1} max={4} step={.01} value={crop.zoom} disabled={busy||loading} onChange={e=>setCrop(v=>({...v,zoom:Number(e.target.value)}))}/></label>
     <label>水平位置<input type="range" min={0} max={100} value={crop.x} disabled={busy||loading} onChange={e=>setCrop(v=>({...v,x:Number(e.target.value)}))}/></label>
     <label>垂直位置<input type="range" min={0} max={100} value={crop.y} disabled={busy||loading} onChange={e=>setCrop(v=>({...v,y:Number(e.target.value)}))}/></label>
    </div><button type="button" className="text-button" disabled={busy||loading} onClick={()=>setCrop(initialCrop)}><RotateCcw size={15}/>重置裁剪</button>
   </>}
   <ErrorMessage message={error}/>
   <div className="actions">{required&&onLogout&&<button type="button" className="secondary" disabled={busy||loading} onClick={onLogout}>退出登录</button>}{!required&&<button type="button" className="secondary" disabled={busy} onClick={onClose}>{prompt?'稍后设置':'取消'}</button>}<button type="button" disabled={!image||busy||loading} onClick={()=>void save()}>{busy?'正在保存…':'保存头像'}</button></div>
  </div>
 </Modal>;
}
