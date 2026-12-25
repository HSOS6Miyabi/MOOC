import {runtimes,type Language} from './programming';
import {courseCodeNamesConflict,courseRenameKeyAllowed,courseRenameContextAllowed,renameCourseCodeFile} from '../lib/courseBlocks';
import {jvmSourceLanguage,jvmSourceExtensions,type JvmAnswerLanguage} from '../lib/jvmAnswerLanguage';
import {memo,useCallback,useEffect,useId,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {FileCode,MoreHorizontal,Plus,X} from 'lucide-react';
import type {CodeEditorProps} from './CodeEditor';
import {CodeFullscreen,CodeTools,CodeWorkspaceStage} from './CodeWorkspaceTools';
import CodeHistoryControls from './CodeHistoryControls';
import {useStaticCodeDiagnostics} from '../lib/staticCodeDiagnostics';
import {useCodeDiagnosticsPanel} from './CodeDiagnosticsPanel';
import {historyWorkspaceLocked,type CodeHistoryConfig,type HistorySnapshot} from '../lib/codeHistory';
import {ErrorMessage} from './ui';
import {enterEditorFocus, focusEditorText, hasEditorPopup} from './editorFocusMode';

export type JavaFile={name:string;content:string;language?:string};
import {EditorSession,type EditorScope} from '../lib/editorSession';
import {useJudgeProgressFocusHost} from './JudgeProgressOverlay';

type Props={
 navigationView?:{selected:string;positions:Map<string,number>};
 history?:CodeHistoryConfig;
 historyDisabled?:boolean;
 courseFiles?:{editorLanguage:(file:JavaFile)=>NonNullable<CodeEditorProps['language']>;defaultExtension:string};
 scope?:EditorScope;
 language?:Language;
 jvmAnswerLanguage?:JvmAnswerLanguage;
 jvmFileEditing?:boolean;
 workspaceHeader?:(readOnly:boolean)=>ReactNode;
 files:JavaFile[];
 onChange:(files:JavaFile[])=>void;
 readOnly?:boolean;
 allowRename?:boolean;
 allowEmpty?:boolean;
 limit?:number;
 active?:boolean;
 onActivate?:()=>void;
 onDeactivate?:()=>void;
 editorLabel?:string;
 filenameLabel?:string;
 addLabel?:string;
 compactCollapsedToolbar?:boolean;
 createFile?:(files:JavaFile[],name?:string)=>JavaFile;
 toolbarActions?:ReactNode;
 editorFeedback?:ReactNode;
 editorFeedbackRequireVisible?:boolean;
 extraActions?:ReactNode;
 focusDisabled?:boolean;
};
function validName(name:string,ext:string){
 return !!name&&name.endsWith(ext)&&new TextEncoder().encode(name).length<=240&&name.split('/').every(part=>part!=='.'&&part!=='..'&&/^[\p{L}\p{N}._$-]+$/u.test(part));
}
export function uniqueJavaFile(files:JavaFile[],preferred:string,makeContent:(name:string)=>string,requested?:string):JavaFile{
 if(requested)return {name:requested,content:makeContent(requested)};
 const stem=preferred.replace(/\.java$/,'');
 let name=stem+'.java',suffix=2;
 while(files.some(file=>file.name===name)){name=stem+suffix+'.java';suffix++;}
 return {name,content:makeContent(name)};
}
export default memo(function JavaFileWorkspace({navigationView,history,historyDisabled=false,courseFiles,scope,language="java",jvmAnswerLanguage,jvmFileEditing=false,workspaceHeader,files,onChange,readOnly=false,allowRename=true,allowEmpty=false,limit=50,active=true,onActivate,onDeactivate,editorLabel=runtimes[language].name+' 源代码编辑器',filenameLabel='文件名',addLabel='新建',compactCollapsedToolbar=false,createFile,extraActions,focusDisabled=false,toolbarActions,editorFeedback,editorFeedbackRequireVisible=false}:Props){
 const [selected,setSelected]=useState(()=>Math.max(0,files.findIndex(f=>f.name===navigationView?.selected))),[prompt,setPrompt]=useState<{kind:'new'|'rename';original:string;name:string}|null>(null),[error,setError]=useState(''),[removed,setRemoved]=useState<{file:JavaFile;index:number}[]>([]);
 const index=Math.min(selected,Math.max(0,files.length-1)),file=files[index];
 const compactCollapsed=compactCollapsedToolbar&&!active;
 const workspace=useRef<HTMLDivElement>(null),stage=useRef<HTMLDivElement>(null),focusButton=useRef<HTMLButtonElement>(null);
 const [focusMode,setFocusMode]=useState(false),[focusHeight,setFocusHeight]=useState<number>();
 const hasFile=!!file,focused=focusMode&&active&&hasFile;
 useJudgeProgressFocusHost(workspace,focused);
 const [feedbackVisible,setFeedbackVisible]=useState(false);
 const hasFeedback=!!editorFeedback;
 useLayoutEffect(()=>{
  if(!hasFeedback||!editorFeedbackRequireVisible||focused){setFeedbackVisible(false);return;}
  const box=stage.current?.getBoundingClientRect();
  const height=window.visualViewport?.height??window.innerHeight;
  setFeedbackVisible(!!box&&box.top>=0&&box.top+56<height&&box.right>0&&box.left<window.innerWidth);
 },[hasFeedback,editorFeedbackRequireVisible,focused]);
 const focusScroll=useRef({x:0,y:0});
 useEffect(()=>{if(!active||!hasFile)setFocusMode(false);},[active,hasFile]);
 useLayoutEffect(()=>{
  const root=workspace.current,content=stage.current;
  if(!focused||!root||!content)return;
  const release=enterEditorFocus(root,content,focusScroll.current,setFocusHeight);
  if(!courseFiles)return release;
  // Course readers return to the same fullscreen toggle as course authors.
  return ()=>{
   release();
   requestAnimationFrame(()=>{if(root.isConnected&&!root.classList.contains('java-editor-focus-mode'))focusButton.current?.focus({preventScroll:true});});
  };
 },[focused,!!courseFiles]);
 function toggleFocus(){
  if(!focused&&focusDisabled)return;
  if(!focused){
   focusScroll.current={x:window.scrollX,y:window.scrollY};
   focusEditorText(workspace.current);
  }
  setFocusMode(!focused);
 }
 useLayoutEffect(()=>{if(navigationView&&file)navigationView.selected=file.name},[file?.name,navigationView]);
 const [remote,setRemote]=useState<EditorSession>(),[,refresh]=useState(0);
 useEffect(()=>{if(!scope||!active||readOnly)return;const sess=new EditorSession(scope,()=>refresh(v=>v+1));setRemote(sess);return()=>{sess.close();setRemote(undefined);};},[scope?.kind,scope?.id,scope?.question,active,readOnly]);
 const syntaxLanguage=file?(courseFiles?.editorLanguage(file)??(jvmAnswerLanguage?jvmSourceLanguage(file.name):undefined)??language):language;
 // The existing analysis endpoint admits the question's original language. Keep
 // one writer session for the whole question; don't send unsupported sources to
 // that session (which would close it and lose original-language analysis too).
 const jvmWorkspace=!!jvmAnswerLanguage;
 const analysisFiles=useMemo(()=>jvmWorkspace?files.filter(item=>jvmSourceLanguage(item.name)===language):files,
  [files,jvmWorkspace,language]);
 const analysis=(!jvmAnswerLanguage||syntaxLanguage===language)?remote:undefined;
 useLayoutEffect(()=>{remote?.context(analysisFiles)},[remote,analysisFiles]);
 useEffect(()=>{if(file&&analysis)analysis.set(file.name,file.content)},[file?.name,file?.content,analysis]);
 const state=file&&analysis?.state(file.name);
 const diagnosticsEnabled=!!scope&&active&&!!file&&syntaxLanguage!=='plaintext'&&(!jvmAnswerLanguage||syntaxLanguage===language);
 const diagnosticsState=useStaticCodeDiagnostics({host:stage,active:diagnosticsEnabled,filename:file?.name,source:file?.content??'',
  language:syntaxLanguage,documentKey:file?.name??'',context:analysisFiles,session:analysis});
 const diagnostics=useCodeDiagnosticsPanel(diagnosticsState,file?.name??'',diagnosticsEnabled);
 const nameExtension=courseFiles?.defaultExtension??runtimes[(jvmFileEditing?jvmAnswerLanguage:undefined)??language].ext;
 const validWorkspaceName=(name:string)=>courseFiles?validName(name,''):jvmFileEditing?
  jvmSourceExtensions.some(ext=>validName(name,ext)):validName(name,nameExtension);
 const conflicts=(first:string,second:string)=>courseFiles||jvmFileEditing
  ?courseCodeNamesConflict(first,second):first===second;
 const localReadOnly=readOnly||remote?.role==='reader'||!!state?.conflict;
 const groupReadOnly=historyWorkspaceLocked({readOnly,active,busy:historyDisabled,role:remote?.role,
  connecting:!!scope&&!remote,conflict:!!state?.conflict||files.some(item=>remote?.state(item.name)?.conflict)});
 function canRestore(next:HistorySnapshot){
  return (allowEmpty||next.files.length>0)&&next.files.length<=limit&&
   next.files.every((item,i)=>validWorkspaceName(item.name)&&
    !next.files.slice(0,i).some(prev=>conflicts(prev.name,item.name)));
 }
 function restoreFiles(next:HistorySnapshot){
  if(groupReadOnly||!canRestore(next))return;
  const selectedName=file?.name;
  const named=next.files.findIndex(item=>item.name===selectedName);
  const entry=next.files.findIndex(item=>item.name===next.entrypoint);
  setSelected(named>=0?named:Math.max(0,entry));setPrompt(null);setError('');setRemoved([]);
  onChange(next.files.slice());
 }
 const publicType=syntaxLanguage==='java'&&file?.content.match(/^\s*public\s+(?:(?:abstract|final|sealed|strictfp|non-sealed)\s+)*(?:class|interface|enum|record)\s+([\p{L}_$][\p{L}\p{N}_$]*)/mu)?.[1];
 const suggestedName=publicType&&file.name.slice(0,file.name.lastIndexOf('/')+1)+publicType+'.java';
 // Paths are editable; don't use a tab index or filename as the editor model identity.
 const ids=useRef(new Map<string,string>()),nextId=useRef(0);
 function docId(name:string){let key=ids.current.get(name);if(!key){key='java-'+(++nextId.current);ids.current.set(name,key);}return key;}
 const input=useRef<HTMLInputElement>(null),addButton=useRef<HTMLButtonElement>(null);
 const opener=useRef<HTMLButtonElement|null>(null),namePanel=useRef<HTMLDivElement>(null);
 const promptId=useId(),showPrompt=!!prompt;
 const [anchorPosition,setAnchorPosition]=useState<{left:number;top:number}|null>(null);
 useLayoutEffect(()=>{
  if(!showPrompt)return;
  const panel=namePanel.current,anchor=opener.current;
  if(!panel||!anchor)return;
  const place=()=>{
   const r=anchor.getBoundingClientRect(),w=panel.offsetWidth,h=panel.offsetHeight;
   const view=window.visualViewport,x=view?.offsetLeft??0,y=view?.offsetTop??0;
   const right=x+(view?.width??window.innerWidth),bottom=y+(view?.height??window.innerHeight);
   const left=Math.max(x+8,Math.min(r.left,right-w-8));
   const below=r.bottom+6<=bottom-h-8||r.top-y<bottom-r.bottom;
   const top=Math.max(y+8,Math.min(below?r.bottom+6:r.top-h-6,bottom-h-8));
   setAnchorPosition(previous=>previous?.left===left&&previous.top===top?previous:{left,top});
  };
  place();
  const observer=typeof ResizeObserver==='undefined'?undefined:new ResizeObserver(place);
  observer?.observe(panel);
  const view=window.visualViewport;
  view?.addEventListener('resize',place);view?.addEventListener('scroll',place);
  window.addEventListener('resize',place);window.addEventListener('scroll',place,true);
  return()=>{observer?.disconnect();view?.removeEventListener('resize',place);view?.removeEventListener('scroll',place);
   window.removeEventListener('resize',place);window.removeEventListener('scroll',place,true);};
 },[showPrompt,prompt?.kind,prompt?.original]);
 useLayoutEffect(()=>{if(showPrompt&&anchorPosition){input.current?.focus();input.current?.select();}},[prompt?.kind,prompt?.original,!!anchorPosition]);
 useLayoutEffect(()=>{if(readOnly||!active){setPrompt(null);setError('');}},[readOnly,active]);
 function dismiss(restore=true){setPrompt(null);setError('');setAnchorPosition(null);if(restore)opener.current?.focus({preventScroll:true});}
 function rename(original:string,name:string){
  // Course readers share the author rename transaction, but never write author metadata.
  const renamed=courseFiles?renameCourseCodeFile(files,original,name):undefined;
  if(courseFiles&&(!renamed||localReadOnly||!allowRename))return;
  ids.current.set(name,docId(original));if(name!==original)ids.current.delete(original);
  onChange(renamed?.files??files.map(item=>item.name===original?{...item,name}:item));
 }
 function startRename(original:string,button:HTMLButtonElement){
  if(localReadOnly||!allowRename)return;
  if(courseFiles){const i=files.findIndex(item=>item.name===original);if(i<0)return;setSelected(i);}
  opener.current=button;setAnchorPosition(null);setError('');setPrompt({kind:'rename',original,name:original});
 }
 function confirmName(){
  if(!prompt||localReadOnly)return;
  const name=prompt.name.trim();
  if(!validWorkspaceName(name)){setError(courseFiles?'请输入有效的相对文件路径。':jvmFileEditing?'请输入有效的 .java 或 .kt 文件路径。':'请输入有效的 '+nameExtension+' 文件路径。');input.current?.focus();return;}
  if(files.some(f=>conflicts(f.name,name)&&(prompt.kind==='new'||f.name!==prompt.original))){setError('同名文件已存在，请换一个名称。');input.current?.focus();return;}
  if(prompt.kind==='rename'){
   if(!allowRename||!files.some(f=>f.name===prompt.original)){dismiss();return;}
   if(name!==prompt.original)rename(prompt.original,name);
   if(courseFiles){dismiss(false);requestAnimationFrame(()=>selectedTab.current?.querySelector<HTMLButtonElement>('button')?.focus({preventScroll:true}));return;}
  }else{
   if(files.length>=limit){setError('已达到源码文件上限。');return;}
   const next=createFile?.(files,name)??{name,content:''};
   if(next.name!==name){setError('无法添加此文件，请检查文件名。');return;}
   onChange([...files,next]);setSelected(files.length);onActivate?.();
   dismiss(false);
   requestAnimationFrame(()=>selectedTab.current?.querySelector<HTMLButtonElement>('button')?.focus({preventScroll:true}));
   return;
  }
  dismiss();
 }
 const tabStrip=useRef<HTMLDivElement>(null);
 const selectedTab=useRef<HTMLDivElement>(null);
 const revealHorizontal=useCallback((strip:HTMLDivElement,target:HTMLElement)=>{
  if(!strip.isConnected||!target.isConnected||!strip.contains(target)||strip.clientWidth<=0)return;
  const area=strip.getBoundingClientRect(),bounds=target.getBoundingClientRect();
  const left=area.left+strip.clientLeft,right=left+strip.clientWidth;
  // An oversized target cannot be shown completely; keep its leading edge
  // stable rather than alternating between two impossible alignments.
  if(bounds.width>strip.clientWidth||bounds.left<left)strip.scrollLeft+=bounds.left-left;
  else if(bounds.right>right)strip.scrollLeft+=bounds.right-right;
 },[]);
 useLayoutEffect(()=>{
  const strip=tabStrip.current,tab=selectedTab.current;
  if(!strip||!tab)return;
  const revealActive=()=>{
   const activeButton=tab.querySelector<HTMLButtonElement>('button[aria-pressed=true]');
   revealHorizontal(strip,tab.getBoundingClientRect().width<=strip.clientWidth||!activeButton?tab:activeButton);
  };
  // Fresh selection/add/remove/undo still reveals its active group or primary.
  revealActive();
  if(typeof ResizeObserver==='undefined')return;
  const observer=new ResizeObserver(()=>{
   const focused=document.activeElement;
   const activeButton=tab.querySelector<HTMLButtonElement>('button[aria-pressed=true]');
   // Keep an explicitly focused in-strip operation visible during resize.
   // Do not pull it behind the active filename, or modify DOM focus.
   if(focused instanceof HTMLButtonElement&&focused!==activeButton&&focused.isConnected&&strip.contains(focused)){
    revealHorizontal(strip,focused);
   }else revealActive();
  });
  observer.observe(strip);
  observer.observe(tab);
  return()=>observer.disconnect();
 },[active,index,file?.name,files.length,revealHorizontal]);
 const current=useRef({files,index,onChange});
 current.current={files,index,onChange};
 const updateContent=useCallback((content:string)=>{
  const {files,index,onChange}=current.current;
  if(files[index]?.content===content)return;
  onChange(files.map((file,i)=>i===index?{...file,content}:file));
 },[]);
 function add(){
  if(localReadOnly||files.length>=limit)return;
  setError('');
  if(prompt?.kind==='new'){dismiss();return;}
  opener.current=addButton.current;setAnchorPosition(null);onActivate?.();
  setPrompt({kind:'new',original:'',name:createFile?.(files).name??''});
 }
 function remove(i:number){
  if(localReadOnly||(!allowEmpty&&files.length<=1)||!files[i])return;
  if(files[i].content.trim()&&!window.confirm('确定移除源码文件“'+files[i].name+'”？其中的代码将被删除。'))return;
  setPrompt(null);ids.current.delete(files[i].name);
  setRemoved(previous=>[...previous,{file:files[i],index:i}]);onChange(files.filter((_,n)=>n!==i));
  setSelected(index>i?index-1:Math.min(index,Math.max(0,files.length-2)));
  setError('');
 }
 function undoRemovedFile(){
  const item=removed.at(-1);
  if(groupReadOnly||!item||!validWorkspaceName(item.file.name)||files.length>=limit||files.some(file=>conflicts(file.name,item.file.name)))return;
  const next=[...files];next.splice(Math.min(item.index,next.length),0,item.file);onChange(next);
  setSelected(Math.min(item.index,files.length));setRemoved(previous=>previous.slice(0,-1));
 }
 return <div ref={workspace} className={focused?'java-file-workspace java-editor-focus-mode':'java-file-workspace'} data-file-count={files.length}
  role={focused?'dialog':undefined} aria-modal={focused||undefined} aria-label={focused?'代码编辑器全屏模式':undefined}
  onKeyDownCapture={e=>{
   if(!focused||e.key!=='Escape'||e.defaultPrevented||e.nativeEvent.isComposing||e.keyCode===229||
      (e.target instanceof Element&&e.target.closest('.java-name-prompt,.java-run-feedback,.java-static-diagnostics-panel,[data-editor-preferences] dialog[open],[data-code-history] dialog[open]'))||hasEditorPopup(workspace.current))return;
   // Monaco can consume even a bare Escape. Give the editor the complete key event
   // before exiting, but never exit for the same stroke that closes an open popup.
   const root=workspace.current;
   requestAnimationFrame(()=>{if(root?.isConnected&&!hasEditorPopup(root))setFocusMode(false);});
  }}>
  {workspaceHeader?.(localReadOnly)}
  {error&&!prompt&&<div className="java-navigation-error"><ErrorMessage message={error}/></div>}
  {scope&&remote&&(remote.role==='offline'||remote.analysisUnavailable)&&<small className="muted" role="status">语义分析暂不可用；仍可编辑并使用基础补全。</small>}
  {remote?.role==='reader'&&<div role="status">该实验正在另一标签页编辑。本页只读。 <button type="button" onClick={()=>remote.take()}>接管编辑</button></div>}
  {file&&remote&&state?.conflict&&remote.role==='writer'&&<div role="alert">已保留本页草稿，另一个标签页有不同版本。 <button type="button" onClick={()=>remote.choose(file.name,true)}>保留本页草稿</button> <button type="button" onClick={()=>{const text=state.canonical;remote.choose(file.name,false);if(text!==null)updateContent(text)}}>采用已确认版本</button></div>}
{removed.length>0&&!groupReadOnly&&<div className="notice section-actions" role="status"><span>已移除 {removed.at(-1)!.file.name}</span><button type="button" className="text-button" disabled={files.length>=limit||files.some(file=>conflicts(file.name,removed.at(-1)!.file.name))} onClick={undoRemovedFile}>撤销移除</button></div>}
  {(active||!readOnly||compactCollapsed&&files.length>0)&&<div className={compactCollapsed?'java-files-toolbar java-starter-collapsed':'java-files-toolbar'}>
   {((active&&files.length>0)||!localReadOnly)&&<div className="code-tabs" ref={tabStrip} onFocusCapture={event=>{const strip=event.currentTarget,target=event.target;if(compactCollapsed||!active||!(target instanceof HTMLButtonElement))return;requestAnimationFrame(()=>{if(document.activeElement===target)revealHorizontal(strip,target);});}} role="group" aria-label={courseFiles||jvmAnswerLanguage?'代码文件':language==='java'?'Java 文件':runtimes[language].name+' 文件'}>
    {active&&files.map((item,i)=><div key={docId(item.name)} ref={index===i?selectedTab:undefined} className={index===i?'selected':''}>
     <button type="button" aria-pressed={index===i} aria-keyshortcuts={!localReadOnly&&allowRename?'F2':undefined} title={item.name} onClick={()=>{setPrompt(null);setError('');setSelected(i);}}
      onContextMenu={e=>{if(courseFiles?courseRenameContextAllowed(e,localReadOnly||!allowRename):!readOnly&&allowRename&&!e.defaultPrevented){e.preventDefault();startRename(item.name,e.currentTarget);}}}
      onKeyDown={e=>{if(courseFiles?courseRenameKeyAllowed(e,localReadOnly||!allowRename):e.key==='F2'&&!readOnly&&allowRename){e.preventDefault();startRename(item.name,e.currentTarget);}}}>
      <FileCode size={14} className="java-file-type-icon" aria-hidden="true"/><span>{item.name||('未命名'+runtimes[language].ext)}</span></button>
     {!localReadOnly&&allowRename&&index===i&&<button type="button" aria-label={'重命名 '+item.name} title="重命名 (F2)" aria-keyshortcuts="F2" onClick={e=>startRename(item.name,e.currentTarget)}
      onKeyDown={e=>{if(courseFiles?courseRenameKeyAllowed(e,localReadOnly||!allowRename):e.key==='F2'&&!e.defaultPrevented&&!e.nativeEvent.isComposing){e.preventDefault();startRename(item.name,e.currentTarget);}}}><MoreHorizontal size={15}/></button>}
     {(courseFiles?!localReadOnly&&index===i:!readOnly)&&(allowEmpty||files.length>1)&&<button type="button" aria-label={(courseFiles?'移除 ':'移除')+item.name}
       title={courseFiles?'移除文件':undefined} onClick={()=>remove(i)}><X size={13} aria-hidden={courseFiles?true:undefined}/></button>}
    </div>)}
    {!localReadOnly&&<button ref={addButton} type="button" className="java-new-file" aria-label={addLabel} title={addLabel}
     aria-haspopup="dialog" aria-expanded={prompt?.kind==='new'} aria-controls={prompt?.kind==='new'?promptId:undefined}
     disabled={files.length>=limit} onClick={add}><Plus size={18} aria-hidden="true"/><span className="java-toolbar-button-text">{addLabel}</span></button>}
   </div>}
   {compactCollapsed&&files.length>0&&<button type="button" className="secondary java-starter-edit" onClick={onActivate}>编辑源码（{files.length} 个文件）</button>}
   {compactCollapsed&&files.length===0&&<span className="muted java-starter-empty">0 个文件</span>}
   {active&&(file||history&&!groupReadOnly)&&<div className="java-toolbar-actions">
    {!localReadOnly&&file&&toolbarActions}
    <div className="java-secondary-tools" role="group" aria-label="编辑工具">
     <CodeTools history={history&&<CodeHistoryControls config={history} value={{files,entrypoint:files.some(item=>item.name===history.reset.entrypoint)?history.reset.entrypoint:undefined}}
     apply={restoreFiles} validate={canRestore} disabled={groupReadOnly}/>}
     diagnostics={diagnostics.button}
     preferences={file?{codeLanguage:syntaxLanguage!=='plaintext',canEdit:!localReadOnly,canRename:!localReadOnly&&allowRename}:undefined}/>
    </div>
    {file&&<CodeFullscreen buttonRef={focusButton} focused={focused} disabled={focusDisabled} toggle={toggleFocus}/>}
   </div>}
  </div>}
  {diagnostics.panel}
   {!localReadOnly&&active&&prompt&&<div ref={namePanel} id={promptId} className="java-name-prompt" role="dialog"
   aria-label={(prompt.kind==='new'?'创建 ':'重命名 ')+(jvmAnswerLanguage?'源码':language==='java'?'Java':runtimes[language].name)+' 文件'}
   style={anchorPosition??{left:0,top:0,visibility:'hidden'}} onKeyDown={e=>{
    if(e.nativeEvent.isComposing||e.keyCode===229)return;
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();dismiss();}
   }}>
   <label htmlFor={promptId+'-name'}>{prompt.kind==='new'?'新文件名':filenameLabel}</label>
   <input id={promptId+'-name'} ref={input} aria-invalid={!!error} aria-describedby={error?promptId+'-error':undefined}
    placeholder={'例如 Helper'+nameExtension} value={prompt.name} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&e.keyCode!==229){e.preventDefault();e.stopPropagation();confirmName();}}} onChange={e=>{setError('');setPrompt({...prompt,name:e.target.value});}}/>
   {error&&<small className="error" id={promptId+'-error'} role="alert">{error}</small>}
   <div className="java-name-prompt-buttons"><button type="button" onClick={confirmName}>{prompt.kind==='new'?'创建':'保存'}</button>
    <button type="button" className="secondary" onClick={()=>dismiss()}>取消</button></div>
  </div>}
  {active&&file&&<>
   {!readOnly&&suggestedName&&suggestedName!==file.name&&validName(suggestedName,'.java')&&<div className="notice">
    公开类型 {publicType} 应保存在 {suggestedName} 中。
    {!files.some(item=>conflicts(item.name,suggestedName))&&<button type="button" className="text-button" onClick={()=>rename(file.name,suggestedName)}>修正文件名</button>}
   </div>}
   <CodeWorkspaceStage stage={stage} diagnostics={diagnosticsState.phase==='ready'?diagnosticsState.snapshot:undefined} diagnosticJump={diagnostics.jump} positions={navigationView?.positions} semantic={analysis} filename={file.name} language={syntaxLanguage} documentKey={docId(file.name)} value={remote?.role==='reader'&&state?.canonical!=null?state.canonical:file.content} onChange={updateContent} readOnly={localReadOnly} label={jvmAnswerLanguage&&syntaxLanguage==='kotlin'?'Kotlin 源代码编辑器':jvmAnswerLanguage?'Java 源代码编辑器':editorLabel} fitHeight={focused?focusHeight:undefined}
    feedback={(focused||!editorFeedbackRequireVisible||feedbackVisible)&&editorFeedback}/>
   {onDeactivate&&<button type="button" className="text-button java-close-editor" onClick={onDeactivate}>收起代码编辑器</button>}
  </>}
  {!compactCollapsed&&!active&&files.length>0&&<button type="button" className="secondary" onClick={onActivate}>编辑源码（{files.length} 个文件）</button>}
  {active&&!file&&<p className="muted">{readOnly?'未提交代码。':'尚未添加源码文件。'}</p>}
  {!localReadOnly&&extraActions&&<div className="code-file-form">{extraActions}</div>}
 </div>;
});
