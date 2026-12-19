import {createContext,useCallback,useContext,useEffect,useId,useLayoutEffect,useRef,useState,type FormEvent,type ReactNode} from 'react';
import {ImagePlus,X} from 'lucide-react';
import {
 $createImageNode,$isImageNode,activeEditor$,closeImageDialog$,imageDialogState$,openNewImageDialog$,
 rootEditor$,useCellValue,usePublisher,viewMode$,
} from '@mdxeditor/editor';
import {
 $createParagraphNode,$createRangeSelection,$getNodeByKey,$getRoot,$getSelection,$insertNodes,
 $isRangeSelection,$isRootOrShadowRoot,$setSelection,SKIP_DOM_SELECTION_TAG,
 type LexicalEditor,type RangeSelection,
} from 'lexical';
import {upload,type UploadPhase} from '../lib/api';
import {markdownImageUrl} from '../lib/markdownImageUrl';
import Modal from './Modal';
import './markdown-image-dialog.css';

type Source = 'file'|'url';
type Anchor = {editor:LexicalEditor;selection:RangeSelection|null};
type Launch = {anchor:Anchor;trigger:HTMLElement|null;files?:File[]};
type Activity = {
 phase:'preparing'|UploadPhase;
 progress:number|null;
 current:number;
 total:number;
};
type ImageFields = {src:string;altText:string;title:string};
const ACCEPT='image/avif,image/webp,image/jpeg,image/png,image/gif,image/bmp,image/tiff,image/heic,image/heif,image/x-icon,image/vnd.microsoft.icon,.avif,.webp,.jpg,.jpeg,.png,.gif,.bmp,.tif,.tiff,.heic,.heif,.ico';
const jobs = ['preparing','compressing','checking','uploading'] as const;
const jobText:Record<typeof jobs[number],string>={
 preparing:'正在检查图片',compressing:'正在编码图片 · AVIF',checking:'正在校验文件',uploading:'正在上传',
};
const imageFile=(file:File)=>/^image\//i.test(file.type)||/\.(avif|webp|jpe?g|png|gif|bmp|tiff?|heic|heif|ico|svgz?)$/i.test(file.name);
const svgFile=(file:File)=>/^image\/svg\b/i.test(file.type)||/\.svgz?$/i.test(file.name);
const batchLimit=10;

const ImageContext=createContext<{
 launch:{current:Launch|null};lossless:boolean;external:boolean;report:(text:string)=>void;
}|null>(null);
export function MarkdownImageControls({children,lossless,external=false}:{children:ReactNode;lossless:boolean;external?:boolean}){
 const launch=useRef<Launch|null>(null);
 const [notice,report]=useState('');
 return <ImageContext.Provider value={{launch,lossless,external,report}}>{children}
  <div className={notice?'markdown-image-notice':'sr-only'} role="status" aria-live="polite">{notice}</div>
 </ImageContext.Provider>;
}

// Snapshot a Lexical range rather than keep a live DOM selection over an async upload.
function capture(editor:LexicalEditor,range?:Range|null):Anchor{
 return {editor,selection:editor.read(()=>{
  const current=$getSelection();
  const selection=range?$createRangeSelection():$isRangeSelection(current)?current.clone():null;
  if(selection&&range)selection.applyDOMRange(range);
  if(selection&&!selection.isCollapsed()){
   selection.anchor.set(selection.focus.key,selection.focus.offset,selection.focus.type);
  }
  return selection;
 })};
}
function fileList(data:DataTransfer|null):File[]{
 if(!data)return [];
 // Browsers commonly expose the same file through items and files. Read one path only.
 const files=Array.from(data.files??[]);
 return (files.length?files:Array.from(data.items??[]).filter(item=>item.kind==='file')
  .map(item=>item.getAsFile()).filter((file):file is File=>file!==null)).filter(imageFile);
}
function dropCaret(event:DragEvent,root:HTMLElement):Range|null{
 const doc=root.ownerDocument;
 const direct=doc.caretRangeFromPoint?.(event.clientX,event.clientY);
 if(direct&&root.contains(direct.startContainer))return direct;
 const position=doc.caretPositionFromPoint?.(event.clientX,event.clientY);
 if(!position||!root.contains(position.offsetNode))return null;
 const range=doc.createRange();range.setStart(position.offsetNode,position.offset);range.collapse(true);return range;
}
export function MarkdownImageButton(){
 const context=useContext(ImageContext);
 const root=useCellValue(rootEditor$),active=useCellValue(activeEditor$);
 const open=usePublisher(openNewImageDialog$);
 return <button type="button" className="markdown-insert-image secondary"
  aria-haspopup="dialog" onMouseDown={event=>event.preventDefault()} onClick={event=>{
   const editor=active??root;if(!context||!editor)return;
   context.report('');
   context.launch.current={anchor:capture(editor),trigger:event.currentTarget};open();
  }}><ImagePlus size={17} aria-hidden="true"/><span>插入图片</span></button>;
}

export function MarkdownImageDialog(){
 const state=useCellValue(imageDialogState$),root=useCellValue(rootEditor$);
 const active=useCellValue(activeEditor$),mode=useCellValue(viewMode$);
 const open=usePublisher(openNewImageDialog$);
 const context=useContext(ImageContext);
 const launch=context?.launch;
 const report=context?.report;
 useEffect(()=>{
  const editable=root?.getRootElement();
  if(!root||!editable||!launch||!report||mode!=='rich-text'||state.type!=='inactive')return;
  function launchFiles(event:ClipboardEvent|DragEvent,files:File[],range?:Range|null){
   if(launch!.current)return;
   event.preventDefault();event.stopImmediatePropagation();
   const nested=active?.getRootElement();
   const editor=active&&event.target instanceof Node&&nested?.contains(event.target)?active:root!;
   if(range&&(!editor.getRootElement()?.contains(range.startContainer)))range=null;
   report!('');
   launch!.current={anchor:capture(editor,range),trigger:null,files};open();
  }
  function paste(event:ClipboardEvent){
   const files=fileList(event.clipboardData);if(!files.length)return;
   // Use the focus visible at the paste event. Lexical's selection snapshot
   // may still refer to the previous paragraph while selectionchange queues.
   const selection=editable!.ownerDocument.getSelection();
   const focus=selection?.focusNode;
   let caret:Range|null=null;
   if(focus&&editable!.contains(focus)){
    caret=editable!.ownerDocument.createRange();
    caret.setStart(focus,selection!.focusOffset);caret.collapse(true);
   }
   launchFiles(event,files,caret);
  }
  function dragover(event:DragEvent){
   const items=Array.from(event.dataTransfer?.items??[]).filter(item=>item.kind==='file');
   const hasImage=items.some(item=>!item.type||item.type.startsWith('image/'));
   // Some native drags only expose the Files marker until the actual drop.
   if(hasImage||(!items.length&&Array.from(event.dataTransfer?.types??[]).includes('Files'))){
    event.preventDefault();if(event.dataTransfer)event.dataTransfer.dropEffect='copy';
   }
  }
  function drop(event:DragEvent){
   const files=fileList(event.dataTransfer);if(files.length)launchFiles(event,files,dropCaret(event,editable!));
  }
  // Handle actual image file transfers before MDX sees them, leaving text and in-document
  // drags entirely with Lexical. No imageUploadHandler is installed on the MDX plugin.
  editable.addEventListener('paste',paste,true);
  editable.addEventListener('dragover',dragover,true);
  editable.addEventListener('drop',drop,true);
  return()=>{
   editable.removeEventListener('paste',paste,true);
   editable.removeEventListener('dragover',dragover,true);
   editable.removeEventListener('drop',drop,true);
  };
 },[root,active,mode,state.type,launch,report,open]);
 if(!context||state.type==='inactive')return null;
 const editing=state.type==='editing'?state:undefined;
 return <ImageForm key={editing?.nodeKey??'new'} launch={context.launch.current}
  edit={editing?{editor:active??root,nodeKey:editing.nodeKey,fields:editing.initialValues}:undefined}/>;
}

function ImageForm({launch,edit}:{
 launch:Launch|null;
 edit?:{editor:LexicalEditor|null;nodeKey:string;fields:Partial<ImageFields>};
}){
 const context=useContext(ImageContext)!;
 const close=usePublisher(closeImageDialog$);
 const title=edit?'编辑图片':'插入图片';
 const id=useId();
 const [source,setSource]=useState<Source>(edit?'url':'file');
 const [files,setFiles]=useState<File[]>(launch?.files??[]);
 const [url,setUrl]=useState(edit?.fields.src??'');
 const [alt,setAlt]=useState(edit?.fields.altText??'');
 const [tooltip,setTooltip]=useState(edit?.fields.title??'');
 const [activity,setActivity]=useState<Activity|null>(null);
 const [error,setError]=useState('');
 const [retry,setRetry]=useState(false);
 const [cancelled,setCancelled]=useState(false);
 const fileInput=useRef<HTMLInputElement>(null),fileButton=useRef<HTMLButtonElement>(null),urlInput=useRef<HTMLInputElement>(null),cancelButton=useRef<HTMLButtonElement>(null);
 const origin=useRef(document.activeElement);
 const request=useRef<AbortController|null>(null);
 const automatic=useRef(launch?.files);
 const uploaded=useRef(new Map<File,string>());
 const restore=useRef<{editor?:LexicalEditor;trigger?:HTMLElement|null}|null>(null);
 useEffect(()=>()=>{request.current?.abort();},[]);
 useLayoutEffect(()=>{
  if(automatic.current)cancelButton.current?.focus();
  else if(source==='url')urlInput.current?.focus();
  else fileButton.current?.focus();
 },[source]);
 useLayoutEffect(()=>()=>{
  if(!restore.current)return;
  const {editor,trigger}=restore.current;
  requestAnimationFrame(()=>{
   if(editor?.getRootElement()?.isConnected)editor.focus();
   else if(trigger?.isConnected)trigger.focus({preventScroll:true});
  });
 },[]);

 function dismiss(){
  request.current?.abort();request.current=null;
  if(activity)context.report('已取消图片上传，正文未添加图片。');
  restore.current={trigger:launch?.trigger??(origin.current instanceof HTMLElement?origin.current:null),
   editor:launch?.trigger?undefined:launch?.anchor.editor};
  context.launch.current=null;close();
 }
 function stop(){
  request.current?.abort();request.current=null;setActivity(null);setRetry(false);setCancelled(true);
 }
 function insert(fields:ImageFields[]){
  const editor=edit?.editor??launch?.anchor.editor;
  if(!editor?.getRootElement()?.isConnected)throw new Error('编辑器已关闭，请返回正文再插入。');
  let applied=false;
  editor.update(()=>{
   if(edit){
    const node=$getNodeByKey(edit.nodeKey);
    if(!$isImageNode(node))return;
    node.setSrc(fields[0].src);node.setAltText(fields[0].altText);node.setTitle(fields[0].title);
   }else{
    const old=launch?.anchor.selection;
    if(old&&$getNodeByKey(old.anchor.key))$setSelection(old.clone());
    else $getRoot().selectEnd();
    for(const field of fields){
     const node=$createImageNode(field);
     $insertNodes([node]);
     if($isRootOrShadowRoot(node.getParentOrThrow())){
      const paragraph=$createParagraphNode();node.replace(paragraph);paragraph.append(node);paragraph.selectEnd();
     }
    }
   }
   applied=true;
  },{discrete:true,tag:SKIP_DOM_SELECTION_TAG});
  if(!applied)throw new Error('图片位置已变化，请重新选择插入位置。');
  context.report(edit?'已更新图片。':fields.length===1?'已插入图片。':'已插入 '+fields.length+' 张图片。');
  restore.current={editor};
  context.launch.current=null;close();
 }
 function fields(src:string):ImageFields{return {src,altText:alt.trim(),title:tooltip.trim()};}
 const runUpload=useCallback(async(selected:File[])=>{
  if(request.current)return;
  setError('');setRetry(false);setCancelled(false);
  if(!selected.length){setError('请先选择一张图片。');return;}
  if(selected.length>batchLimit){setError('一次最多插入 '+batchLimit+' 张图片，请分批添加。');return;}
  if(selected.some(f=>!imageFile(f)||svgFile(f))){setError('请选择普通图片。插图不支持 SVG 或其他文件。');return;}
  const controller=new AbortController();request.current=controller;
  try{
   const destinations:ImageFields[]=[];
   for(const [position,file] of selected.entries()){
    const item={current:position+1,total:selected.length};
    const remember=uploaded.current.get(file);
    if(remember){destinations.push(fields(remember));continue;}
    let phase:Activity['phase']='preparing';
    const update=(progress:number|null)=>{if(request.current===controller)setActivity({phase,progress,...item});};
    update(null);
    const result=await upload(file,context.lossless,progress=>{
     // The existing uploader reports byte counts for XHR and confirmed chunks.
     // Image encoding itself has no such ratio, so keep that phase indeterminate.
     if(phase==='uploading'&&Number.isFinite(progress)&&progress>0)update(Math.min(100,progress));
    },controller.signal,undefined,undefined,next=>{phase=next;update(next==='uploading'?0:null);},false);
    if(controller.signal.aborted||request.current!==controller)return;
    const sourceUrl=markdownImageUrl(result.url);
    if(!sourceUrl||!['image/avif','image/webp'].includes(result.media_type))throw new Error('服务器未返回可插入的图片。');
    uploaded.current.set(file,sourceUrl);
    destinations.push(fields(sourceUrl));
   }
   if(request.current===controller&&!controller.signal.aborted)insert(destinations);
  }catch(cause){
   if(request.current===controller&&!controller.signal.aborted){
    const message=cause instanceof Error?cause.message:'';
    setError(/\p{Script=Han}/u.test(message)?message:'无法处理或上传图片。请确认图片能正常打开，然后重试。');setRetry(true);
   }
  }finally{if(request.current===controller){request.current=null;setActivity(null);}}
 // Use the latest form callback for explicit uploads. The once-only automatic
 // handoff below starts with empty optional alt/title values.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[alt,tooltip,context,edit,launch,close]);
 useEffect(()=>{
  // Delay auto-upload until the dialog is painted, with clean StrictMode setup.
  const timeout=window.setTimeout(()=>{
   const pending=automatic.current;automatic.current=undefined;
   if(pending)void runUpload(pending);
  },0);
  return()=>window.clearTimeout(timeout);
 },[runUpload]);

 function submit(event:FormEvent){
  event.preventDefault();event.stopPropagation();
  if(request.current)return;
  if(source==='file'){void runUpload(files);return;}
  const safe=markdownImageUrl(url,context.external,location.origin);
  setError('');setCancelled(false);
  if(!safe){
   setError(context.external?'请输入本站图片地址，或不含账户信息的公开 HTTPS 图片链接。不支持 SVG。':'请输入本站已上传图片的地址。');
   urlInput.current?.focus();return;
  }
  try{insert([fields(safe)]);}catch(cause){setError(cause instanceof Error?cause.message:'无法插入图片，请重试。');}
 }
 return <Modal title={title} className="markdown-image-modal" onDismiss={dismiss}>
  <form className="dialog markdown-image-form" onSubmit={submit} noValidate>
   <header className="markdown-image-header">
    <div><h2>{title}</h2><p>选择图片来源，也可以在正文中直接粘贴或拖入图片。</p></div>
    <button type="button" className="icon secondary" aria-label="关闭图片对话框" onClick={dismiss}><X size={20} aria-hidden="true"/></button>
   </header>
   <fieldset className="markdown-image-fields" disabled={!!activity}>
    <legend className="sr-only">图片信息</legend>
    <div className="markdown-image-sources" role="group" aria-label="图片来源">
     <button type="button" className="secondary" aria-pressed={source==='file'} onClick={()=>{setSource('file');setError('');setRetry(false);}}>本地图片</button>
     <button type="button" className="secondary" aria-pressed={source==='url'} onClick={()=>{setSource('url');setError('');setRetry(false);}}>图片链接</button>
    </div>
    {source==='file'?<div key="file" className="markdown-image-select-file" role="group" aria-label="选择图片">
     <input hidden ref={fileInput} aria-label="本地图片文件" type="file" accept={ACCEPT} multiple={!edit}
      onChange={event=>{setFiles(Array.from(event.target.files??[]));setError('');setRetry(false);setCancelled(false);}}/>
     <button type="button" ref={fileButton} className="secondary" aria-describedby={id+'-selected'} onClick={()=>fileInput.current?.click()}>选择图片文件</button>
     <small id={id+'-selected'} className="markdown-image-filename">{files.length===1?files[0].name:files.length>1?'已选择 '+files.length+' 张图片':'尚未选择图片'}</small>
    </div>:<label key="url" htmlFor={id+'-url'}>图片地址
     <input ref={urlInput} id={id+'-url'} inputMode="url" type="text" maxLength={2048} spellCheck={false} value={url}
      aria-describedby={id+'-url-help'} onChange={event=>{setUrl(event.target.value);setError('');}}/>
     <small id={id+'-url-help'}>{context.external?'支持本站图片和允许外站嵌入的公开 HTTPS 图片。显示失败时，请下载后上传。':'仅支持已上传至本站的图片。'}</small>
    </label>}
    <label htmlFor={id+'-alt'}>替代文字 <small>选填</small>
     <input id={id+'-alt'} maxLength={300} value={alt} onChange={event=>setAlt(event.target.value)} placeholder="描述图片内容，方便屏幕阅读器理解"/>
    </label>
    <label htmlFor={id+'-title'}>图片标题 <small>选填</small>
     <input id={id+'-title'} maxLength={160} value={tooltip} onChange={event=>setTooltip(event.target.value)} placeholder="鼠标悬停时显示"/>
    </label>
   </fieldset>
   {activity&&<div className="markdown-image-progress">
    <div role="status" aria-live="polite" id={id+'-progress'}>
     {jobText[activity.phase]}{activity.total>1?'（'+activity.current+'/'+activity.total+'）':''}
     {activity.phase==='uploading'&&activity.progress===100?' · 正在确认':null}
    </div>
    <div className="markdown-image-progress-track"><progress aria-labelledby={id+'-progress'} max={100} value={activity.progress??undefined}/>
     {activity.progress!==null&&<span>{Math.floor(activity.progress)}%</span>}</div>
   </div>}
   {cancelled&&<p className="markdown-image-cancelled" role="status">已取消上传，正文未添加图片。</p>}
   {error&&<p className="markdown-image-error" role="alert">{error}</p>}
   <footer className="markdown-image-actions">
    <button ref={cancelButton} type="button" className="secondary" onClick={activity?stop:dismiss}>{activity?'取消上传':'取消'}</button>
    <button type="submit" disabled={!!activity}>{activity?'正在处理…':retry?'重试上传':edit?'保存图片':'插入图片'}</button>
   </footer>
  </form>
 </Modal>;
}
