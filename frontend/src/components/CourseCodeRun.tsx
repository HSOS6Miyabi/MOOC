import {useEffect,useId,useMemo,useRef,useState,type ComponentProps} from 'react';
import {createPortal} from 'react-dom';
import {request} from '../lib/api';
import type {CourseCodeFile} from '../lib/courseBlocks';
import {judgeProgress,waitForJobEvents} from '../lib/jobStatus';
import {CodeRunButton,runVerdicts} from './CodeWorkspaceTools';
import {decodeStaticDiagnostics} from '../lib/staticCodeDiagnostics';
import {useCodeDiagnosticsPanel} from './CodeDiagnosticsPanel';
import JavaWindow from './JavaWindow';
import JudgeDiagnostics from './JudgeDiagnostics';

type Result=ComponentProps<typeof JudgeDiagnostics>['result']&{
 status:string;stdout?:string;stderr?:string;window_png?:string;
};
type Job={status:string;judge_phase?:string;result?:Result;error?:string};

function program(file:CourseCodeFile){
 const name=file.name.split('/').pop()!;
 if(name.endsWith('.py'))return {language:'python',entry:file.name};
 const kotlin=name.endsWith('.kt');
 if(!kotlin&&!name.endsWith('.java'))return;
 const pkg=file.content.match(/^\s*package\s+([\p{L}\p{N}_$.]+)/mu)?.[1];
 const stem=name.replace(/\.(java|kt)$/,'');
 const main=kotlin?stem.charAt(0).toUpperCase()+stem.slice(1)+'Kt':stem;
 return {language:kotlin?'kotlin':'java',entry:pkg?pkg+'.'+main:main};
}

export function useCourseRunDiagnostics(files:CourseCodeFile[],file:CourseCodeFile|undefined){
 const [last,report]=useState<{files:CourseCodeFile[];result:Result}>();
 const snapshot=useMemo(()=>{
  if(!last||!file||last.files.length!==files.length||files.some((item,i)=>item.name!==last.files[i].name||item.content!==last.files[i].content))return;
  const issues=last.result.diagnostics?.filter(d=>d.file===file.name&&typeof d.line==='number')??[];
  if(!issues.length)return;
  return decodeStaticDiagnostics(issues.map(d=>{
   const start={line:Number(d.line)-1,character:Math.max(0,Number(d.column??1)-1)};
   return {range:{start,end:start},message:d.message,severity:1,source:'运行诊断'};
  }),file.content);
 },[last,file,files]);
 const panel=useCodeDiagnosticsPanel(snapshot?{phase:'ready',snapshot}:{phase:'unavailable'},file?.name??'',!!snapshot);
 return {report,snapshot,...panel};
}

export default function CourseCodeRun({collectionId,files,file,report}:{
 collectionId:string;files:CourseCodeFile[];file:CourseCodeFile;report:ReturnType<typeof useCourseRunDiagnostics>['report'];
}){
 const dialog=useRef<HTMLDialogElement>(null),title=useId(),pending=useRef<AbortController|null>(null);
 const [stdin,setStdin]=useState(''),[entry,setEntry]=useState(''),[progress,setProgress]=useState('');
 const [result,setResult]=useState<Result>(),[error,setError]=useState('');
 const [open,setOpen]=useState(false);
 useEffect(()=>{if(open)dialog.current?.showModal();},[open]);
 const spec=program(file);
 useEffect(()=>()=>pending.current?.abort(),[]);
 async function run(){
  if(!spec||pending.current)return;
  const controller=new AbortController(),signal=controller.signal;
  pending.current=controller;setProgress('正在提交…');setError('');setResult(undefined);
  try{
   const {job_id}=await request<{job_id:string}>(`/collections/${collectionId}/run`,'POST',{
    language:spec.language,entrypoint:entry.trim(),files:files.map(({name,content})=>({name,content})),stdin,
   },signal);
   const job=await waitForJobEvents<Job>(`/jobs/${job_id}`,{signal,timeoutMs:300000,
    onValue:value=>setProgress(judgeProgress(value.status,value.judge_phase,'java_run').label)});
   if(job.status!=='completed'||!job.result)throw new Error(job.error||'运行任务未完成。');
   report({files,result:job.result});setResult(job.result);
  }catch(e){if(!signal.aborted)setError((e as Error).message);}
  finally{pending.current=null;if(!signal.aborted)setProgress('');}
 }
 return <>
  <CodeRunButton aria-label="运行代码" title="运行代码" aria-haspopup="dialog" aria-busy={!!progress}
   onClick={()=>{if(!pending.current){setEntry(spec?.entry??'');setError('');}setOpen(true);}}/>
  {open&&createPortal(<dialog onClose={()=>setOpen(false)} className="course-run-dialog" ref={dialog} aria-labelledby={title} onKeyDown={e=>e.stopPropagation()}>
   <div className="section-actions"><h2 id={title}>运行代码</h2>
    <button className="secondary" type="button" onClick={()=>dialog.current?.close()}>关闭</button></div>
   {!spec?<p>请选择 Java、Kotlin 或 Python 源文件作为入口。</p>:<>
    <label>{spec.language==='python'?'入口文件':'入口类名'}<input value={entry} disabled={!!progress} onChange={e=>setEntry(e.target.value)}/></label>
    <label>运行输入<textarea autoFocus rows={5} value={stdin} disabled={!!progress} placeholder="可选，每行输入一组数据" onChange={e=>setStdin(e.target.value)}/></label>
    <button type="button" disabled={!!progress||!entry.trim()} onClick={()=>void run()}>开始运行</button>
    <p role="status">{progress||(result&&(runVerdicts[result.status]||'已取得运行结果'))}</p>
    {error&&<p role="alert">{error}</p>}
    {result&&<div className="run-output"><JudgeDiagnostics result={result}/><JavaWindow png={result.window_png}/>
     {result.stdout&&<><strong>标准输出</strong><pre>{result.stdout}</pre></>}
     {result.stderr&&<><strong>标准错误</strong><pre>{result.stderr}</pre></>}
    </div>}
   </>}
  </dialog>,document.body)}
 </>;
}
