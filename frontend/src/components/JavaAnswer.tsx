import {useJudgeProgressOverlay} from './JudgeProgressOverlay';
import {withRequestTimeout} from '../lib/requestTimeout';
import {randomUuid} from '../lib/uuid';
import {languageOf,runtimes,template} from './programming';
import {explicitAnswerLanguage,isJvmAnswerLanguage,jvmSourceLanguage,supportsJvmAnswers,type JvmAnswerLanguage} from '../lib/jvmAnswerLanguage';
import JavaWindow from './JavaWindow';
import {teacherTrial,storedTrial,readTrial} from '../lib/teacherTrial';
import {memo,useCallback,useContext,useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {CurrentAvatarContext} from './UserAvatar';
import {makeCodeHistory} from '../lib/codeHistory';
import {Check,Clock3,LoaderCircle,Play,TriangleAlert,X} from 'lucide-react';
import UploadPicker from './UploadPicker';
import './question-upload.css';
import './jvm-answer-language.css';
import JavaFileWorkspace,{type JavaFile} from './JavaFileWorkspace';
import {ApiError,request} from '../lib/api';
import {ErrorMessage} from './ui';
import JudgeDiagnostics from './JudgeDiagnostics';
import {connectJobEvents,judgeProgress,terminalJob,watchJobStatus,type JudgeProgress} from '../lib/jobStatus';
const trialVerdicts:Record<string,string>={accepted:'测试全部通过',wrong_answer:'测试样例未通过',compile_error:'编译错误',
 runtime_error:'运行异常',time_or_memory_limit:'达到时间或内存限制'};
const runVerdicts:Record<string,string>={completed:'运行完成',compile_error:'编译错误',runtime_error:'运行异常',
 time_or_memory_limit:'达到时间或内存限制',failed:'执行服务暂不可用',cancelled:'运行已取消'};
const resultFailures=new Set(['wrong_answer','compile_error','runtime_error','time_or_memory_limit','failed','cancelled']);
const sourceSnapshot=(files:JavaFile[])=>JSON.stringify(files.map(({name,content})=>[name,content]).sort(([a],[b])=>a<b?-1:a>b?1:0));
const historyTime=(value?:string)=>{
 if(!value)return null;
 const parsed=new Date(value);
 return Number.isFinite(parsed.valueOf())?parsed:null;
};
type SourceAnswer={files:JavaFile[];language?:JvmAnswerLanguage};
type RunIntent=SourceAnswer&{id:string;attemptId:string;question_id:string;stdin:string};
type PendingRunRecovery='check'|'retry';

export default memo(function JavaAnswer({navigationView,attemptId,semanticEnabled=false,trialRevision,question,value,onChange,readOnly=false,allowImport=true,allowRun=true,exam=false}:{navigationView?:{selected:string;positions:Map<string,number>};attemptId:string;semanticEnabled?:boolean;trialRevision?:number;question:any;value:any;onChange:(questionId:string,value:SourceAnswer)=>void;readOnly?:boolean;allowImport?:boolean;allowRun?:boolean;exam?:boolean}){
 const {userId}=useContext(CurrentAvatarContext);
 const [runProgress,setRunProgress]=useState<JudgeProgress|null>(null);
 const [runFailure,setRunFailure]=useState(false),[feedbackDismissed,setFeedbackDismissed]=useState(false);
 const [editorInitiated,setEditorInitiated]=useState(false);
 const runInFlight=useRef(false),resumeInFlight=useRef(false);
 const runRequest=useRef<AbortController|null>(null),pendingRun=useRef<RunIntent|null>(null);
 const [runRecovery,setRunRecovery]=useState<PendingRunRecovery|null>(null);
 useEffect(()=>{
  setRunRecovery(null);
  return()=>{runRequest.current?.abort();runRequest.current=null;pendingRun.current=null;runInFlight.current=false;};
 },[attemptId,question.id]);
 const languageId=useId();
 const progressId=useId(),toolbarRunButton=useRef<HTMLButtonElement>(null);
 const [runNumber,setRunNumber]=useState(0);
 const [resumeBusy,setResumeBusy]=useState(false);
 const [historical,setHistorical]=useState<{source:string;language:string;updatedAt?:string}|null>(null);
 const previous=trialRevision!==undefined?storedTrial(attemptId,question.id):null;
 async function resumeTrial(){
  if(!previous||resumeInFlight.current||runInFlight.current)return;
  resumeInFlight.current=true;setResumeBusy(true);setError('');setRunProgress(null);setRunFailure(false);try{
   let updatedAt:string|undefined;
   const restored=await readTrial(previous,()=>{},time=>{updatedAt=time;});
   setHistorical({source:sourceSnapshot(latest.current.files),language:restored?.runtime?.language??latest.current.answerLanguage,updatedAt});
   setExpectedSample(null);
   setResult(restored);
  }catch(e){setError((e as Error).message);}finally{resumeInFlight.current=false;setResumeBusy(false);}
 }
 const trialJUnit=trialRevision!==undefined&&question.judge_mode==='junit';
 const lang=languageOf(question),runtime=runtimes[lang];
 const jvmAnswers=supportsJvmAnswers(lang,question.jvm_answer_languages);
 const chosenLanguage=explicitAnswerLanguage(lang,value?.language);
 const answerLanguage=chosenLanguage??lang;
 const languageField=chosenLanguage?{language:chosenLanguage}:{};
 const fallback=[template(lang,question.entrypoint||runtime.entry)];
 const starter:JavaFile[]=question.starter_files?.length?question.starter_files:fallback;
 const files:JavaFile[]=value?.files?.length?value.files:readOnly?[]:starter;
 const alternateUnavailable=!jvmAnswers&&isJvmAnswerLanguage(lang)&&
  (!!chosenLanguage||files.some(file=>{const syntax=jvmSourceLanguage(file.name);return !!syntax&&syntax!==lang;}));
 const history=makeCodeHistory(trialRevision===undefined?'attempt':'trial',userId,
  [attemptId,String(question.id??''),lang,...(trialRevision===undefined?[]:[String(trialRevision)])],{files:starter},
  question.starter_files?.length?'恢复题目提供的初始文件':'恢复这道题的默认代码模板',exam);
 const [importRevision,setImportRevision]=useState(0),[stdin,setStdin]=useState(''),[job,setJob]=useState<string|null>(null),[result,setResult]=useState<any>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [expectedSample,setExpectedSample]=useState<string|null>(null),[importing,setImporting]=useState(false),[importStatus,setImportStatus]=useState(''),[importError,setImportError]=useState(''),[jobRetry,setJobRetry]=useState(0),[statusUnavailable,setStatusUnavailable]=useState(false);
 const importRequest=useRef<AbortController|null>(null),importPicker=useRef<HTMLButtonElement>(null);
 const importFocus=useRef<{origin:HTMLButtonElement;abandoned:boolean;cleanup:()=>void}|null>(null);
 const importRevealCleanup=useRef<(()=>void)|null>(null);
 function rememberImportFocus(origin:HTMLButtonElement|null){
  importRevealCleanup.current?.();importFocus.current?.cleanup();importFocus.current=null;
  if(exam||!origin||document.activeElement!==origin)return;
  const pending={origin,abandoned:false,cleanup:()=>document.removeEventListener('focusin',onFocus)};
  function onFocus(event:FocusEvent){if(event.target!==origin&&event.target!==document.body)pending.abandoned=true;}
  importFocus.current=pending;document.addEventListener('focusin',onFocus);
 }
 useLayoutEffect(()=>{
  const pending=importFocus.current;if(!pending||importing)return;
  importFocus.current=null;pending.cleanup();
  const target=importPicker.current;
  if(!exam&&!pending.abandoned&&target?.isConnected&&!target.disabled&&document.hasFocus()&&(document.activeElement===document.body||document.activeElement===pending.origin)){
   target.focus();
   const workspace=target.closest<HTMLElement>('.java-file-workspace'),stage=workspace?.querySelector<HTMLElement>('.java-workspace-editor-stage');
   if(workspace&&stage&&typeof ResizeObserver!=='undefined'){
    const dimensions=()=>[workspace.offsetHeight,workspace.offsetWidth,stage.offsetHeight,stage.offsetWidth].join(':');
    let previous=dimensions();
    const cleanup=()=>{
     observer.disconnect();window.clearTimeout(timer);target.removeEventListener('blur',cleanup);
     window.removeEventListener('wheel',cleanup,true);window.removeEventListener('touchstart',cleanup,true);window.removeEventListener('pointerdown',cleanup,true);window.removeEventListener('keydown',cleanup,true);
     if(importRevealCleanup.current===cleanup)importRevealCleanup.current=null;
    };
    const observer=new ResizeObserver(()=>{
     if(!target.isConnected||document.activeElement!==target){cleanup();return;}
     const next=dimensions();if(next===previous)return;previous=next;
     const r=target.getBoundingClientRect();
     if(r.top<0||r.bottom>innerHeight||!target.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))){cleanup();target.scrollIntoView({block:'center',inline:'nearest'});}
    });
    const timer=window.setTimeout(cleanup,1500);
    importRevealCleanup.current=cleanup;target.addEventListener('blur',cleanup,{once:true});
    window.addEventListener('wheel',cleanup,{capture:true,passive:true});window.addEventListener('touchstart',cleanup,{capture:true,passive:true});window.addEventListener('pointerdown',cleanup,true);window.addEventListener('keydown',cleanup,true);
    observer.observe(workspace);observer.observe(stage);
   }
  }
 },[exam,importing,importRevision]);
 const latest=useRef({value,readOnly,allowImport,files,answerLanguage,chosenLanguage});latest.current={value,readOnly,allowImport,files,answerLanguage,chosenLanguage};
 useEffect(()=>()=>{importRevealCleanup.current?.();importFocus.current?.cleanup();importFocus.current=null;const pending=importRequest.current;importRequest.current=null;pending?.abort();},[]);
 useEffect(()=>{if(readOnly||!allowImport){importRequest.current?.abort();setImportStatus('');setImportError('');}},[readOnly,allowImport]);
 const updateFiles=useCallback((files:JavaFile[])=>{
  const language=latest.current.chosenLanguage;
  onChange(question.id,language?{files,language}:{files});
 },[onChange,question.id]);
 useEffect(()=>{
  if(!job)return;
  const endpoint=`/attempts/${attemptId}/jobs/${job}` as const;
  const permanentError=(error:unknown)=>error instanceof ApiError&&[401,403,404,410,423,428].includes(error.status);
  return watchJobStatus({
   read:signal=>request(endpoint,'GET',undefined,signal),
   connect:(onJob,onError)=>connectJobEvents(endpoint,onJob,onError),
   onValue:value=>{
    setStatusUnavailable(false);setError('');setRunProgress(judgeProgress(value.status,value.judge_phase,'java_run'));
    if(terminalJob(value.status)){runInFlight.current=false;setJob(null);setResult(value.result||{status:value.status});}
   },
   onUnavailable:error=>{setStatusUnavailable(true);setError(permanentError(error)?(error as Error).message:'暂时无法读取运行状态，可重新查询当前任务。');},
   permanentError
  });
 },[job,attemptId,jobRetry]);
 async function run(input=stdin,expected:string|null=null,origin:'editor'|'external'='external'){
  if(!allowRun||alternateUnavailable||readOnly||runInFlight.current||resumeInFlight.current||importRequest.current||pendingRun.current||job)return;
  runInFlight.current=true;
  setRunNumber(sequence=>sequence+1);
  setError('');setStatusUnavailable(false);setHistorical(null);setResult(null);setRunProgress(null);setRunFailure(false);
  setFeedbackDismissed(false);setEditorInitiated(origin==='editor');setExpectedSample(expected);if(input!==stdin)setStdin(input);setBusy(true);
  let handedOff=false;
  try{
   if(trialRevision!==undefined){
    setResult(await teacherTrial(attemptId,{revision:trialRevision,run_question:question.id,question_ids:[question.id],answers:{[question.id]:{files,...languageField}},stdin:input},()=>{},setRunProgress));
    return;
   }
   const intent={id:randomUuid(),attemptId,question_id:question.id,files:files.map(file=>({...file})),...languageField,stdin:input};
   pendingRun.current=intent;
   handedOff=await performRunAction(intent,'submit');
  }catch(e){setRunFailure(true);setError((e as Error).message);}
  finally{if(!handedOff)runInFlight.current=false;setBusy(false);}
 }

 async function performRunAction(intent:RunIntent, action:'submit'|'check'):Promise<boolean>{
  const controller=new AbortController();
  runRequest.current=controller;
  const options={signal:controller.signal};
  function accept(id:unknown,status?:unknown,phase?:unknown){
   if(typeof id!=='string'||!id)throw new Error('未取得运行任务编号。');
   if(controller.signal.aborted||pendingRun.current!==intent)return false;
   pendingRun.current=null;
   setRunRecovery(null);setRunFailure(false);setError('');
   if(typeof status==='string')setRunProgress(judgeProgress(status,phase,'java_run'));
   setJob(id);return true;
  }
  async function check(){
   try{
    const state=await withRequestTimeout(signal=>request(`/attempts/${attemptId}/jobs/${intent.id}?lookup=run_request`,'GET',undefined,signal),options);
    if(state?.kind!=='java_run'||judgeProgress(state.status).phase==='unavailable')throw new Error('原运行请求响应格式无效。');
    return accept(state.id,state.status,state.judge_phase);
   }catch(error){
    if(controller.signal.aborted)return false;
    setRunRecovery(error instanceof ApiError&&error.status===404?'retry':'check');
    return false;
   }
  }
  try{
   if(action==='check')return await check();
   try{
    const reply=await withRequestTimeout(signal=>request(`/attempts/${attemptId}/run`,'POST',{
     request_id:intent.id,question_id:intent.question_id,files:intent.files,...(intent.language?{language:intent.language}:{}),stdin:intent.stdin
    },signal),options);
    return accept(reply?.job_id,reply?.status,reply?.judge_phase);
   }catch(error){
    if(controller.signal.aborted)return false;
    if(error instanceof ApiError&&error.status>=400&&error.status<500&&error.status!==408&&error.status!==409){
     pendingRun.current=null;setRunRecovery(null);throw error;
    }
    setRunRecovery('check');return await check();
   }
  }finally{
   if(runRequest.current===controller)runRequest.current=null;
  }
 }
 async function recoverRun(){
  const intent=pendingRun.current;
  if(!intent||intent.attemptId!==attemptId||intent.question_id!==question.id||!runRecovery||!allowRun||readOnly||runInFlight.current||resumeInFlight.current||importRequest.current||job)return;
  runInFlight.current=true;setBusy(true);setError('');
  let handedOff=false;
  try{handedOff=await performRunAction(intent,runRecovery==='check'?'check':'submit');}
  catch(error){setRunFailure(true);setError((error as Error).message);}
  finally{if(!handedOff)runInFlight.current=false;setBusy(false);}
 }

 async function importFiles(input:File[]){
  if(!latest.current.allowImport||latest.current.readOnly||runInFlight.current||resumeInFlight.current||importRequest.current||job||!input.length)return;
  const original=latest.current.value;
  if(original?.files?.some((file:JavaFile)=>file.content.trim())&&!window.confirm('导入将替换当前所有源码文件。是否继续？'))return;
  const controller=new AbortController();
  rememberImportFocus(importPicker.current);
  importRequest.current=controller;setError('');setImportError('');setImportStatus(`正在导入 ${input.length} 个文件…`);setImporting(true);
  try{
   const form=new FormData();for(const file of input)form.append('file',file);
   const value=await request(`/attempts/${attemptId}/import-code?${new URLSearchParams({question_id:question.id})}`,'POST',form,controller.signal);
   if(controller.signal.aborted||latest.current.readOnly||!latest.current.allowImport)return;
   if(latest.current.value!==original){setImportStatus('');setImportError('导入期间源代码已修改，请重新导入。');return;}
   if(!Array.isArray(value?.files))throw new Error('服务器未返回导入的源码文件。');
   updateFiles(value.files);setImportRevision(value=>value+1);setImportStatus('源码已导入。');
  }catch(e){if(!controller.signal.aborted){setImportStatus('');setImportError((e as Error).message);}}
  finally{if(importRequest.current===controller){importRequest.current=null;setImporting(false);}}
 }
 const runLabel=trialJUnit?'运行 JUnit 测试':'运行代码';
 const disabledRun=!allowRun||alternateUnavailable||busy||resumeBusy||importing||!!job||!!runRecovery;
 const resultStatus=result&&(trialJUnit?result.verdict??result.status:result.status);
 const resultLabel=resultStatus&&((trialJUnit?trialVerdicts[resultStatus]:undefined)||runVerdicts[resultStatus]||'已取得运行结果');
 const failed=runFailure||resultFailures.has(resultStatus);
 const phase=(statusUnavailable||runRecovery)?'unavailable':failed?(resultStatus==='cancelled'||runProgress?.phase==='cancelled'?'cancelled':'failed'):
  runProgress?.phase??(busy?'submitting':job?'checking':result&&!historical?'finished':'idle');
 const phaseLabel=runRecovery?(busy?'正在核对原运行请求':runRecovery==='check'?'暂时无法确认是否已提交运行':'尚未查到原运行请求'):statusUnavailable?'暂时无法读取运行状态':failed?(resultLabel||(runProgress?.terminal?runProgress.label:'运行未完成')):
  runProgress?.label??(busy?'正在提交运行请求':job?'已收到运行编号，正在查询状态':result&&!historical?'已取得运行结果':'');
 useJudgeProgressOverlay(progressId,runNumber&&!historical?String(runNumber):undefined,'代码运行',phase,phaseLabel);
 const Icon=phase==='failed'||phase==='cancelled'||phase==='unavailable'?TriangleAlert:phase==='finished'?Check:
  phase==='queued'?Clock3:phase==='idle'?Play:LoaderCircle;
 const toolbarRun=allowRun&&<><button type="button" ref={toolbarRunButton} className="java-toolbar-run" aria-label={runLabel} title={runLabel+(phaseLabel?' · '+phaseLabel:'')}
  aria-describedby={progressId} aria-busy={busy||!!job} data-run-phase={phase} disabled={disabledRun} onClick={()=>void run(stdin,null,'editor')}>
  <Icon size={18} aria-hidden="true"/><span className="java-toolbar-button-text">运行</span>
 </button><span id={progressId} className="java-toolbar-run-status" role="status">{phaseLabel}</span></>;
 const outputNote=result?.output_hidden?'教师私有测试的原始输出不显示。':
  result?.output_unavailable?'此旧记录的原始输出不可用，可以重新运行。':'';
 const dismissFeedback=()=>{setFeedbackDismissed(true);if(!toolbarRunButton.current?.disabled)toolbarRunButton.current?.focus({preventScroll:true});};
 const feedback=!historical&&!feedbackDismissed&&(failed||statusUnavailable)&&<section className="java-run-feedback" aria-label="运行结果提示"
  onKeyDown={e=>{if(e.key==='Escape'&&!e.nativeEvent.isComposing){e.preventDefault();e.stopPropagation();dismissFeedback();}}}>
  <header><strong role="alert">{phaseLabel}</strong>
   <button type="button" className="secondary" aria-label="关闭运行提示" title="关闭运行提示" onClick={dismissFeedback}><X size={17} aria-hidden="true"/></button>
  </header>
  {statusUnavailable?<button type="button" className="secondary" onClick={()=>{setStatusUnavailable(false);setError('');setJobRetry(n=>n+1);}}>重新查询运行状态</button>:
   <>{result&&<JudgeDiagnostics result={result}/>}
    {outputNote&&<p>{outputNote}</p>}{runFailure&&<p>代码已保留。可重试，或查看下方运行结果。</p>}</>}
 </section>;
 const timestamp=historyTime(historical?.updatedAt);
 const historyBadge=historical&&<span className="run-result-context">
  <span className="run-result-history" title="历史结果未与当前源码核对。">上次运行{timestamp&&<> · <time dateTime={historical.updatedAt}>{timestamp.toLocaleString([],{dateStyle:'short',timeStyle:'short'})}</time></>}</span>
  {sourceSnapshot(files)!==historical.source&&<span className="run-result-dirty" title="打开上次运行结果后，当前源码发生了修改。">代码已修改</span>}
  {answerLanguage!==historical.language&&<span className="run-result-dirty">作答语言已修改</span>}
 </span>;
 const answerLanguageControl=(workspaceReadOnly:boolean)=>(jvmAnswers||alternateUnavailable)&&<div className="jvm-answer-language">
  {(workspaceReadOnly||alternateUnavailable)?<p className="muted">作答语言：{answerLanguage==='java'?'Java':'Kotlin'}</p>:<>
   <label htmlFor={languageId}>作答语言</label>
   <select id={languageId} aria-describedby={languageId+'-help'} value={answerLanguage}
    disabled={busy||importing||resumeBusy||!!job||!!runRecovery}
    onChange={e=>{
     const selected=e.target.value;
     if(!jvmAnswers||!isJvmAnswerLanguage(selected)||selected===answerLanguage||runInFlight.current||resumeInFlight.current||!!importRequest.current||!!pendingRun.current)return;
     const language=explicitAnswerLanguage(lang,selected);
     if(result&&!historical)setHistorical({source:sourceSnapshot(files),language:answerLanguage});
     onChange(question.id,language?{files,language}:{files});
    }}>
    <option value="java">Java{lang==='java'?'（题目默认）':''}</option>
    <option value="kotlin">Kotlin{lang==='kotlin'?'（题目默认）':''}</option>
   </select>
   <small id={languageId+'-help'} className="muted">用于试运行和提交；切换不会更改现有文件。</small>
  </>}
  {alternateUnavailable&&<small className="muted" role="status">已保留作答语言和源文件。当前环境暂不支持此草稿的 Java/Kotlin 组合，无法试运行。</small>}
 </div>;
 return <div className="java-answer"><JavaFileWorkspace navigationView={navigationView} history={history} historyDisabled={busy||importing} focusDisabled={importing} scope={semanticEnabled?{kind:trialRevision===undefined?'attempts':'assessments',id:attemptId,question:question.id}:undefined} language={lang} workspaceHeader={answerLanguageControl} jvmAnswerLanguage={(jvmAnswers||alternateUnavailable)&&isJvmAnswerLanguage(answerLanguage)?answerLanguage:undefined} jvmFileEditing={jvmAnswers} key={importRevision} files={files} onChange={updateFiles} readOnly={readOnly||alternateUnavailable} toolbarActions={!readOnly?toolbarRun:undefined} editorFeedback={!readOnly?feedback:undefined} editorFeedbackRequireVisible={!editorInitiated} extraActions={allowImport&&!readOnly&&!alternateUnavailable?<div className="java-import-actions"><UploadPicker buttonRef={importPicker} label={jvmAnswers?'导入 .java / .kt / ZIP':`导入 ${runtime.ext} / ZIP`} multiple accept={(jvmAnswers?'.java,.kt':runtime.ext)+',.zip'} compact drop={false} disabled={busy||importing||resumeBusy||!!job} onFiles={files=>void importFiles(files)}/>{importStatus&&<p className="muted" role="status">{importStatus}</p>}{importError&&<ErrorMessage message={exam&&trialRevision===undefined?'操作未完成，请重试或联系教师。':importError}/>} {importing&&<button type="button" className="text-button" onClick={event=>{rememberImportFocus(event.currentTarget);setImportStatus('已取消导入，原源码保留。');importRequest.current?.abort();}}>取消导入</button>}</div>:undefined}/>
 {!readOnly&&<>{!allowRun&&<p className="muted">本题暂不支持在线运行。</p>}{!trialJUnit&&<label>运行输入<textarea rows={3} value={stdin} onChange={e=>setStdin(e.target.value)} placeholder="输入公开样例或自己的调试数据"/></label>}<div className="section-actions"><span className="muted">{exam?'提交后统一评分。':question.judge_mode==='junit'?'提交后通过教师提供的 JUnit 测试判分。':'提交后通过教师提供的测试用例判分。'}</span><button type="button" className="java-primary-run" aria-label={runLabel} title={runLabel+(phaseLabel?' · '+phaseLabel:'')}
  aria-busy={busy||!!job} data-compact-label={!job&&!busy||undefined} disabled={disabledRun} onClick={()=>void run()}>
  <Icon size={15} aria-hidden="true"/><span className="java-run-label">运行</span>
  {!job&&!busy&&<span className="java-run-short-label" aria-hidden="true">运行</span>}
 </button></div></>}
 {previous&&!busy&&<button type="button" className="text-button" disabled={resumeBusy} aria-busy={resumeBusy} onClick={()=>void resumeTrial()}>{resumeBusy?'读取中…':'查看上次试运行结果'}</button>}
 {phaseLabel&&(busy||job)&&<small className="muted run-progress" role="status">{phaseLabel}</small>}
 <ErrorMessage message={error&&exam&&trialRevision===undefined?'操作未完成，请重试或联系教师。':error}/>
 {runRecovery&&!readOnly&&allowRun&&<div role="status" className="run-result-context">
  <span>{runRecovery==='retry'?'同一请求尚未可见；重试只使用原来的代码和输入，不会启动重复任务。':'服务器可能已接收请求。请先查看原请求状态。'}</span>
  <button type="button" className="secondary" disabled={busy||importing||resumeBusy||!!job} onClick={()=>void recoverRun()}>
   {runRecovery==='check'?'检查原运行请求':'重试原运行请求'}
  </button>
 </div>}
 {statusUnavailable&&job&&!readOnly&&<button type="button" className="secondary" onClick={()=>{setStatusUnavailable(false);setError('');setJobRetry(n=>n+1);}}>重新查询运行状态</button>}
 {result?.runtime&&<small className="muted">运行环境：{result.runtime.language} {result.runtime.version}{result.runtime.language!=='java'&&result.runtime.jdk_version?' · JDK '+result.runtime.jdk_version:''}</small>}
 {result&&trialJUnit&&<div className="run-output" role="status"><div className="run-result-heading"><strong>{resultLabel} · {result.score} / {result.max_score} 分</strong>{historyBadge}</div><JavaWindow png={outputNote?undefined:result.window_png}/><JudgeDiagnostics result={result}/>{outputNote&&<p>{outputNote}</p>}
  {(result.details?.classes||[result.details]).map((item:any,i:number)=>item?.started!=null&&<p key={i}>{question.junit_classes?.[i]||'JUnit'} 通过 {item.passed} / {item.started} 项测试</p>)}
 </div>}
 {result&&!trialJUnit&&<div className="run-output"><div className="run-result-heading"><strong>{resultLabel}</strong>{historyBadge}</div><JavaWindow png={outputNote?undefined:result.window_png}/>{result.stdout&&!outputNote&&<><small className="muted">标准输出</small><pre>{result.stdout}</pre></>}{result.stderr&&!outputNote&&<><small className="muted">标准错误</small><pre>{result.stderr}</pre></>}<JudgeDiagnostics result={result}/>{outputNote&&<p>{outputNote}</p>}{!result.window_png&&!result.stdout&&!result.stderr&&!outputNote&&!result.diagnostics?.length&&<pre>无输出</pre>}{expectedSample!==null&&<><small className="muted">预期输出</small><pre>{expectedSample||'（空输出）'}</pre></>}</div>}
 {!readOnly&&(question.samples||[]).length>0&&<div className="public-samples"><strong>公开样例</strong>{question.samples.map((sample:any,index:number)=><div className="run-output" key={index}><div className="section-actions"><span>样例 {index+1}</span><button type="button" className="secondary" disabled={disabledRun} onClick={()=>void run(sample.input||'',sample.expected||'')}>运行样例</button></div><small className="muted">输入</small><pre>{sample.input||'（空输入）'}</pre><small className="muted">预期输出</small><pre>{sample.expected||'（空输出）'}</pre></div>)}</div>}
 </div>;
});
