import {ArrowDown,ArrowUp,ChevronDown,ChevronRight,FileCode,FileText,GripVertical,MoreHorizontal,Paperclip,Plus,Trash2,Video,X} from 'lucide-react';
import {lazy,Suspense,useCallback,useContext,useEffect,useId,useLayoutEffect,useRef,useState,type ComponentType,type CSSProperties,type ReactNode} from 'react';
import {upload,type Asset} from '../lib/api';
import type {CourseDraftAttachments} from '../lib/courseDraftAttachments';
import {BLOCK_LABEL,COURSE_ATTACHMENT_ACCEPT,COURSE_BLOCK_KINDS,isCourseAttachmentMedia,isCourseAttachmentName,MAX_CODE_FILES,MAX_COURSE_BLOCKS,makeCourseBlock,moveCourseBlock,unusedCourseCodeName,validCourseCodeFilename,courseCodeNamesConflict,courseCodeSyntax,courseRenameKeyAllowed,courseRenameContextAllowed,renameCourseCodeFile,
 type AuthorCourseBlock,type CourseCodeFile} from '../lib/courseBlocks';
import {enterEditorFocus,focusEditorText,hasEditorPopup} from './editorFocusMode';
import CodeHistoryControls from './CodeHistoryControls';
import {CodeFullscreen,CodeTools,CodeWorkspaceStage} from './CodeWorkspaceTools';
import CourseCodeRun,{useCourseRunDiagnostics} from './CourseCodeRun';
import {CurrentAvatarContext} from './UserAvatar';
import {makeCodeHistory} from '../lib/codeHistory';
import UploadPicker from './UploadPicker';
import {ErrorMessage} from './ui';

type AuthorMarkdownProps=React.ComponentProps<typeof import('./MarkdownEditor')['default']>&{externalImages?:boolean};
// Older shared editors ignore the option; ordinary course authoring opts in when supported.
const MarkdownEditor=lazy(async()=>({default:(await import('./MarkdownEditor')).default as ComponentType<AuthorMarkdownProps>}));
const VideoUpload=lazy(()=>import('./VideoUpload'));
const icons={markdown:FileText,video:Video,document:FileText,attachment:Paperclip,code:FileCode};
const dragType='application/x-smartcourse-course-block';
type BlockChange=(update:(blocks:AuthorCourseBlock[])=>AuthorCourseBlock[])=>void;
export type CourseBlockHistoryScope={collectionId:string;itemId?:string;draftUuid?:string;resetBlocks?:readonly AuthorCourseBlock[]};
type Props={historyScope?:CourseBlockHistoryScope;blocks:AuthorCourseBlock[];change:BlockChange;disabled:boolean;onTransfer:(active:boolean)=>void;invalidId?:string;externalImages?:boolean;attachments:CourseDraftAttachments};

function AssetReady({id,label,onRemove,disabled,attachments}:{id:string;label:string;onRemove:()=>void;disabled:boolean;attachments:CourseDraftAttachments}){
 const {asset,error}=attachments.get(id)??{};
 const state=asset?.state;
 return <div className="course-block-asset">
  <span role="status">{label}：<strong>{asset?.name||'已关联文件'}</strong> · {error?'状态读取失败':state==='ready'?'已就绪':state==='failed'?'处理失败':'正在准备'}</span>
  <div>
   {error&&<button type="button" className="secondary" disabled={disabled} onClick={()=>attachments.retry(id)}>重新检查</button>}
   <button type="button" className="secondary" disabled={disabled} onClick={onRemove}>取消关联</button>
  </div>
  {error&&<ErrorMessage message={error}/>}
 </div>;
}

function UploadBlockFile({label,accept,subtitle=false,ordinaryAttachment=false,onAsset,onBusy,disabled}:{label:string;accept?:string;subtitle?:boolean;ordinaryAttachment?:boolean;onAsset:(asset:Asset)=>void;onBusy:(busy:boolean)=>void;disabled:boolean}){
 const control=useRef<AbortController|null>(null);
 const pickerButton=useRef<HTMLButtonElement>(null),transferActions=useRef<HTMLDivElement>(null);
 const restorePicker=useRef(false);
 const [task,setTask]=useState<{file:File;percent:number;phase:string;failed:boolean}>();
 const [error,setError]=useState('');
 useEffect(()=>()=>{control.current?.abort();control.current=null;},[]);
 useLayoutEffect(()=>{
  if(task||!restorePicker.current)return;
  restorePicker.current=false;
  const button=pickerButton.current;
  if(!button||button.disabled||document.activeElement!==document.body)return;
  button.focus();revealIfCovered(button);
 },[task]);
 function finishTask(){
  // The removed transfer action must not leave keyboard focus on the page body.
  // An upload completing in the background must never move another control's focus.
  restorePicker.current=!!transferActions.current?.contains(document.activeElement);
  setTask(undefined);
 }
 function revealIfCovered(button:HTMLButtonElement){
  requestAnimationFrame(()=>{
   if(!button.isConnected||document.activeElement!==button)return;
   const save=button.closest('.course-author-page')?.querySelector('.course-author-save');
   if(!save)return;
   const r=button.getBoundingClientRect(),b=save.getBoundingClientRect();
   // A fixed save bar is not visible to native focus scrolling. Reveal only the
   // focused upload button if this actual local bar overlaps it.
   if(r.bottom>b.top&&r.top<b.bottom&&r.right>b.left&&r.left<b.right)
    button.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
  });
 }
 async function start(file:File){
  if(control.current||disabled)return;
  if(subtitle&&!file.name.toLowerCase().endsWith('.vtt')){setError('请选择 WebVTT（.vtt）字幕文件。');return;}
  if(ordinaryAttachment&&!isCourseAttachmentName(file.name)){setError('普通附件支持 TXT、Java 源文件或 ZIP。');return;}
  const ctrl=new AbortController();
  control.current=ctrl;onBusy(true);setError('');
  let phase='上传';
  const progress=(percent:number)=>{if(control.current===ctrl)setTask({file,phase,percent:Math.round(percent),failed:false});};
  progress(0);
  try{
   const result=await upload(file,false,progress,ctrl.signal,undefined,undefined,p=>{
    phase=p==='compressing'?'压缩':p==='checking'?'校验':'上传';progress(0);
   },!ordinaryAttachment);
   if(control.current!==ctrl||ctrl.signal.aborted)return;
   if(subtitle&&result.media_type!=='text/vtt')throw new Error('字幕格式无效。');
   if(ordinaryAttachment&&!isCourseAttachmentMedia(result.media_type))throw new Error('该文件不属于支持的普通附件类型。');
   finishTask();onAsset(result);
  }catch(e){if(control.current===ctrl){
   setError(ctrl.signal.aborted?'已取消上传，原文件未改变。':(e as Error).message||'上传失败。');
   setTask({file,phase,percent:0,failed:true});
  }}finally{if(control.current===ctrl){control.current=null;onBusy(false);}}
 }
 return <div className="course-block-file-field">
  <UploadPicker label={label} buttonLabel={subtitle?'选择字幕文件':ordinaryAttachment?'选择附件文件':'选择文档文件'}
   buttonRef={pickerButton} accept={accept} disabled={disabled||!!control.current} drop
   description={subtitle?'支持 WebVTT（.vtt）。选择或拖入单个字幕文件。':ordinaryAttachment?'支持 TXT、Java 源文件和 ZIP；学生只能下载，不会预览或运行。':'选择或拖入单个文档；文件大小与类型按系统限制校验。'}
   onFiles={files=>{if(files[0])void start(files[0]);}}/>
  {task&&<div className="upload-transfer">
   <div className="upload-transfer-meta"><span role="status">{task.file.name} · {task.failed?'未完成':task.phase+' '+task.percent+'%'}</span>
    {!task.failed&&<progress max={100} value={task.percent} aria-label={task.phase+'进度'}/>}
   </div>
   <div ref={transferActions} className="upload-transfer-actions" onFocus={event=>{
    if(event.target instanceof HTMLButtonElement)revealIfCovered(event.target);
   }}>{task.failed?<><button type="button" className="secondary" disabled={disabled} onClick={()=>void start(task.file)}>重试</button><button type="button" className="secondary" onClick={()=>{finishTask();setError('');}}>关闭提示</button></>:<button type="button" className="secondary" onClick={()=>control.current?.abort()}>取消上传</button>}</div>
  </div>}
  <ErrorMessage message={error}/>
 </div>;
}

function CourseCodeToolbarMore({children}:{children:ReactNode}){
 const id=useId(),host=useRef<HTMLDivElement>(null),opener=useRef<HTMLButtonElement>(null);
 const [open,setOpen]=useState(false),[above,setAbove]=useState(false),[room,setRoom]=useState(0);
 const [overlay,setOverlay]=useState<{side:'left'|'right';top:number;width:number;padding:number}|null>(null);
 const measure=useCallback(()=>{
  const trigger=opener.current;if(!trigger)return;
  const {top,bottom,left,right}=trigger.getBoundingClientRect(),viewport=window.visualViewport;
  const start=viewport?.offsetTop??0,end=start+(viewport?.height??window.innerHeight);
  const below=Math.max(0,end-bottom-8),before=Math.max(0,top-start-8);
  const useAbove=below<185&&before>below;
  // A 44px operation needs the menu's 12px padding and 2px border too.
  // In a very short viewport, use a side overlay only if it can fit one full control
  // and leave the ordinary trigger visible; otherwise keep the existing menu.
  const viewportHeight=end-start,inlineStart=viewport?.offsetLeft??0;
  const inlineEnd=inlineStart+(viewport?.width??window.innerWidth);
  const leftRoom=Math.floor(left-inlineStart-8),rightRoom=Math.floor(inlineEnd-right-8);
  if(Math.max(below,before)<58&&viewportHeight>=46&&Math.max(leftRoom,rightRoom)>=144){
   const edge=viewportHeight>=58?4:0,padding=viewportHeight>=58?2:0;
   setOverlay({side:leftRoom>=rightRoom?'left':'right',top:start+edge-top,width:Math.max(leftRoom,rightRoom),padding});
   setAbove(false);setRoom(Math.floor(viewportHeight-2*edge));return;
  }
  setOverlay(null);setAbove(useAbove);setRoom(Math.floor(useAbove?before:below));
 },[]);
 useEffect(()=>{
  if(!open)return;
  measure();
  const viewport=window.visualViewport;
  window.addEventListener('resize',measure);window.addEventListener('scroll',measure,true);
  viewport?.addEventListener('resize',measure);viewport?.addEventListener('scroll',measure);
  return()=>{window.removeEventListener('resize',measure);window.removeEventListener('scroll',measure,true);
   viewport?.removeEventListener('resize',measure);viewport?.removeEventListener('scroll',measure);};
 },[open,measure]);
 useEffect(()=>{
  if(!open)return;
  function outside(event:PointerEvent){
   if(event.target instanceof Node&&!host.current?.contains(event.target))setOpen(false);
  }
  document.addEventListener('pointerdown',outside);
  return()=>document.removeEventListener('pointerdown',outside);
 },[open]);
 return <div ref={host} className="course-code-more" data-open={open} data-above={above} data-overlay={open?overlay?.side:undefined}
  style={open?{'--course-code-menu-room':room+'px',...(overlay?{'--course-code-overlay-top':overlay.top+'px','--course-code-overlay-width':overlay.width+'px','--course-code-overlay-padding':overlay.padding+'px'}:{})} as CSSProperties:undefined}
  onBlur={event=>{
   if(open&&event.relatedTarget instanceof Node&&!event.currentTarget.contains(event.relatedTarget))setOpen(false);
  }} onKeyDown={event=>{
   if(!open||event.key!=='Escape'||event.defaultPrevented||
    (event.target instanceof Element&&event.target.closest('dialog[open]'))||!opener.current?.getClientRects().length)return;
   event.preventDefault();event.stopPropagation();opener.current.focus({preventScroll:true});setOpen(false);
  }}>
  <button ref={opener} type="button" className="secondary course-code-more-trigger" aria-label="更多代码工具" title="更多代码工具"
   aria-expanded={open} aria-controls={id} onClick={()=>{
     if(!open)measure();
     setOpen(!open);
   }}><MoreHorizontal size={18} aria-hidden="true"/></button>
  <div id={id} className="java-toolbar-actions" role="group" aria-label="代码工具">{children}</div>
 </div>;
}

function SourceFiles({block,update,disabled,historyScope,titleField}:{titleField:ReactNode;block:Extract<AuthorCourseBlock,{kind:'code'}>;update:(next:AuthorCourseBlock)=>void;disabled:boolean;historyScope?:CourseBlockHistoryScope}){
 const {userId}=useContext(CurrentAvatarContext);
 const previousBlock=historyScope?.resetBlocks?.find(previous=>previous.kind==='code'&&previous.id===block.id);
 const baseline=useRef(previousBlock?.kind==='code'?previousBlock:block).current;
 const itemKey=historyScope?.itemId?'item:'+historyScope.itemId:historyScope?.draftUuid?'draft:'+historyScope.draftUuid:'';
 const history=makeCodeHistory('author',itemKey?userId:undefined,[historyScope?.collectionId??'',itemKey,block.id],
  {files:baseline.files,entrypoint:baseline.entrypoint},'恢复本次打开该代码块时的所有文件与入口文件');
 const [selected,setSelected]=useState(0);
 const removalScope=JSON.stringify([history.identity,userId??null]);
 const [removal,setRemoval]=useState<{scope:string;items:{file:CourseCodeFile;index:number;restoreEntrypoint:boolean}[]}>({scope:removalScope,items:[]});
 const removed=removal.scope===removalScope&&!disabled?removal.items:[];
 const lastRemoved=removed.at(-1);
 const undoBlocked=!lastRemoved||block.files.length>=MAX_CODE_FILES||block.files.some(item=>courseCodeNamesConflict(item.name,lastRemoved.file.name));
 useEffect(()=>{setRemoval(previous=>previous.scope!==removalScope||disabled?{scope:removalScope,items:[]}:previous);},[removalScope,disabled]);
 const [nameEdit,setNameEdit]=useState<{index:number;value:string;original?:string}>();
 const [error,setError]=useState('');
 const editorId=useId(),opener=useRef<HTMLButtonElement|null>(null),tabs=useRef<HTMLDivElement>(null);
 const fileIds=useRef(new Map<string,string>());
 const index=Math.max(0,Math.min(selected,block.files.length-1)),file=block.files[index];
 const shell=useRef<HTMLDivElement>(null),stage=useRef<HTMLDivElement>(null),focusButton=useRef<HTMLButtonElement>(null);
 const focusScroll=useRef({x:0,y:0});
 const [focused,setFocused]=useState(false),[focusHeight,setFocusHeight]=useState<number>();
 useLayoutEffect(()=>{
  const root=shell.current,editorStage=stage.current;
  if(!focused||!root||!editorStage)return;
  const release=enterEditorFocus(root,editorStage,focusScroll.current,setFocusHeight);
  const focus=window.requestAnimationFrame(()=>focusEditorText(root));
  return()=>{
   window.cancelAnimationFrame(focus);release();
   window.requestAnimationFrame(()=>focusButton.current?.focus({preventScroll:true}));
  };
 },[focused]);

 useLayoutEffect(()=>{
  const strip=tabs.current,active=strip?.querySelector('.selected');
  if(!strip||!active)return;
  const show=()=>{
   const viewport=strip.getBoundingClientRect(),target=active.getBoundingClientRect();
   if(target.left<viewport.left)strip.scrollLeft-=viewport.left-target.left;
   else if(target.right>viewport.right)strip.scrollLeft+=target.right-viewport.right;
  };
  show();
  if(typeof ResizeObserver==='undefined')return;
  const observer=new ResizeObserver(show);observer.observe(strip);
  return()=>observer.disconnect();
 },[index,file?.name,block.files.length]);
 const editorKey=(f:CourseCodeFile)=>{
  let key=fileIds.current.get(f.name);
  if(!key){key=block.id+':'+crypto.randomUUID();fileIds.current.set(f.name,key);}
  return key;
 };
 function beginName(edit:{index:number;value:string},button:HTMLButtonElement){
  if(disabled)return;
  opener.current=button;setNameEdit({...edit,original:edit.index>=0?block.files[edit.index]?.name:undefined});setError('');
 }
 function finishName(focusSelected=false){
  const original=opener.current;opener.current=null;setNameEdit(undefined);setError('');
  requestAnimationFrame(()=>{
   if(focusSelected)tabs.current?.querySelector<HTMLButtonElement>('button[aria-pressed=true]')?.focus({preventScroll:true});
   else if(original?.isConnected)original.focus({preventScroll:true});
  });
 }
 function rename(){
  if(!nameEdit||disabled)return;
  const name=nameEdit.value.trim();
  if(!validCourseCodeFilename(name)||block.files.some((f,i)=>i!==nameEdit.index&&courseCodeNamesConflict(f.name,name))){
   setError('请输入有效且不重复的相对文件名。');return;
  }
  if(nameEdit.index<0){
   if(block.files.length>=MAX_CODE_FILES)return;
   setSelected(block.files.length);update({...block,files:[...block.files,{name,content:''}]});
   finishName(true);return;
  }
  const prior=block.files[nameEdit.index];
  if(!prior||prior.name!==nameEdit.original){setError('文件已变化，请重新选择。');return;}
  const renamed=renameCourseCodeFile(block.files,prior.name,name,block.entrypoint);
  if(!renamed){setError('请输入有效且不重复的相对文件名。');return;}
  const key=editorKey(prior);
  fileIds.current.delete(prior.name);fileIds.current.set(name,key);
  update({...block,...renamed});
  finishName(true);
 }
 function remove(){
  if(!file||block.files.length===1||disabled)return;
  if(file.content.trim()&&!window.confirm('移除此源码文件？该文件将从当前草稿中移除。'))return;
  const wasEntrypoint=block.entrypoint===file.name;
  setRemoval({scope:removalScope,items:[...removed,{file:{...file},index,restoreEntrypoint:wasEntrypoint}].slice(-MAX_CODE_FILES)});
  fileIds.current.delete(file.name);
  update({...block,files:block.files.filter((_,i)=>i!==index),entrypoint:wasEntrypoint?undefined:block.entrypoint});
  setSelected(Math.min(index,block.files.length-2));finishName(true);
 }
 function undoRemovedFile(){
  if(disabled||undoBlocked||!lastRemoved)return;
  const files=block.files.slice(),restoredIndex=Math.min(lastRemoved.index,files.length);
  files.splice(restoredIndex,0,lastRemoved.file);
  update({...block,files,entrypoint:lastRemoved.restoreEntrypoint&&!block.entrypoint?lastRemoved.file.name:block.entrypoint});
  setSelected(restoredIndex);setRemoval({scope:removalScope,items:removed.slice(0,-1)});finishName(true);
 }
 const diagnostics=useCourseRunDiagnostics(block.files,file);
 const language=file?courseCodeSyntax(file,block.language):'plaintext';
 return <>
  <div className="course-code-meta">{titleField}
   {file&&!focused&&<label>入口文件（可选）<select value={block.entrypoint??''} disabled={disabled} onChange={e=>{setRemoval({scope:removalScope,items:removed.map(item=>({...item,restoreEntrypoint:false}))});update({...block,entrypoint:e.currentTarget.value||undefined});}}>
    <option value="">未指定</option>{block.files.map(f=><option key={editorKey(f)} value={f.name}>{f.name}</option>)}
   </select></label>}
  </div>
 <div ref={shell} className={'course-block-code'+(focused?' java-file-workspace java-editor-focus-mode':'')}
  role={focused?'dialog':undefined} aria-modal={focused||undefined} aria-label={focused?'代码编辑器全屏模式':undefined}
  onKeyDownCapture={event=>{
   if(!focused||event.key!=='Escape'||event.defaultPrevented||event.nativeEvent.isComposing||event.keyCode===229||
    (event.target instanceof Element&&event.target.closest('dialog[open],.java-static-diagnostics-panel,.course-code-more[data-open="true"],.course-code-rename'))||
    hasEditorPopup(shell.current))return;
   const root=shell.current;
   requestAnimationFrame(()=>{if(root?.isConnected&&!hasEditorPopup(root))setFocused(false);});
  }}>
  {lastRemoved&&<div className="notice section-actions" role="status"><span>已移除 {lastRemoved.file.name}</span><button type="button" className="text-button" disabled={undoBlocked} onClick={undoRemovedFile}>撤销移除</button></div>}
  <div className="java-files-toolbar course-code-toolbar">
   <div className="code-tabs course-code-file-tabs" ref={tabs} role="group" aria-label="代码文件">
    {block.files.map((f,i)=><div key={editorKey(f)} className={i===index?'selected':''}>
     <button type="button" aria-pressed={i===index} aria-keyshortcuts={!disabled?'F2':undefined} title={f.name}
      onClick={()=>{setSelected(i);setNameEdit(undefined);setError('');}}
      onKeyDown={e=>{if(courseRenameKeyAllowed(e,disabled)){e.preventDefault();setSelected(i);beginName({index:i,value:f.name},e.currentTarget);}}}
      onContextMenu={e=>{if(courseRenameContextAllowed(e,disabled)){e.preventDefault();setSelected(i);beginName({index:i,value:f.name},e.currentTarget);}}}>
      <FileCode size={14} className="java-file-type-icon" aria-hidden="true"/><span>{f.name}</span>
     </button>
     {i===index&&!disabled&&<button type="button" aria-label={'重命名 '+f.name} title="重命名 (F2)"
      onClick={e=>beginName({index:i,value:f.name},e.currentTarget)} aria-keyshortcuts="F2"
      onKeyDown={e=>{if(courseRenameKeyAllowed(e,disabled)){e.preventDefault();beginName({index:i,value:f.name},e.currentTarget);}}}><MoreHorizontal size={15} aria-hidden="true"/></button>}
     {i===index&&!disabled&&block.files.length>1&&<button type="button" aria-label={'移除 '+f.name} title="移除文件" onClick={remove}>
      <X size={14} aria-hidden="true"/></button>}
    </div>)}
   </div>
   <button type="button" className="java-new-file" aria-label="新建文件" title="新建文件"
    aria-expanded={nameEdit?.index===-1} aria-controls={nameEdit?.index===-1?editorId:undefined}
    disabled={disabled||block.files.length>=MAX_CODE_FILES}
    onClick={e=>beginName({index:-1,value:unusedCourseCodeName(block.files)},e.currentTarget)}>
    <Plus size={18} aria-hidden="true"/><span className="java-toolbar-button-text">新建文件</span>
   </button>
   {!disabled&&file&&historyScope?.collectionId&&<CourseCodeRun report={diagnostics.report} collectionId={historyScope.collectionId} files={block.files}
    file={block.files.find(f=>f.name===block.entrypoint)??file}/>}
   <CourseCodeToolbarMore>
    <CodeTools history={<CodeHistoryControls config={history} value={{files:block.files,entrypoint:block.entrypoint}} disabled={disabled}
     validate={next=>next.files.length>0&&next.files.length<=MAX_CODE_FILES&&next.files.every((item,i)=>validCourseCodeFilename(item.name)&&
      !next.files.slice(0,i).some(early=>courseCodeNamesConflict(early.name,item.name)))}
     apply={next=>{if(!disabled){const same=next.files.findIndex(item=>item.name===file?.name);setSelected(Math.max(0,same));setNameEdit(undefined);setError('');setRemoval({scope:removalScope,items:[]});
      update({...block,files:next.files.slice(),entrypoint:next.entrypoint});}}}/>}
    diagnostics={diagnostics.button} preferences={file?{codeLanguage:language!=='plaintext',canEdit:!disabled,canRename:!disabled}:undefined}/>
   </CourseCodeToolbarMore>
   {file&&<CodeFullscreen buttonRef={focusButton} focused={focused} toggle={()=>{
    if(!focused){focusScroll.current={x:window.scrollX,y:window.scrollY};setNameEdit(undefined);opener.current=null;}
    setFocused(!focused);
   }}/>}
  </div>
  {diagnostics.panel}
  {file&&nameEdit&&<div className="course-code-commands" data-editing="true">
   <div id={editorId} className="course-code-rename">
    <label>文件名<input key={nameEdit.index} autoFocus value={nameEdit.value} disabled={disabled}
     aria-invalid={!!error} aria-describedby={error?editorId+'-error':undefined}
     onChange={e=>{setNameEdit({...nameEdit,value:e.currentTarget.value});setError('');}}
     onKeyDown={e=>{if(e.nativeEvent.isComposing||e.keyCode===229)return;if(e.key==='Enter'){e.preventDefault();e.stopPropagation();rename();}
      else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();finishName();}}}/></label>
    <button type="button" className="secondary" disabled={disabled} onClick={rename}>{nameEdit.index<0?'创建':'保存'}</button>
    <button type="button" className="secondary" onClick={()=>finishName()}>取消</button>
    {error&&<small id={editorId+'-error'} className="error" role="alert">{error}</small>}
   </div>
  </div>}
  {file&&<CodeWorkspaceStage stage={stage} diagnostics={diagnostics.snapshot} diagnosticJump={diagnostics.jump} value={file.content} documentKey={editorKey(file)} filename={file.name} readOnly={disabled}
    language={language} label={`源码：${file.name}`} fitHeight={focused?focusHeight:undefined}
    onChange={content=>{if(!disabled)update({...block,files:block.files.map((f,i)=>i===index?{...f,content}:f)});}}/>}
  <small className="muted">读者可查看这组文件，不会在课程页面自动执行代码。</small>
 </div></>;
}

function BlockVideo({block,update,active,disabled,onBusy,attachments}:{block:Extract<AuthorCourseBlock,{kind:'video'}>;update:(next:AuthorCourseBlock)=>void;active:boolean;disabled:boolean;onBusy:(busy:boolean)=>void;attachments:CourseDraftAttachments}){
 const [mode,setMode]=useState<'file'|'link'>(block.url?'link':'file'),[uploader,setUploader]=useState(false);
 function changeMode(next:'file'|'link'){
  if(next===mode||disabled)return;
  if((mode==='file'?block.asset_id:block.url?.trim())&&!window.confirm('更换视频来源会移除草稿中的旧来源，原文件不会被删除。继续吗？'))return;
  setMode(next);update({...block,asset_id:undefined,url:undefined});
 }
 return <div className="course-block-video">
  <label className="course-video-source">视频来源<select value={mode} disabled={disabled} onChange={e=>changeMode(e.currentTarget.value==='link'?'link':'file')}>
   <option value="file">上传视频文件</option><option value="link">播放链接</option>
  </select></label>
  {mode==='link'?<label>视频播放链接<input type="url" inputMode="url" placeholder="https://…" value={block.url??''} disabled={disabled} onChange={e=>update({...block,asset_id:undefined,url:e.currentTarget.value})}/></label>:<>
   {block.asset_id&&<AssetReady attachments={attachments} key={block.asset_id} id={block.asset_id} label="视频文件" disabled={disabled}
    onRemove={()=>update({...block,asset_id:undefined})}/>}
   <button type="button" className="secondary" aria-expanded={uploader} disabled={disabled} onClick={()=>setUploader(v=>!v)}>
    {uploader?'收起视频上传':block.asset_id?'更换视频文件':'选择视频文件'}</button>
   {uploader&&<div inert={disabled&&!active}><Suspense fallback={<p role="status">正在载入视频上传…</p>}>
    <VideoUpload onAsset={asset=>update({...block,asset_id:asset.id,url:undefined})} onBusy={onBusy}/>
   </Suspense></div>}
  </>}
  <details className="course-block-subtitle" open={block.subtitle_asset_id?true:undefined} onToggle={e=>{if(active)e.currentTarget.open=true;}}>
   <summary>字幕（可选）</summary>
   {block.subtitle_asset_id&&<AssetReady attachments={attachments} key={block.subtitle_asset_id} id={block.subtitle_asset_id} label="字幕" disabled={disabled}
    onRemove={()=>update({...block,subtitle_asset_id:undefined})}/>}
   <UploadBlockFile label={block.subtitle_asset_id?'更换 WebVTT 字幕':'上传 WebVTT 字幕'} subtitle accept=".vtt,text/vtt" disabled={disabled&&!active}
    onBusy={onBusy} onAsset={asset=>update({...block,subtitle_asset_id:asset.id})}/>
  </details>
 </div>;
}

export default function CourseBlocksEditor({historyScope,blocks,change,disabled,onTransfer,invalidId,externalImages=false,attachments}:Props){
 const [opened,setOpened]=useState(()=>new Set(blocks.slice(0,1).map(b=>b.id)));
 const [visited,setVisited]=useState(()=>new Set(blocks.slice(0,1).map(b=>b.id)));
 const [over,setOver]=useState(''),[announcement,setAnnouncement]=useState('');
 const [transfer,setTransfer]=useState<string|null>(null),dragged=useRef('');
 useEffect(()=>{
  if(!invalidId)return;
  setOpened(s=>new Set(s).add(invalidId));setVisited(s=>new Set(s).add(invalidId));
  const id=requestAnimationFrame(()=>{
   const el=document.getElementById('course-block-'+invalidId);
   el?.focus();
  });
  return()=>cancelAnimationFrame(id);
 },[invalidId]);
 function add(kind:AuthorCourseBlock['kind']){
  if(disabled||blocks.length>=MAX_COURSE_BLOCKS)return;
  const block=makeCourseBlock(kind);
  change(list=>[...list,block]);
  setOpened(s=>new Set(s).add(block.id));setVisited(s=>new Set(s).add(block.id));
  setAnnouncement(`已添加${BLOCK_LABEL[kind]}块。`);
  requestAnimationFrame(()=>document.getElementById('course-block-'+block.id)?.focus());
 }
 function move(from:string,to:string){
  if(disabled||!to||from===to)return;
  const block=blocks.find(b=>b.id===from);
  if(!block)return;
  change(list=>moveCourseBlock(list,from,to));
  setAnnouncement(`${block.title||BLOCK_LABEL[block.kind]}已移动到第 ${blocks.findIndex(b=>b.id===to)+1} 位。`);
 }
 function remove(block:AuthorCourseBlock){
  if(disabled)return;
  const populated=block.kind==='markdown'?!!block.markdown.trim():block.kind==='code'?block.files.some(f=>f.content.trim()):
   !!block.asset_id||block.kind==='video'&&!!(block.url?.trim()||block.subtitle_asset_id);
  if(populated&&!window.confirm('从当前草稿移除此内容块？已上传的源文件不会被删除。'))return;
  change(list=>list.filter(b=>b.id!==block.id));setAnnouncement(`已移除${BLOCK_LABEL[block.kind]}块。`);
 }
 function update(next:AuthorCourseBlock){change(list=>list.map(b=>b.id===next.id?next:b));}
 return <section className="course-composer" aria-label="内容编排">
  <div className="course-composer-heading"><div><h3>内容编排</h3><p className="muted">可组合多块正文、视频、文档、普通附件和代码，拖动手柄或用上移、下移调整顺序。</p></div>
   <div className="course-add-blocks" role="group" aria-label="添加内容块">{COURSE_BLOCK_KINDS.map(kind=>{
    const Icon=icons[kind];
    return <button type="button" className="secondary" key={kind} disabled={disabled||blocks.length>=MAX_COURSE_BLOCKS} onClick={()=>add(kind)}><Icon size={16} aria-hidden="true"/> 添加{BLOCK_LABEL[kind]}</button>;
   })}</div></div>
  <div className="course-composer-announcement" role="status">{announcement}</div>
  {!blocks.length&&<p className="course-composer-empty">还没有内容块。选择上方任意一种开始编辑。</p>}
  <ol className="course-blocks-list">{blocks.map((block,index)=>{
   const Icon=icons[block.kind],name=block.title||BLOCK_LABEL[block.kind],expanded=opened.has(block.id),active=transfer===block.id;
   const onBusy=(value:boolean)=>{setTransfer(v=>value?block.id:v===block.id?null:v);onTransfer(value);};
   const next=(changes:Partial<AuthorCourseBlock>)=>update({...block,...changes} as AuthorCourseBlock);
   const titleField=<label className="course-block-title">块标题（可选）<input value={block.title??''} maxLength={200} disabled={disabled}
      onChange={e=>next({title:e.currentTarget.value})}/></label>;
   let body:ReactNode=null;
   if(visited.has(block.id)){
    if(block.kind==='markdown')body=<div inert={disabled}><Suspense fallback={<p role="status">正在载入正文编辑器…</p>}>
     <MarkdownEditor externalImages={externalImages} value={block.markdown} onChange={markdown=>update({...block,markdown})}/>
    </Suspense></div>;
    else if(block.kind==='code')body=<SourceFiles titleField={titleField} block={block} update={update} disabled={disabled} historyScope={historyScope}/>;
    else if(block.kind==='video')body=<BlockVideo block={block} update={update} active={active} disabled={disabled} onBusy={onBusy} attachments={attachments}/>;
    else if(block.kind==='attachment')body=<>{block.asset_id&&<AssetReady attachments={attachments} key={block.asset_id} id={block.asset_id} label="附件" disabled={disabled} onRemove={()=>next({asset_id:undefined})}/> }
     <UploadBlockFile label={block.asset_id?'更换附件':'上传附件'} accept={COURSE_ATTACHMENT_ACCEPT} ordinaryAttachment disabled={disabled&&!active} onBusy={onBusy}
      onAsset={asset=>next({asset_id:asset.id})}/></>;
    else body=<>{block.asset_id&&<AssetReady attachments={attachments} key={block.asset_id} id={block.asset_id} label="文档" disabled={disabled} onRemove={()=>next({asset_id:undefined})}/>}
     <UploadBlockFile label={block.asset_id?'更换文档':'上传文档'} disabled={disabled&&!active} onBusy={onBusy}
      onAsset={asset=>next({asset_id:asset.id})}/></>;
   }
   return <li id={'course-block-'+block.id} key={block.id} tabIndex={-1}
    className={'course-block-card'+(over===block.id?' course-block-drop':'')} data-block-kind={block.kind} data-block-id={block.id}
    onDragOver={e=>{if(!disabled&&dragged.current&&dragged.current!==block.id){e.preventDefault();e.dataTransfer.dropEffect='move';setOver(block.id);}}}
    onDrop={e=>{if(!dragged.current)return;e.preventDefault();setOver('');const from=e.dataTransfer.getData(dragType)||dragged.current;dragged.current='';move(from,block.id);}}>
    <div className="course-block-header">
     <span className="course-block-handle" draggable={!disabled&&blocks.length>1} title="拖动调整内容块顺序"
      onDragStart={e=>{if(disabled)return;dragged.current=block.id;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData(dragType,block.id);}}
      onDragEnd={()=>{dragged.current='';setOver('');}}><GripVertical size={18} aria-hidden="true"/></span>
     <button type="button" className="course-block-toggle" aria-expanded={expanded} aria-controls={'course-edit-'+block.id} disabled={disabled}
      onClick={()=>{setOpened(s=>{const copy=new Set(s);expanded?copy.delete(block.id):copy.add(block.id);return copy;});if(!expanded)setVisited(s=>new Set(s).add(block.id));}}>
      {expanded?<ChevronDown size={15} aria-hidden="true"/>:<ChevronRight size={15} aria-hidden="true"/>}
      <Icon size={17} aria-hidden="true"/><span>{index+1}. {name}</span>
     </button>
     <div className="course-block-order">
      <button type="button" className="secondary" aria-label={`上移第 ${index+1} 个${name}块`} aria-disabled={disabled||index===0} onClick={()=>move(block.id,blocks[index-1]?.id??'')}><ArrowUp size={17} aria-hidden="true"/></button>
      <button type="button" className="secondary" aria-label={`下移第 ${index+1} 个${name}块`} aria-disabled={disabled||index===blocks.length-1} onClick={()=>move(block.id,blocks[index+1]?.id??'')}><ArrowDown size={17} aria-hidden="true"/></button>
      <button type="button" className="secondary" disabled={disabled} aria-label={`移除第 ${index+1} 个${name}块`} onClick={()=>remove(block)}><Trash2 size={17} aria-hidden="true"/></button>
     </div>
    </div>
    <div id={'course-edit-'+block.id} className="course-block-body" hidden={!expanded}>
     {block.kind!=='code'&&titleField}
     {body}
    </div>
   </li>;
  })}</ol>
 </section>;
}
