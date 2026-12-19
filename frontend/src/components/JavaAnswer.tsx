import JudgeDiagnostics from './JudgeDiagnostics';
import {languageOf,runtimes,template} from './programming';
import JavaWindow from './JavaWindow';
import {teacherTrial,storedTrial,readTrial} from '../lib/teacherTrial';
import {memo,useCallback,useEffect,useRef,useState} from 'react';
import {Play,Upload} from 'lucide-react';
import JavaFileWorkspace,{type JavaFile} from './JavaFileWorkspace';
import {ApiError,request} from '../lib/api';
import {ErrorMessage} from './ui';
import {connectJobEvents,terminalJob,watchJobStatus} from '../lib/jobStatus';
export default memo(function JavaAnswer({navigationView,attemptId,semanticEnabled=false,trialRevision,question,value,onChange,readOnly=false,allowImport=true,allowRun=true,exam=false}:{navigationView?:{selected:string;positions:Map<string,number>};attemptId:string;semanticEnabled?:boolean;trialRevision?:number;question:any;value:any;onChange:(questionId:string,value:{files:JavaFile[]})=>void;readOnly?:boolean;allowImport?:boolean;allowRun?:boolean;exam?:boolean}){
 const [trialStatus,setTrialStatus]=useState('');
 const [resumeBusy,setResumeBusy]=useState(false);
 const previous=trialRevision!==undefined?storedTrial(attemptId,question.id):null;
 async function resumeTrial(){
  if(!previous||resumeBusy||busy)return;
  setResumeBusy(true);setError('');try{const result=await readTrial(previous,setTrialStatus);setResult(result);setTrialStatus('已读取上次试运行结果，不代表当前源码。');}catch(e){setError((e as Error).message);setTrialStatus('');}finally{setResumeBusy(false);}
 }
 const trialJUnit=trialRevision!==undefined&&question.judge_mode==='junit';
 const lang=languageOf(question),runtime=runtimes[lang];
 const fallback=[template(lang,question.entrypoint||runtime.entry)];
 const files:JavaFile[]=value?.files?.length?value.files:readOnly?[]:question.starter_files?.length?question.starter_files:fallback;
 const [importRevision,setImportRevision]=useState(0),[stdin,setStdin]=useState(''),[job,setJob]=useState<string|null>(null),[result,setResult]=useState<any>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [expectedSample,setExpectedSample]=useState<string|null>(null),[importing,setImporting]=useState(false),[jobRetry,setJobRetry]=useState(0),[statusUnavailable,setStatusUnavailable]=useState(false);
 const importRequest=useRef<AbortController|null>(null);
 const latest=useRef({value,readOnly,allowImport});latest.current={value,readOnly,allowImport};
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
    setStatusUnavailable(false);setError('');
    if(terminalJob(value.status)){setJob(null);setResult(value.result||{status:value.status});}
   },
   onUnavailable:error=>{setStatusUnavailable(true);setError(permanentError(error)?(error as Error).message:'暂时无法读取运行状态，可重新查询当前任务。');},
   permanentError,pollMs:1000
  });
 },[job,attemptId,jobRetry]);
 async function run(input=stdin,expected:string|null=null){if(!allowRun||readOnly||busy||resumeBusy||importing||job)return;setError('');setStatusUnavailable(false);setResult(null);setExpectedSample(expected);if(input!==stdin)setStdin(input);setBusy(true);try{
   if(trialRevision!==undefined){
    setResult(await teacherTrial(attemptId,{revision:trialRevision,run_question:question.id,question_ids:[question.id],answers:{[question.id]:{files}},stdin:input},setTrialStatus));
    return;
   }
   const value=await request(`/attempts/${attemptId}/run`,'POST',{question_id:question.id,files,stdin:input});setJob(value.job_id);}catch(e){setError((e as Error).message);}finally{setTrialStatus('');setBusy(false);}}
 async function importFiles(input:File[]){
  if(!allowImport||readOnly||busy||importRequest.current||!input.length)return;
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
 return <div className="java-answer">{previous&&!busy&&<button type="button" className="text-button" disabled={resumeBusy} onClick={()=>void resumeTrial()}>查看上次试运行结果</button>}{trialStatus&&<p role="status">{trialStatus}</p>}<ErrorMessage message={error&&exam&&trialRevision===undefined?'操作未完成，请重试或联系教师。':error}/><JavaFileWorkspace navigationView={navigationView} scope={semanticEnabled?{kind:trialRevision===undefined?'attempts':'assessments',id:attemptId,question:question.id}:undefined} language={lang} key={importRevision} files={files} onChange={updateFiles} readOnly={readOnly} extraActions={allowImport?<label className="file-button"><Upload size={15}/>导入 {runtime.ext} / ZIP<input type="file" multiple accept={runtime.ext+',.zip'} disabled={busy||importing} onChange={e=>{const selected=Array.from(e.currentTarget.files||[]);e.currentTarget.value='';void importFiles(selected);}}/></label>:undefined}/>
 {!readOnly&&<>{!allowRun&&<p className="muted">本题暂不支持在线运行。</p>}{(question.samples||[]).length>0&&<div className="public-samples"><strong>公开样例</strong>{question.samples.map((sample:any,index:number)=><div className="run-output" key={index}><div className="section-actions"><span>样例 {index+1}</span><button type="button" className="secondary" disabled={!allowRun||busy||resumeBusy||importing||!!job} onClick={()=>void run(sample.input||'',sample.expected||'')}>运行样例</button></div><small className="muted">输入</small><pre>{sample.input||'（空输入）'}</pre><small className="muted">预期输出</small><pre>{sample.expected||'（空输出）'}</pre></div>)}</div>}{!trialJUnit&&<label>运行输入<textarea rows={3} value={stdin} onChange={e=>setStdin(e.target.value)} placeholder="输入公开样例或自己的调试数据"/></label>}<div className="section-actions"><span className="muted">{exam?'提交后统一评分。':question.judge_mode==='junit'?'提交后通过教师提供的 JUnit 测试判分。':'提交后通过教师提供的测试用例判分。'}</span><button type="button" disabled={!allowRun||busy||resumeBusy||importing||!!job} onClick={()=>void run()}><Play size={15}/>{job?(statusUnavailable?'运行状态暂不可用':'排队或运行中…'):busy?'运行中…':trialJUnit?'运行 JUnit 测试':'运行代码'}</button></div></>}
 {importing&&<p className="muted" role="status">正在导入源代码…</p>}
 {statusUnavailable&&job&&!readOnly&&<button type="button" className="secondary" onClick={()=>{setStatusUnavailable(false);setError('');setJobRetry(n=>n+1);}}>重新查询运行状态</button>}
 {result?.runtime&&<small className="muted">运行环境：{result.runtime.language} {result.runtime.version}{result.runtime.language!=='java'&&result.runtime.jdk_version?' · JDK '+result.runtime.jdk_version:''}</small>}
 {result&&trialJUnit&&<div className="run-output" role="status"><JavaWindow png={result.window_png}/>
  <strong>{({accepted:'测试全部通过',wrong_answer:'部分测试未通过',compile_error:'编译错误',runtime_error:'运行异常',time_or_memory_limit:'达到时间或内存限制'} as Record<string,string>)[result.verdict]||result.verdict} · {result.score} / {result.max_score} 分</strong>
  <JudgeDiagnostics result={result}/>
  {(result.details?.classes||[result.details]).map((item:any,i:number)=>item?.started!=null&&<p key={i}>{question.junit_classes?.[i]||'JUnit'} 通过 {item.passed} / {item.started} 项测试</p>)}
 </div>}
 {result&&!trialJUnit&&<div className="run-output"><strong>{({completed:'运行完成',compile_error:'编译错误',runtime_error:'运行异常',time_or_memory_limit:'达到时间或内存限制',failed:'执行服务暂不可用',cancelled:'运行已取消'} as Record<string,string>)[result.status]||result.status}</strong><JavaWindow png={result.window_png}/>{result.stdout&&<><small className="muted">标准输出</small><pre>{result.stdout}</pre></>}{result.stderr&&<><small className="muted">标准错误</small><pre>{result.stderr}</pre></>}<JudgeDiagnostics result={result}/>{result.output_hidden&&<p className="muted">本次运行含教师私有资料，不显示原始错误输出。</p>}{result.output_unavailable&&<p className="muted">旧运行记录没有可公开的输出，请重新运行。</p>}{!result.window_png&&!result.stdout&&!result.stderr&&!result.diagnostics?.length&&!result.output_hidden&&!result.output_unavailable&&<pre>无输出</pre>}{expectedSample!==null&&<><small className="muted">预期输出</small><pre>{expectedSample||'（空输出）'}</pre></>}</div>}</div>;
});
