import {withRequestTimeout} from '../lib/requestTimeout';
import {randomUuid} from '../lib/uuid';
import {languageOf,runtimes,template} from './programming';
import JavaWindow from './JavaWindow';
import {teacherTrial,storedTrial,readTrial} from '../lib/teacherTrial';
import {memo,useCallback,useContext,useEffect,useId,useRef,useState} from 'react';
import {CurrentAvatarContext} from './UserAvatar';
import {makeCodeHistory} from '../lib/codeHistory';
import {Check,Clock3,LoaderCircle,Play,TriangleAlert,Upload,X} from 'lucide-react';
import JavaFileWorkspace,{type JavaFile} from './JavaFileWorkspace';
import {ApiError,request} from '../lib/api';
import {ErrorMessage} from './ui';
import JudgeDiagnostics from './JudgeDiagnostics';
import {connectJobEvents,judgeProgress,terminalJob,watchJobStatus,type JudgeProgress} from '../lib/jobStatus';
const trialVerdicts:Record<string,string>={accepted:'测试全部通过',wrong_answer:'部分测试未通过',compile_error:'编译错误',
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
type RunIntent={id:string;attemptId:string;question_id:string;files:JavaFile[];stdin:string};
type PendingRunRecovery='check'|'retry';

export default memo(function JavaAnswer({navigationView,attemptId,semanticEnabled=false,trialRevision,question,value,onChange,readOnly=false,allowImport=true,allowRun=true,exam=false}:{navigationView?:{selected:string;positions:Map<string,number>};attemptId:string;semanticEnabled?:boolean;trialRevision?:number;question:any;value:any;onChange:(questionId:string,value:{files:JavaFile[]})=>void;readOnly?:boolean;allowImport?:boolean;allowRun?:boolean;exam?:boolean}){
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
 const progressId=useId(),toolbarRunButton=useRef<HTMLButtonElement>(null);
 const [resumeBusy,setResumeBusy]=useState(false);
 const [historical,setHistorical]=useState<{source:string;updatedAt?:string}|null>(null);
 const previous=trialRevision!==undefined?storedTrial(attemptId,question.id):null;
 async function resumeTrial(){
  if(!previous||resumeInFlight.current||runInFlight.current)return;
  resumeInFlight.current=true;setResumeBusy(true);setError('');setRunProgress(null);setRunFailure(false);try{
   let updatedAt:string|undefined;
   const restored=await readTrial(previous,()=>{},time=>{updatedAt=time;});
   setHistorical({source:sourceSnapshot(latest.current.files),updatedAt});
   setExpectedSample(null);
   setResult(restored);
  }catch(e){setError((e as Error).message);}finally{resumeInFlight.current=false;setResumeBusy(false);}
 }
 const trialJUnit=trialRevision!==undefined&&question.judge_mode==='junit';
 const lang=languageOf(question),runtime=runtimes[lang];
 const fallback=[template(lang,question.entrypoint||runtime.entry)];
 const starter:JavaFile[]=question.starter_files?.length?question.starter_files:fallback;
 const files:JavaFile[]=value?.files?.length?value.files:readOnly?[]:starter;
 const history=makeCodeHistory(trialRevision===undefined?'attempt':'trial',userId,
  [attemptId,String(question.id??''),lang,...(trialRevision===undefined?[]:[String(trialRevision)])],{files:starter},
  question.starter_files?.length?'恢复题目提供的初始文件':'恢复这道题的默认代码模板',exam);
 const [importRevision,setImportRevision]=useState(0),[stdin,setStdin]=useState(''),[job,setJob]=useState<string|null>(null),[result,setResult]=useState<any>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [expectedSample,setExpectedSample]=useState<string|null>(null),[importing,setImporting]=useState(false),[jobRetry,setJobRetry]=useState(0),[statusUnavailable,setStatusUnavailable]=useState(false);
 const importRequest=useRef<AbortController|null>(null);
 const latest=useRef({value,readOnly,allowImport,files});latest.current={value,readOnly,allowImport,files};
 useEffect(()=>()=>importRequest.current?.abort(),[]);
 useEffect(()=>{if(readOnly||!allowImport)importRequest.current?.abort();},[readOnly,allowImport]);
 const updateFiles=useCallback((files:JavaFile[])=>onChange(question.id,{files}),[onChange,question.id]);
 useEffect(()=>{
  if(!job)return;
  const endpoint=`/attempts/${attemptId}/jobs/${job}` as const;
  const permanentError=(error:unknown)=>error instanceof ApiError&&[401,403,404,410,423,428].includes(error.status);
  return watchJobStatus({
   read:signal=>request(endpoint,'GET',undefined,signal),
   connect:(onJob,onError)=>connectJobEvents(endpoint,onJob,onError),
   onValue:value=>{
    setStatusUnavailable(false);setError('');setRunProgress(judgeProgress(value.status));
    if(terminalJob(value.status)){runInFlight.current=false;setJob(null);setResult(value.result||{status:value.status});}
   },
   onUnavailable:error=>{setStatusUnavailable(true);setError(permanentError(error)?(error as Error).message:'暂时无法读取运行状态，可重新查询当前任务。');},
   permanentError
  });
 },[job,attemptId,jobRetry]);
 async function run(input=stdin,expected:string|null=null,origin:'editor'|'external'='external'){
  if(!allowRun||readOnly||runInFlight.current||resumeInFlight.current||importRequest.current||pendingRun.current||job)return;
  runInFlight.current=true;
  setError('');setStatusUnavailable(false);setHistorical(null);setResult(null);setRunProgress(null);setRunFailure(false);
  setFeedbackDismissed(false);setEditorInitiated(origin==='editor');setExpectedSample(expected);if(input!==stdin)setStdin(input);setBusy(true);
  let handedOff=false;
  try{
   if(trialRevision!==undefined){
    setResult(await teacherTrial(attemptId,{revision:trialRevision,run_question:question.id,question_ids:[question.id],answers:{[question.id]:{files}},stdin:input},()=>{},setRunProgress));
    return;
   }
   const intent={id:randomUuid(),attemptId,question_id:question.id,files:files.map(file=>({...file})),stdin:input};
   pendingRun.current=intent;
   handedOff=await performRunAction(intent,'submit');
  }catch(e){setRunFailure(true);setError((e as Error).message);}
  finally{if(!handedOff)runInFlight.current=false;setBusy(false);}
 }

 async function performRunAction(intent:RunIntent, action:'submit'|'check'):Promise<boolean>{
  const controller=new AbortController();
  runRequest.current=controller;
  const options={signal:controller.signal};
  function accept(id:unknown,status?:unknown){
   if(typeof id!=='string'||!id)throw new Error('未取得运行任务编号。');
   if(controller.signal.aborted||pendingRun.current!==intent)return false;
   pendingRun.current=null;
   setRunRecovery(null);setRunFailure(false);setError('');
   if(typeof status==='string')setRunProgress(judgeProgress(status));
   setJob(id);return true;
  }
  async function check(){
   try{
    const state=await withRequestTimeout(signal=>request(`/attempts/${attemptId}/jobs/${intent.id}?lookup=run_request`,'GET',undefined,signal),options);
    if(state?.kind!=='java_run'||judgeProgress(state.status).phase==='unavailable')throw new Error('原运行请求响应格式无效。');
    return accept(state.id,state.status);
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
     request_id:intent.id,question_id:intent.question_id,files:intent.files,stdin:intent.stdin
    },signal),options);
    return accept(reply?.job_id,reply?.status);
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
  if(!intent||intent.attemptId!==attemptId||intent.question_id!==question.id||!runRecovery||!allowRun||readOnly||runInFlight.current||job)return;
  runInFlight.current=true;setBusy(true);setError('');
  let handedOff=false;
  try{handedOff=await performRunAction(intent,runRecovery==='check'?'check':'submit');}
  catch(error){setRunFailure(true);setError((error as Error).message);}
  finally{if(!handedOff)runInFlight.current=false;setBusy(false);}
 }

 async function importFiles(input:File[]){
  if(!allowImport||readOnly||runInFlight.current||importRequest.current||!input.length)return;
  const original=latest.current.value;
  if(original?.files?.some((file:JavaFile)=>file.content.trim())&&!window.confirm('导入将替换当前所有源码文件。是否继续？'))return;
  const controller=new AbortController();
  importRequest.current=controller;setError('');setImporting(true);
  try{
   const form=new FormData();for(const file of input)form.append('file',file);
   const value=await request(`/attempts/${attemptId}/import-code?${new URLSearchParams({question_id:question.id})}`,'POST',form,controller.signal);
   if(controller.signal.aborted||latest.current.readOnly||!latest.current.allowImport)return;
   if(latest.current.value!==original){setError('导入期间源代码已修改，请重新导入。');return;}
   onChange(question.id,value);setImportRevision(value=>value+1);
  }catch(e){if(!controller.signal.aborted)setError((e as Error).message);}
  finally{if(importRequest.current===controller){importRequest.current=null;setImporting(false);}}
 }
 const runLabel=trialJUnit?'运行 JUnit 测试':'运行代码';
 const disabledRun=!allowRun||busy||resumeBusy||importing||!!job||!!runRecovery;
 const resultStatus=result&&(trialJUnit?result.verdict??result.status:result.status);
 const resultLabel=resultStatus&&((trialJUnit?trialVerdicts[resultStatus]:undefined)||runVerdicts[resultStatus]||'已取得运行结果');
 const failed=runFailure||resultFailures.has(resultStatus);
 const phase=(statusUnavailable||runRecovery)?'unavailable':failed?(resultStatus==='cancelled'||runProgress?.phase==='cancelled'?'cancelled':'failed'):
  runProgress?.phase??(busy?'submitting':job?'checking':result&&!historical?'finished':'idle');
 const phaseLabel=runRecovery?(busy?'正在核对原运行请求':runRecovery==='check'?'暂时无法确认是否已提交运行':'尚未查到原运行请求'):statusUnavailable?'暂时无法读取运行状态':failed?(resultLabel||(runProgress?.terminal?runProgress.label:'运行未完成')):
  runProgress?.label??(busy?'正在提交运行请求':job?'已收到运行编号，正在查询状态':result&&!historical?'已取得运行结果':'');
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
 </span>;
 return <div className="java-answer"><JavaFileWorkspace navigationView={navigationView} history={history} historyDisabled={busy||importing} scope={semanticEnabled?{kind:trialRevision===undefined?'attempts':'assessments',id:attemptId,question:question.id}:undefined} language={lang} key={importRevision} files={files} onChange={updateFiles} readOnly={readOnly} toolbarActions={!readOnly?toolbarRun:undefined} editorFeedback={!readOnly?feedback:undefined} editorFeedbackRequireVisible={!editorInitiated} extraActions={allowImport?<label className="file-button"><Upload size={15}/>导入 {runtime.ext} / ZIP<input type="file" multiple accept={runtime.ext+',.zip'} disabled={busy||importing} onChange={e=>{const selected=Array.from(e.currentTarget.files||[]);e.currentTarget.value='';void importFiles(selected);}}/></label>:undefined}/>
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
  <button type="button" className="secondary" disabled={busy} onClick={()=>void recoverRun()}>
   {runRecovery==='check'?'检查原运行请求':'重试原运行请求'}
  </button>
 </div>}
 {importing&&<p className="muted" role="status">正在导入源代码…</p>}
 {statusUnavailable&&job&&!readOnly&&<button type="button" className="secondary" onClick={()=>{setStatusUnavailable(false);setError('');setJobRetry(n=>n+1);}}>重新查询运行状态</button>}
 {result?.runtime&&<small className="muted">运行环境：{result.runtime.language} {result.runtime.version}{result.runtime.language!=='java'&&result.runtime.jdk_version?' · JDK '+result.runtime.jdk_version:''}</small>}
 {result&&trialJUnit&&<div className="run-output" role="status"><div className="run-result-heading"><strong>{resultLabel} · {result.score} / {result.max_score} 分</strong>{historyBadge}</div><JavaWindow png={outputNote?undefined:result.window_png}/><JudgeDiagnostics result={result}/>{outputNote&&<p>{outputNote}</p>}
  {(result.details?.classes||[result.details]).map((item:any,i:number)=>item?.started!=null&&<p key={i}>{question.junit_classes?.[i]||'JUnit'} 通过 {item.passed} / {item.started} 项测试</p>)}
 </div>}
 {result&&!trialJUnit&&<div className="run-output"><div className="run-result-heading"><strong>{resultLabel}</strong>{historyBadge}</div><JavaWindow png={outputNote?undefined:result.window_png}/>{result.stdout&&!outputNote&&<><small className="muted">标准输出</small><pre>{result.stdout}</pre></>}{result.stderr&&!outputNote&&<><small className="muted">标准错误</small><pre>{result.stderr}</pre></>}<JudgeDiagnostics result={result}/>{outputNote&&<p>{outputNote}</p>}{!result.window_png&&!result.stdout&&!result.stderr&&!outputNote&&!result.diagnostics?.length&&<pre>无输出</pre>}{expectedSample!==null&&<><small className="muted">预期输出</small><pre>{expectedSample||'（空输出）'}</pre></>}</div>}
 {!readOnly&&(question.samples||[]).length>0&&<div className="public-samples"><strong>公开样例</strong>{question.samples.map((sample:any,index:number)=><div className="run-output" key={index}><div className="section-actions"><span>样例 {index+1}</span><button type="button" className="secondary" disabled={disabledRun} onClick={()=>void run(sample.input||'',sample.expected||'')}>运行样例</button></div><small className="muted">输入</small><pre>{sample.input||'（空输入）'}</pre><small className="muted">预期输出</small><pre>{sample.expected||'（空输出）'}</pre></div>)}</div>}
 </div>;
});
