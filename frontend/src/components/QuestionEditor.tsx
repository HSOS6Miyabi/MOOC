import {waitForAssetReady} from '../lib/draftAsset';
import {judgeQuestionOffered,languageOf,offeredJudgeTargets,runtimes,template,type Language} from './programming';
import PlainTextArea from "./PlainTextArea";
import {ErrorMessage} from './VisibleErrors';
import {DescriptionEditor} from './AssessmentMarkdown';
import QuestionAttachmentVideo from './QuestionAttachmentVideo';
import {randomUuid} from '../lib/uuid';
import {retryAssetMedia} from '../lib/assetMedia';
import {memo,useContext,useEffect,useId,useRef,useState,type FormEvent,type KeyboardEvent,type ReactNode} from 'react';
import {flushSync} from 'react-dom';
import {useQuery} from '@tanstack/react-query';
import JavaFileWorkspace,{uniqueJavaFile,type JavaFile} from './JavaFileWorkspace';
import {CurrentAvatarContext} from './UserAvatar';
import {makeCodeHistory} from '../lib/codeHistory';
import {Paperclip,Plus,Trash2,X} from 'lucide-react';
import {request,upload,type Asset} from '../lib/api';
import UploadPicker from './UploadPicker';
import './question-upload.css';
import './question-editor.css';

const questionPanels=[{id:'prompt',title:'题目与展示'},{id:'student',title:'学生代码与样例'},{id:'judge',title:'判题与用例'}] as const;
type QuestionPanel=typeof questionPanels[number]['id'];
const validateField=(value:unknown):value is HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement=>
 value instanceof HTMLInputElement||value instanceof HTMLSelectElement||value instanceof HTMLTextAreaElement;

type QuestionAttachment={id:string;name:string;media_type:string;size?:number;preview_ready?:boolean;codec?:string};

export function newQuestion(type='single'):any{
 return {
  id:randomUuid(),type,prompt:'',points:10,topics:[],difficulty:'medium',attachments:[],
  ...(type==='single'||type==='multiple'
   ?{options:[{id:'A',text:''},{id:'B',text:''}],answer:type==='single'?'A':['A']}
   :type==='fill'
    ?{answer:[''],trim:true,ignore_case:false}
    :type==='java'
     ?{judge_mode:'stdin',jdk_target:21,entrypoint:'Main',tests:[{input:'',expected:'',weight:1}],samples:[],dependencies:[],junit_weights:{},exact_output:false,time_limit_ms:3000,memory_limit_mb:512,starter_files:[]}
     :{})
 };
}

export default memo(function QuestionEditor({value:q,onChange,onRemove,draftMode=false,disabled=false,onUploadStateChange,classId,semanticAssessment,historyContext,judgeRuntimes}:{value:any;judgeRuntimes?:unknown;classId?:string;semanticAssessment?:string;historyContext?:string;onChange:(q:any)=>void;onRemove:(id:string)=>void;draftMode?:boolean;disabled?:boolean;onUploadStateChange?:(id:string,active:boolean)=>void}){
 const {userId}=useContext(CurrentAvatarContext);
 const programming=q.type==='java';
 const [panel,setPanel]=useState<QuestionPanel>('prompt');
 const tabsId=useId(),tabRefs=useRef<Partial<Record<QuestionPanel,HTMLButtonElement|null>>>({});
 const attachmentDisclosure=useRef<HTMLDetailsElement>(null),runtimeDataRegion=useRef<HTMLElement>(null),runtimeDataError=useRef<HTMLElement>(null),runtimeDataStatus=useRef<HTMLParagraphElement>(null);
 const attachmentInitiallyOpen=useRef(!!(q.attachments?.length||q.attachment_max_mib)).current;
 useEffect(()=>{setPanel('prompt');},[q.id,q.type]);
 const [sourceGroup,setSourceGroup]=useState<'starter_files'|'dependencies'|'junit'|null>(null);
 const [title,...lines]=String(q.prompt||'').trimStart().split(/\r?\n/);
 const description=[lines.join('\n'),q.description].filter(Boolean).join('\n\n');
 const descriptionInitiallyOpen=useRef(Boolean(description)).current;
 const latest=useRef(q);latest.current=q;
 const [topicText,setTopicText]=useState(()=> (q.topics||[]).join(', '));
 const [junitText,setJunitText]=useState(()=> (q.junit_classes||[]).join('\n'));
 useEffect(()=>{setTopicText((q.topics||[]).join(', '));},[q.id]);
 useEffect(()=>{setJunitText((q.junit_classes||[]).join('\n'));},[q.id,q.type]);
 const [uploading,setUploading]=useState(false),[attachmentStatus,setAttachmentStatus]=useState(''),[attachmentError,setAttachmentError]=useState('');
 const [attachmentProgress,setAttachmentProgress]=useState<number>();
 const [dataBusy,setDataBusy]=useState(false),[dataError,setDataError]=useState(''),[dataStatus,setDataStatus]=useState('');
 const [dataRetryFiles,setDataRetryFiles]=useState<File[]>([]);
 useEffect(()=>{setDataRetryFiles([]);},[q.id,q.type]);
 const [remaining,setRemaining]=useState<File[]>([]);
 const remainingRef=useRef<File[]>([]);
 const setPendingAttachments=(files:File[])=>{remainingRef.current=files;setRemaining(files);};
 const received=useRef(new Map<File,Asset>()).current;
 const policy=useQuery({queryKey:['question-attachment-policy',classId],queryFn:({signal})=>classId?request<{upload_max_mib:number;attachment_max_mib?:number|null}>(`/classes/${classId}`,'GET',undefined,signal):request<{upload_max_mib:number;attachment_max_mib?:number|null}>('/me','GET',undefined,signal),enabled:!draftMode,staleTime:0});
 const effectiveLimit=policy.data?Math.min(policy.data.upload_max_mib,policy.data.attachment_max_mib??Infinity,q.attachment_max_mib??Infinity):null;
 const uploadController=useRef<AbortController|null>(null),dataController=useRef<AbortController|null>(null);
 const reportUploadState=()=>onUploadStateChange?.(q.id,!!uploadController.current||!!dataController.current||remainingRef.current.length>0);
 const attachmentBlocked=disabled||uploading||dataBusy||!!remaining.length||effectiveLimit===null;
 const dataBlocked=disabled||uploading||dataBusy||!!remaining.length||!classId||effectiveLimit===null;
 const dataFileLimit=effectiveLimit===null?null:Math.min(2,effectiveLimit);
 useEffect(()=>()=>{const attachment=uploadController.current,data=dataController.current;uploadController.current=null;dataController.current=null;attachment?.abort();data?.abort();received.clear();remainingRef.current=[];onUploadStateChange?.(q.id,false);},[q.id,onUploadStateChange,received]);
 useEffect(()=>{if(programming&&panel==='prompt'&&attachmentError&&attachmentDisclosure.current)attachmentDisclosure.current.open=true;},[programming,panel,attachmentError]);
 async function addData(files:File[]){
  if(!classId||disabled||latest.current.type!=='java'||dataController.current||uploadController.current||remainingRef.current.length||effectiveLimit===null||!files.length)return;
  const existing=Array.isArray(latest.current.runtime_files)?[...latest.current.runtime_files]:[];
  setDataError('');setDataStatus('');
  // Preflight the full selected batch; the server remains authoritative.
  try{
   if(files.length+existing.length>8)throw Error('每题最多 8 个运行资料。');
   const max=Math.min(2,effectiveLimit)*1024*1024,names=new Set(existing.map(a=>String(a.name).toLowerCase()));
   let total=existing.reduce((n,a)=>n+a.size,0);
   for(const file of files){
    if(!/\.(txt|png|jpe?g|gif|webp|bmp)$/i.test(file.name))throw Error('仅支持 TXT 和所列图片文件：'+file.name);
    if(file.size>max)throw Error('资料超过当前单文件限制：'+file.name);
    total+=file.size;
    if(total>4*1024*1024)throw Error('同题运行资料合计最多 4 MiB。');
    const key=file.name.toLowerCase();
    if(names.has(key))throw Error('该题已使用同名资料：'+file.name);
    names.add(key);
   }
  }catch(e){setDataError((e as Error).message);return;}
  setDataRetryFiles([]);
  const controller=new AbortController();dataController.current=controller;
  reportUploadState();setDataBusy(true);
  let index=0;
  try{
   for(;index<files.length;index++){
    const file=files[index];
    setDataStatus(`正在保存原文件 ${file.name} · ${index+1}/${files.length}`);
    const raw=new Uint8Array(await file.arrayBuffer());controller.signal.throwIfAborted();
    let binary='';for(let i=0;i<raw.length;i+=16384)binary+=String.fromCharCode(...raw.subarray(i,i+16384));
    const m=await request(`/classes/${classId}/question-data`,'POST',{name:file.name,base64:btoa(binary)},controller.signal);
    controller.signal.throwIfAborted();
    if(latest.current.type!=='java')return;
    existing.push(m);onChange({...latest.current,runtime_files:[...existing]});
   }
   setDataStatus(`已添加 ${files.length} 个运行资料。`);
  }catch(e){
   if(dataController.current!==controller)return;
   const saved=index?('已保存 '+index+' 项，'):'';
   if(controller.signal.aborted)setDataStatus('已取消运行资料上传。'+saved+'未完成文件请重新选择。');
   else{
    // Only an explicit retry resends the unfinished suffix. The server
    // returns the original file for the same class, name and byte digest.
    setDataRetryFiles(files.slice(index));
    setDataStatus((files[index]?.name||'运行资料')+' 未完成。'+saved+'可重试未完成的文件，或重新选择。');
    setDataError((e as Error).message);
   }
  }finally{
   if(dataController.current===controller){dataController.current=null;setDataBusy(false);reportUploadState();}
  }
 }
 const change=(key:string,value:any)=>{if(!disabled)onChange({...latest.current,[key]:value});};

 async function waitReady(asset:Asset,signal:AbortSignal):Promise<Asset>{
  let current=asset;
  current=await waitForAssetReady(current,signal,{timeoutMs:90_000});
  if(current.state==='failed')for(const [file,saved] of received){if(saved.id===current.id)received.delete(file);}
  if(current.state!=='ready')throw new Error(current.state==='failed'?'附件处理失败，请重新上传。':'附件处理时间过长，请稍后重试。');
  return current;
 }

 async function addAttachments(files:FileList|File[]|null,resume=false){
  const selected=Array.from(files||[]);
  if(!selected.length||disabled||uploadController.current||dataController.current||(!resume&&remainingRef.current.length)||effectiveLimit===null)return;
  const existing=[...((latest.current.attachments||[]) as QuestionAttachment[])];
  if(existing.length+selected.length>8){setAttachmentError('每道题最多添加 8 个附件。');return;}
  const controller=new AbortController();uploadController.current=controller;
  reportUploadState();setUploading(true);setAttachmentError('');setAttachmentProgress(undefined);
  let next=existing;let index=0;setPendingAttachments([]);
  try{
   for(;index<selected.length;index++){
    const file=selected[index];
    setAttachmentProgress(undefined);
    setAttachmentStatus(`正在上传 ${file.name} · ${index+1}/${selected.length}`);
    const local=latest.current.attachment_max_mib;
    const course=classId?await request<{upload_max_mib:number;attachment_max_mib?:number|null}>(`/classes/${classId}`,'GET',undefined,controller.signal):await request<{upload_max_mib:number;attachment_max_mib?:number|null}>('/me','GET',undefined,controller.signal);
    const max=Math.min(local??Infinity,course.attachment_max_mib??Infinity,course.upload_max_mib)*1024*1024;
    let phase:'compressing'|'checking'|'uploading'='uploading';
    const phaseLabel=()=>phase==='compressing'?'正在压缩':phase==='checking'?'正在校验':'正在上传';
    const active=()=>uploadController.current===controller&&!controller.signal.aborted;
    let asset=received.get(file)??await upload(file,false,percent=>{
     if(!active())return;
     const value=Number.isFinite(percent)&&percent>=0&&percent<=100?percent:undefined;
     setAttachmentProgress(value);
     setAttachmentStatus(`${phaseLabel()} ${file.name} · ${value===undefined?`${index+1}/${selected.length}`:`${Math.round(value)}%`}`);
    },controller.signal,max,classId,value=>{
     phase=value;if(!active())return;
     setAttachmentProgress(undefined);
     setAttachmentStatus(`${phaseLabel()} ${file.name} · ${index+1}/${selected.length}`);
    });
    received.set(file,asset);
    if(asset.state==='processing'){setAttachmentProgress(undefined);setAttachmentStatus(`正在处理 ${file.name}`);}
    asset=await waitReady(asset,controller.signal);controller.signal.throwIfAborted();
    received.delete(file);
    next=next.some(v=>v.id===asset.id)?next:[...next,{id:asset.id,name:asset.name||file.name,media_type:asset.media_type,size:asset.size,preview_ready:!!asset.preview_ready,codec:typeof asset.metadata?.codec==='string'?asset.metadata.codec:undefined}];
    onChange({...latest.current,attachments:next});
   }
   setAttachmentStatus('附件已上传。');
  }catch(error){
   if(uploadController.current===controller){setPendingAttachments(selected.slice(index));setAttachmentStatus('');setAttachmentError(controller.signal.aborted?'上传已暂停。':selected[index].name+'：'+(error as Error).message);}
  }finally{
   if(uploadController.current===controller){uploadController.current=null;setUploading(false);setAttachmentProgress(undefined);reportUploadState();}
  }
 }

 const attachments=(q.attachments||[]) as QuestionAttachment[];
 const lang=languageOf(q), runtime=runtimes[lang];
 const offeredTargets=offeredJudgeTargets(judgeRuntimes,lang);
 const historicalRuntimeUnavailable=!judgeQuestionOffered(q,judgeRuntimes);
 const switchLang=(next:Language)=>{
   const target=offeredJudgeTargets(judgeRuntimes,next)[0];
   if(disabled||target===undefined)return;
   if(next===lang)return;
   if((q.starter_files?.length||q.dependencies?.length||q.junit?.length)&&!window.confirm('更换语言将清除不兼容的源码和 JUnit 测试。标准输入输出测试和公开样例会保留。继续吗？'))return;
   onChange({...latest.current,language:next,jdk_target:target,entrypoint:runtimes[next].entry,starter_files:[],dependencies:[],junit:[],junit_classes:[],junit_weights:{},judge_mode:'stdin',tests:q.tests?.length?q.tests:[{input:'',expected:'',weight:1}]});
 };
 const javaFile=(files:JavaFile[],preferred:string,body:(name:string)=>string,requested?:string)=>uniqueJavaFile(files,preferred,path=>{
  const parts=path.split('/'),name=parts.pop()!.replace(/\.java$/,'');
  if(![...parts,name].every(segment=>/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(segment)))return '';
  return (parts.length?'package '+parts.join('.')+';\n\n':'')+body(name);
 },requested);
 const createStarter=(files:JavaFile[],requested?:string)=>javaFile(files,String(q.entrypoint||'Main').split('.').join('/')+'.java',name=>
  'public class '+name+' {\n    public static void main(String[] args) {\n        \n    }\n}\n',requested);
 const createDependency=(files:JavaFile[],requested?:string)=>javaFile(files,'TeacherSupport.java',name=>'public class '+name+' {\n    \n}\n',requested);
 const createJUnit=(files:JavaFile[],requested?:string)=>javaFile(files,'MainTest.java',name=>'import org.junit.jupiter.api.Test;\nimport static org.junit.jupiter.api.Assertions.*;\n\npublic class '+name+' {\n    @Test void example() {\n        assertEquals(2, 1 + 1);\n    }\n}\n',requested);
 const historyId=JSON.stringify([historyContext??null,q.id,lang]);
 const historyBase=useRef<{id:string;files:Record<'starter_files'|'dependencies'|'junit',JavaFile[]>}|null>(null);
 if(historyBase.current?.id!==historyId){
  const copy=(v:unknown):JavaFile[]=>Array.isArray(v)?v.map(f=>({...f})):[];
  historyBase.current={id:historyId,files:{starter_files:copy(q.starter_files),dependencies:copy(q.dependencies),junit:copy(q.junit)}};
 }
 const navigationBase=useRef<{id:string;groups:Record<'starter_files'|'dependencies'|'junit',{selected:string;positions:Map<string,number>}>}|null>(null);
 if(navigationBase.current?.id!==historyId){
  const view=()=>({selected:'',positions:new Map<string,number>()});
  navigationBase.current={id:historyId,groups:{starter_files:view(),dependencies:view(),junit:view()}};
 }
 const source=(kind:'starter_files'|'dependencies'|'junit',title:string,description:string,addLabel:string,editorLabel:string,createFile:(files:JavaFile[],requested?:string)=>JavaFile,limit:number)=>
  <fieldset className="java-source-group" data-source-kind={kind}><legend>{title}</legend><p className="muted">{description}</p>
   <JavaFileWorkspace navigationView={navigationBase.current?.groups[kind]} scope={semanticAssessment?{kind:'assessments',id:semanticAssessment,question:q.id}:undefined} language={lang} readOnly={disabled} files={q[kind]||[]} onChange={files=>change(kind,files)}
    history={makeCodeHistory('question',historyContext?userId:undefined,[historyContext??'temporary',String(q.id??''),lang,kind],
     {files:historyBase.current?.files[kind]??[]},'恢复本次打开题目时这一组的文件',kind!=='starter_files')}
    allowRename allowEmpty limit={limit} active={sourceGroup===kind&&panel===(kind==='starter_files'?'student':'judge')} onActivate={()=>setSourceGroup(kind)} onDeactivate={()=>setSourceGroup(null)}
    compactCollapsedToolbar={kind==='starter_files'} addLabel={addLabel} editorLabel={editorLabel} filenameLabel={kind==='junit'?'测试文件名':'文件名'}
    createFile={lang==='java'?createFile:(files,requested)=>{
     const next=kind==='junit'?{name:'MainTest.kt',content:'import org.junit.jupiter.api.Test\nimport org.junit.jupiter.api.Assertions.assertEquals\n\nclass MainTest {\n    @Test fun example() { assertEquals(2, 1+1) }\n}\n'}:template(lang,q.entrypoint||runtime.entry,kind==='dependencies');
     const stem=next.name.slice(0,-runtime.ext.length);let i=2,name=requested??next.name;
     if(!requested)while(files.some(f=>f.name===name))name=stem+(i++)+runtime.ext;
     return {name,content:name===next.name?next.content:''};
    }}/></fieldset>;
 function selectByKey(event:KeyboardEvent<HTMLButtonElement>,index:number){
  if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||event.nativeEvent.isComposing)return;
  const length=questionPanels.length;
  const next=event.key==='ArrowLeft'?(index+length-1)%length:event.key==='ArrowRight'?(index+1)%length:event.key==='Home'?0:event.key==='End'?length-1:-1;
  if(next<0)return;
  event.preventDefault();
  const id=questionPanels[next].id;
  setPanel(id);tabRefs.current[id]?.focus();
 }
 function revealInvalidField(event:FormEvent<HTMLElement>){
  const field=event.target;
  if(!programming||!validateField(field)||!field.form)return;
  const targetPanel=field.closest<HTMLElement>('[data-question-panel][hidden]')?.dataset.questionPanel;
  if(!targetPanel||!questionPanels.some(item=>item.id===targetPanel))return;
  // Let the native form report and focus its first invalid control.
  if(Array.from(field.form.elements).find(element=>validateField(element)&&element.willValidate&&!element.validity.valid)!==field)return;
  for(let el:HTMLElement|null=field;el;el=el.parentElement)if(el instanceof HTMLDetailsElement)el.open=true;
  flushSync(()=>setPanel(targetPanel as QuestionPanel));
 }
 function revealAttachmentFeedback(){
  flushSync(()=>setPanel('prompt'));
  const details=attachmentDisclosure.current;
  if(!details){tabRefs.current.prompt?.focus();return;}
  details.open=true;
  // The explicit "view attachment" action should reveal the transfer itself,
  // not a generic policy alert or the distant top-level tab.
  const target=details.querySelector<HTMLElement>('[data-question-attachment-uploading]')
   ??details.querySelector<HTMLElement>('[data-question-attachment-error] [role="alert"]')
   ??details.querySelector<HTMLElement>('[data-question-attachment-recovery]')
   ??details.querySelector<HTMLElement>('[data-question-attachment-status]')
   ??details.querySelector<HTMLElement>('summary');
  if(target){target.focus({preventScroll:true});target.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});}
 }
 const renderPanel=(id:QuestionPanel,content:ReactNode)=><div role="tabpanel" id={tabsId+'-'+id+'-panel'}
  aria-labelledby={tabsId+'-'+id+'-tab'} data-question-panel={id} className="sc-question-panel" hidden={panel!==id} tabIndex={0}>{content}</div>;
 const commonFields=<>
  <label>题目<input aria-label="题目" required value={lines.length?title:q.prompt} onChange={e=>onChange({...latest.current,prompt:e.target.value,description})}/></label>
  <details className="form-stage" open={descriptionInitiallyOpen}><summary>题目说明（可选）</summary><DescriptionEditor label="题目说明" disabled={disabled} value={description} onChange={value=>onChange({...latest.current,prompt:lines.length?title:latest.current.prompt,description:value})}/></details>
  <div className="form-grid">
   <label>分值<input type="number" required min={0.1} max={1000} step="any" value={q.points} onChange={e=>change('points',Number(e.target.value))}/></label>
  </div><details className="form-stage"><summary>题目标记（可选）<small>难度：{({easy:'简单',medium:'中等',hard:'困难'} as Record<string,string>)[q.difficulty||'medium']} · {(q.topics||[]).length} 个知识点</small></summary><div className="form-grid assessment-compact-fields assessment-compact-pair">
   <label>难度<select value={q.difficulty||'medium'} onChange={e=>change('difficulty',e.target.value)}><option value="easy">简单</option><option value="medium">中等</option><option value="hard">困难</option></select></label>
   <label>知识点（逗号分隔）<input value={topicText} onChange={e=>{setTopicText(e.target.value);change('topics',e.target.value.split(/[,，]/).map(v=>v.trim()).filter(Boolean));}}/></label>
  </div>
  </details>
 </>;
 const attachmentsEditor=<>
  {!draftMode&&<div className="upload-box question-attachment-editor">
   <div className="section-actions"><strong>题目图片与附件</strong><span className="muted">{attachments.length} / 8</span></div>
   <label>单个附件大小限制（MiB，留空继承上级设置）<input type="number" min={1} max={8192} step={1} disabled={disabled||uploading||dataBusy} value={q.attachment_max_mib??''} onChange={e=>change('attachment_max_mib',e.target.value===''?null:Number(e.target.value))}/></label>
   <p className="attachment-limit-hint muted">{effectiveLimit===null?'正在读取上级限制…':`当前每个附件最多 ${effectiveLimit} MiB。图片和视频将自动压缩。`}</p>
   {policy.error&&<div className="actions"><small className="error" role="alert">无法读取附件限制</small><button type="button" className="text-button" onClick={()=>void policy.refetch()}>重试</button></div>}
   {attachments.some(a=>effectiveLimit!==null&&a.size!==undefined&&a.size>effectiveLimit*1024*1024)&&<small className="error" role="alert">现有附件超过当前限制，请移除并重新上传。</small>}
   {attachments.length>0&&<div className="image-list">{attachments.map(attachment=><div key={attachment.id} className={attachment.media_type.startsWith('video/')?'question-video-attachment':undefined}>
    {attachment.media_type.startsWith('image/')?<img crossOrigin="anonymous" onError={event=>retryAssetMedia(event.currentTarget)} src={`/api/v1/assets/${attachment.id}`} alt={attachment.name}/>:attachment.media_type.startsWith('video/')?<QuestionAttachmentVideo src={'/api/v1/assets/'+attachment.id} codec={attachment.codec} name={attachment.name}/>:<Paperclip size={22}/>}
    <span title={attachment.name}>{attachment.name}</span>
    <button type="button" className="icon" aria-label={`移除附件 ${attachment.name}`} disabled={disabled||uploading||dataBusy} onClick={()=>change('attachments',attachments.filter(value=>value.id!==attachment.id))}><X size={14}/></button>
   </div>)}</div>}
   <UploadPicker label="选择附件" buttonLabel="选择附件" multiple drop disabled={attachmentBlocked||attachments.length>=8} onFiles={files=>void addAttachments(files)} description="或拖入文件；每道题最多 8 个。已上传的文件不会在重试时重复上传。"/>
   {remaining.length>0&&<div className="attachment-recovery" data-question-attachment-recovery tabIndex={-1}><ul>{remaining.map((f,i)=><li key={i}>{f.name} · {i===0?'未完成':'等待上传'} <button type="button" className="text-button" disabled={disabled||uploading} onClick={()=>{received.delete(f);const index=remainingRef.current.indexOf(f);if(index>=0)setPendingAttachments(remainingRef.current.filter((_,j)=>j!==index));reportUploadState();setAttachmentError('');}}>移除 {f.name}</button></li>)}</ul>
    <button type="button" className="secondary" disabled={disabled||uploading||dataBusy} onClick={()=>void addAttachments(remainingRef.current,true)}>继续上传剩余附件</button></div>}
   {uploading&&<button type="button" className="text-button" onClick={()=>{uploadController.current?.abort();setAttachmentStatus('上传已取消。');}}>取消上传</button>}
   {attachmentStatus&&<div className={uploading?'upload-transfer':undefined}>
    <small id={tabsId+'-attachment-status'} className="muted" role="status" data-question-attachment-status data-question-attachment-uploading={uploading?true:undefined} tabIndex={-1}>{attachmentStatus}</small>
    {uploading&&<progress max={100} value={attachmentProgress} aria-label="当前附件处理进度" aria-describedby={tabsId+'-attachment-status'}/>}
   </div>}
   {(!programming||panel==='prompt')&&attachmentError&&<div data-question-attachment-error><ErrorMessage message={attachmentError}/></div>}
  </div>}
 </>;
 return <section className="question-editor" onInvalidCapture={revealInvalidField}>
  <div className="section-actions">
   <select aria-label="题型" disabled={disabled||uploading||dataBusy||!!remaining.length} value={q.type} onChange={e=>onChange({...newQuestion(e.target.value),id:q.id,prompt:q.prompt,description:q.description,points:q.points,topics:q.topics||[],difficulty:q.difficulty||'medium',attachment_max_mib:q.attachment_max_mib??null,attachments:q.attachments||[]})}>
    <option value="single">单项选择</option><option value="multiple">多项选择</option><option value="fill">填空</option><option value="open">开放性答题</option>{!draftMode&&<option value="java">Java 编程</option>}
   </select>
   <button type="button" className="secondary" disabled={disabled||uploading||dataBusy||!!remaining.length} onClick={()=>onRemove(q.id)}><Trash2 size={15}/>移除题目</button>
  </div>
  {!programming?<>{commonFields}
  {['single','multiple'].includes(q.type)&&<>
   <p className="muted">勾选正确选项。</p>
   {q.options.map((option:any,index:number)=><div className="option-editor" key={option.id}>
    <label className="option-correct">
     <input aria-label={`${option.id} 正确答案`} type={q.type==='single'?'radio':'checkbox'} name={`answer-${q.id}`} checked={q.type==='single'?q.answer===option.id:(q.answer||[]).includes(option.id)} onChange={e=>change('answer',q.type==='single'?option.id:e.target.checked?[...(q.answer||[]),option.id]:(q.answer||[]).filter((id:string)=>id!==option.id))}/>
     <span>{option.id}</span>
    </label>
    <div className="option-fields">
     <input required aria-label={`选项 ${option.id}`} value={option.text} onChange={e=>change('options',q.options.map((v:any,i:number)=>i===index?{...v,text:e.target.value}:v))}/>
     <button type="button" className="text-button" disabled={q.options.length<=2} onClick={()=>onChange({...latest.current,options:q.options.filter((_:any,i:number)=>i!==index),answer:q.type==='single'?(q.answer===option.id?'':q.answer):(q.answer||[]).filter((id:string)=>id!==option.id)})}>移除</button>
    </div>
   </div>)}
   <button type="button" className="secondary" disabled={q.options.length>=26} onClick={()=>{const id='ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').find(id=>!q.options.some((v:any)=>v.id===id));change('options',[...q.options,{id,text:''}]);}}><Plus size={14}/>添加选项</button>
  </>}
  {q.type==='fill'&&<><PlainTextArea label="可接受答案（每行一个）" aria-label="可接受答案（每行一个）" required value={(q.answer||[]).join('\n')} onChange={e=>change('answer',e.target.value.split('\n'))}/><label className="checkbox"><input type="checkbox" checked={q.trim!==false} onChange={e=>change('trim',e.target.checked)}/>忽略首尾空格</label><label className="checkbox"><input type="checkbox" checked={!!q.ignore_case} onChange={e=>change('ignore_case',e.target.checked)}/>忽略大小写</label></>}
  {q.type==='open'&&<p className="muted">学生提交后，由教师评分。</p>}
   {attachmentsEditor}
  </>:<>
   <div className="sc-question-tabs" role="tablist" aria-label="编程题配置">
    {questionPanels.map(({id,title},index)=><button key={id} type="button" role="tab" id={tabsId+'-'+id+'-tab'}
     aria-controls={tabsId+'-'+id+'-panel'} aria-selected={panel===id} tabIndex={panel===id?0:-1}
     ref={node=>{tabRefs.current[id]=node;}} onClick={()=>setPanel(id)} onKeyDown={event=>selectByKey(event,index)}>{title}</button>)}
   </div>
   {historicalRuntimeUnavailable&&<div className="sc-question-offstage-error">
    <p className="notice" role="status">当前配置的判题环境暂不可用。历史值会保留；新建或发布前请选用可用环境。</p>
    {panel!=='judge'&&<button type="button" className="text-button" onClick={()=>{setPanel('judge');tabRefs.current.judge?.focus();}}>查看判题环境</button>}
   </div>}
   {panel!=='prompt'&&(attachmentError||uploading||remaining.length>0)&&<div className="sc-question-offstage-error">
    {uploading&&<div className="upload-transfer"><p id={tabsId+'-attachment-offstage'} role="status">{attachmentStatus||'正在上传题目附件…'}</p>
     <progress max={100} value={attachmentProgress} aria-label="当前附件处理进度" aria-describedby={tabsId+'-attachment-offstage'}/></div>}<ErrorMessage message={attachmentError}/><button type="button" className="text-button" onClick={revealAttachmentFeedback}>查看附件</button>
   </div>}
   {panel!=='student'&&(dataError||dataBusy)&&<div className="sc-question-offstage-error">
    {dataBusy&&<p role="status">{dataStatus||'正在保存运行资料…'}</p>}<ErrorMessage message={dataError}/><button type="button" className="text-button" onClick={()=>{setPanel('student');requestAnimationFrame(()=>{const region=runtimeDataRegion.current;if(!region)return;const target=runtimeDataError.current??runtimeDataStatus.current??region;target.scrollIntoView({block:'center',inline:'nearest'});target.focus({preventScroll:true});});}}>查看运行资料</button>
   </div>}
   {renderPanel('prompt',<>{commonFields}
    {!draftMode&&<details className="form-stage" ref={attachmentDisclosure} open={attachmentInitiallyOpen}><summary>题目附件与大小限制（可选）<small>{attachments.length} / 8</small></summary>{attachmentsEditor}</details>}
   </>)}
   {renderPanel('student',<>
    <p className="muted">这里的源码、样例和运行资料向学生公开。</p>
    <div className="upload-box"><div className="section-actions"><strong>公开样例</strong><span className="muted">学生可直接运行，正式测试仍保持隐藏。</span></div>{(q.samples||[]).map((sample:any,index:number)=><fieldset key={index}><legend>公开样例 {index+1}</legend><div className="form-grid"><PlainTextArea label="样例输入" value={sample.input||''} onChange={e=>change('samples',q.samples.map((v:any,i:number)=>i===index?{...v,input:e.target.value}:v))}/><PlainTextArea label="预期输出" value={sample.expected||''} onChange={e=>change('samples',q.samples.map((v:any,i:number)=>i===index?{...v,expected:e.target.value}:v))}/></div><button type="button" className="text-button" onClick={()=>change('samples',q.samples.filter((_:any,i:number)=>i!==index))}>移除样例</button></fieldset>)}<button type="button" className="secondary" onClick={()=>change('samples',[...(q.samples||[]),{input:'',expected:''}])}>添加公开样例</button></div>{source('starter_files','学生初始源码','学生开始作答时可见，可设置多个源文件。','添加初始源码','学生初始源码编辑器',createStarter,50)}
  {!draftMode&&q.type==='java'&&<section ref={runtimeDataRegion} tabIndex={-1} className="upload-box" aria-label="程序运行资料"><strong>程序运行资料（公开）</strong><p>学生可下载；每次试跑和正式判题都按原字节放到工作目录，只读。代码用下列文件名读取，不用于隐藏测试。</p>
    <UploadPicker label="添加 TXT / 图片" buttonLabel="添加 TXT / 图片" multiple accept=".txt,.png,.jpg,.jpeg,.gif,.webp,.bmp" drop={false} disabled={dataBlocked||((q.runtime_files||[]).length>=8)} onFiles={files=>void addData(files)} description={dataFileLimit===null?'正在读取资料大小限制…':`单个资料最多 ${dataFileLimit} MiB，同题合计 4 MiB，最多 8 个。不压缩原始文件。`}/>
    {policy.error&&<div className="actions"><small className="error" role="alert">无法读取资料限制</small><button type="button" className="text-button" onClick={()=>void policy.refetch()}>重试</button></div>}
    {!!q.runtime_files?.length&&<ul className="question-runtime-files">{q.runtime_files.map((a:any)=><li key={a.id} className="question-runtime-file"><div><a download={a.name} href={`/api/v1/classes/${classId}/question-data/${a.id}`}>{a.name}</a><small>{a.size} B</small></div><button type="button" className="text-button" disabled={disabled||dataBusy||uploading||!!remaining.length} onClick={()=>change('runtime_files',q.runtime_files.filter((v:any)=>v.id!==a.id))}>移除 {a.name}</button></li>)}</ul>}
    {dataError&&panel==='student'&&<small ref={runtimeDataError} role="alert" tabIndex={-1}>{dataError}</small>}{dataStatus&&<p ref={runtimeDataStatus} className="muted" role="status" tabIndex={-1}>{dataStatus}</p>}
    {dataRetryFiles.length>0&&<button type="button" className="text-button question-runtime-retry" disabled={dataBlocked} onClick={()=>void addData(dataRetryFiles)}>重试未完成的运行资料</button>}
    {dataBusy&&<button type="button" className="text-button" onClick={()=>dataController.current?.abort()}>取消运行资料上传</button>}</section>}
   </>)}
   {renderPanel('judge',<>
    <p className="muted">仅教师可见；这些设置用于正式判题。</p>
    <div className="form-grid assessment-compact-fields">
    <label>编程语言<select disabled={disabled} value={lang} onChange={e=>switchLang(e.target.value as Language)}>
      {Object.entries(runtimes).map(([id,r])=>{const available=offeredJudgeTargets(judgeRuntimes,id as Language).length>0;return <option key={id} value={id} disabled={!available}>{r.name}{available?'':'（暂不可用）'}</option>;})}
    </select></label>
    {lang!=='python'&&<label>判题 JDK<select disabled={q.judge_mode==='junit'||disabled} value={q.jdk_target??21} onChange={e=>{const target=Number(e.target.value);if((target===21||target===25)&&offeredTargets.includes(target))change('jdk_target',target);}}>
      {([21,25] as const).filter(target=>q.judge_mode!=='junit'||target===21||q.jdk_target===target).map(target=><option key={target} value={target} disabled={!offeredTargets.includes(target)}>JDK {target}{offeredTargets.includes(target)?'':'（暂不可用）'}</option>)}
    </select></label>}
    <label>判题方式<select disabled={disabled} value={q.judge_mode} onChange={e=>{if(e.target.value==='junit'&&!offeredTargets.includes(21))return;onChange({...latest.current,judge_mode:e.target.value,jdk_target:e.target.value==='junit'?21:q.jdk_target??21});}}>
      <option value="stdin">标准输入与输出</option>
      {lang!=='python'&&<option value="junit" disabled={!offeredTargets.includes(21)}>JUnit 5{offeredTargets.includes(21)?'':'（JDK 21 暂不可用）'}</option>}
    </select></label></div><label>{lang==='python'?'入口脚本':'入口类'}<input aria-label={lang==='python'?'入口脚本':'入口类'} required value={q.entrypoint??runtime.entry} onChange={e=>change('entrypoint',e.target.value)}/></label><details className="form-stage"><summary>{runtime.name} 运行资源<small>{q.time_limit_ms} 毫秒 · {q.memory_limit_mb} MiB</small></summary><div className="form-grid assessment-compact-fields assessment-compact-pair"><label>运行时间限制（毫秒）<input type="number" min={100} max={30000} value={q.time_limit_ms} onChange={e=>change('time_limit_ms',Number(e.target.value))}/></label><label>内存限制（MB）<input type="number" min={64} max={2048} value={q.memory_limit_mb} onChange={e=>change('memory_limit_mb',Number(e.target.value))}/></label></div></details>
    {source('dependencies','教师依赖源码','随学生代码一起编译，不向学生公开。','添加依赖源码','教师依赖源码编辑器',createDependency,20)}{q.judge_mode==='stdin'?<><h4>隐藏测试用例</h4><label>输出比较规则<select aria-label="输出比较规则" value={q.exact_output?'exact':'whitespace'} onChange={e=>change('exact_output',e.target.value==='exact')}><option value="whitespace">忽略空白差异</option><option value="exact">严格匹配全部字符</option></select></label>{(q.tests||[]).map((test:any,index:number)=><fieldset key={index}><legend>测试用例 {index+1}</legend><div className="form-grid"><PlainTextArea label="标准输入" value={test.input} onChange={e=>change('tests',q.tests.map((t:any,i:number)=>i===index?{...t,input:e.target.value}:t))}/><PlainTextArea label="预期输出" value={test.expected} onChange={e=>change('tests',q.tests.map((t:any,i:number)=>i===index?{...t,expected:e.target.value}:t))}/></div><label>权重<input type="number" min={1} value={test.weight||1} onChange={e=>change('tests',q.tests.map((t:any,i:number)=>i===index?{...t,weight:Number(e.target.value)}:t))}/></label><button type="button" className="text-button" onClick={()=>change('tests',q.tests.filter((_:any,i:number)=>i!==index))}>移除用例</button></fieldset>)}<button type="button" className="secondary" onClick={()=>change('tests',[...(q.tests||[]),{input:'',expected:'',weight:1}])}>添加测试用例</button></>:<><PlainTextArea label="测试类名（每行一个）" aria-label="测试类名（每行一个）" value={junitText} onChange={e=>{setJunitText(e.target.value);const classes=Array.from(new Set<string>(e.target.value.split('\n').map(value=>value.trim()).filter(Boolean)));const weights=Object.fromEntries(classes.map(name=>[name,(q.junit_weights||{})[name]??1]));onChange({...latest.current,junit_classes:classes,junit_weights:weights});}}/>{(q.junit_classes||[]).length>0&&<div className="form-grid">{(q.junit_classes||[]).map((name:string)=><label key={name}>{name} 权重<input aria-label={`${name} 权重`} type="number" min={0.1} max={1000} step="any" value={(q.junit_weights||{})[name]??1} onChange={e=>change('junit_weights',{...(q.junit_weights||{}),[name]:Number(e.target.value)})}/></label>)}</div>}{source('junit','JUnit 测试源码','用于正式判题，仅教师可见。','添加 JUnit 文件','JUnit 代码编辑器',createJUnit,50)}</>}
   </>)}
  </>}
 </section>;
});
