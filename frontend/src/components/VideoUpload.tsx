import UploadPicker from './UploadPicker';
import AdaptiveVideo from './AdaptiveVideo';
import {ResizableCourseVideo} from './EmbeddedViewportResize';
import {useEffect,useRef,useState} from 'react';
import {ApiError,request,upload,type Asset} from '../lib/api';
import {readyVideoSource,TrialPositionSync} from '../lib/videoSource';
import {waitForAssetReady} from '../lib/draftAsset';
import {withRequestTimeout} from '../lib/requestTimeout';
import {waitForJobEvents} from '../lib/jobStatus';
import {VIDEO_JOB_TIMEOUT_MS,videoJobPercent,type VideoJob} from '../lib/videoUploadOptimization';
import {ErrorMessage} from './ui';
import {encoderLabels,preferredServerEncoder,serverEncoderOptions,parseEncodingTemplates,supportedVideoFilename,validEncodingParameters,videoUploadAccept,x264Presets,type EncodingTemplate} from '../lib/videoEncodingPreferences';

type TrialResult={url:string;size:number;sourceSize:number;seconds:number;local:boolean;parameters:string};
const templateStorageKey='smartcourse-video-encoding-templates';
export function availableEncoderOptions(method:'server'|'browser',workers:any[]):string[]{
 if(method==='browser')return ['libvpx-vp9'];
 return serverEncoderOptions(workers);
}

function loadTemplates():EncodingTemplate[]{
 try{return parseEncodingTemplates(localStorage.getItem(templateStorageKey));}catch{return [];}
}
function sizeLabel(value:number){
 if(value>=1024*1024)return (value/1024/1024).toFixed(1)+' MiB';
 if(value>=1024)return (value/1024).toFixed(1)+' KiB';
 return value+' B';
}
export function needsTeacherVersionChoice(sourceSize:number,outputSize:number){
 return Number.isFinite(sourceSize)&&Number.isFinite(outputSize)&&sourceSize>0&&outputSize>=sourceSize;
}
export function encodingParameterSummary(method:'server'|'browser',encoder:string,crf:number,effort:number,cq:number,x264Preset:string,nvencPreset:string){
 if(encoder==='libvpx-vp9')return `${method==='browser'?'浏览器':'服务器'} · WebM / VP9 · CRF ${crf} · cpu-used=${effort}`;
 if(encoder==='libx264'||encoder==='libx265')return `服务器 · ${encoder==='libx265'?'H.265 / x265':'H.264 / x264'} · CRF ${Math.min(crf,51)} · preset=${x264Preset}`;
 return `服务器 · ${encoder==='h264_nvenc'?'H.264':'HEVC'} / NVENC · CQ ${cq} · preset=${nvencPreset}`;
}
export {synchronizedTrialTime} from '../lib/videoSource';

export default function VideoUpload({onAsset,onBusy}:{onAsset:(asset:Asset)=>void;onBusy:(value:boolean)=>void}){
 const [optimize,setOptimize]=useState(true);
 const [method,setMethod]=useState<'server'|'browser'>('server');
 const [serverEncoder,setServerEncoder]=useState<string|null>(null);
 const [crf,setCrf]=useState(24);
 const [effort,setEffort]=useState(2);
 const [cq,setCq]=useState(20);
 const [x264Preset,setX264Preset]=useState('medium');
 const [nvencPreset,setNvencPreset]=useState('p6');
 const [available,setAvailable]=useState<string[]>([]);
 const [capabilityState,setCapabilityState]=useState<'loading'|'ready'|'error'>('loading');
 const encoder=method==='browser'?'libvpx-vp9':serverEncoder??preferredServerEncoder(available)??'libx265';
 const encoderAvailable=method==='browser'||available.includes(encoder);
 const [file,setFile]=useState<File|null>(null);
 const sourceAsset=useRef<Asset|null>(null);
 const [status,setStatus]=useState('');
 const [progress,setProgress]=useState(0);
 const [terminal,setTerminal]=useState(false);
 const [error,setError]=useState('');
 const [taskLog,setTaskLog]=useState('');
 const [busy,setBusy]=useState(false);
 const [templates,setTemplates]=useState<EncodingTemplate[]>(loadTemplates);
 const [templateName,setTemplateName]=useState('');
 const [trial,setTrial]=useState<TrialResult|null>(null);
 const [finalSize,setFinalSize]=useState<{source:number;output:number}|null>(null);
 const [pendingChoice,setPendingChoice]=useState<{source:Asset;output:Asset}|null>(null);
 const control=useRef<AbortController|null>(null);
 const job=useRef<string|null>(null);
 const localTrialUrl=useRef<string|null>(null);
 const sourcePreviewUrl=useRef<string|null>(null);
 const trialSourceVideo=useRef<HTMLVideoElement|null>(null);
 const trialOutputVideo=useRef<HTMLVideoElement|null>(null);
 const trialSync=useRef(new TrialPositionSync());
 const [sourcePreview,setSourcePreview]=useState('');
 const encodingParameters={method,encoder,crf,effort,cq,x264Preset,nvencPreset};
 const encodingValid=validEncodingParameters(encodingParameters);

 useEffect(()=>{
  let active=true;
  let current:AbortController|null=null,pending=false;
  const refresh=()=>{
   if(!active)return;
   if(current){pending=true;return;}
   const controller=new AbortController();
   current=controller;
   const timeout=setTimeout(()=>controller.abort(),25000);
   void request('/media/encoders','GET',undefined,controller.signal).then(value=>{
    if(active&&!controller.signal.aborted){setAvailable(availableEncoderOptions('server',value.workers||[]));setCapabilityState('ready');}
   }).catch(()=>{
    if(active){setAvailable([]);setCapabilityState('error');}
   }).finally(()=>{
    clearTimeout(timeout);
    if(current===controller)current=null;
    if(active&&pending){pending=false;refresh();}
   });
  };
  const changed=(event:Event)=>{
   if((event as CustomEvent<{topic?:string}>).detail?.topic==='encoders')refresh();
  };
  refresh();
  window.addEventListener('smartcourse-site-updated',changed);
  return()=>{
   active=false;pending=false;current?.abort();
   window.removeEventListener('smartcourse-site-updated',changed);
   control.current?.abort();
   if(localTrialUrl.current)URL.revokeObjectURL(localTrialUrl.current);
   if(sourcePreviewUrl.current)URL.revokeObjectURL(sourcePreviewUrl.current);
  };
 },[]);

 function clearTrial(){
  if(localTrialUrl.current){URL.revokeObjectURL(localTrialUrl.current);localTrialUrl.current=null;}
  setTrial(null);
 }
 function chooseFile(next:File|null){
  if(control.current)return;
  setError('');
  if(next&&(!supportedVideoFilename(next.name)||next.size===0)){
   setError(next.size===0?'视频文件不能为空。':'请选择 MP4、WebM 或 MOV 格式的视频文件。');
   next=null;
  }
  if(sourcePreviewUrl.current){URL.revokeObjectURL(sourcePreviewUrl.current);sourcePreviewUrl.current=null;}
  const preview=next?URL.createObjectURL(next):'';
  sourcePreviewUrl.current=preview||null;
  setSourcePreview(preview);
  setFile(next);
  sourceAsset.current=null;
  setStatus('');
  setProgress(0);
  setTerminal(false);
  setTaskLog('');
  clearTrial();
  setFinalSize(null);
  setPendingChoice(null);
 }
 async function finishOperation(controller:AbortController,label:string){
  const pendingJob=job.current;
  job.current=null;
  if(controller.signal.aborted&&pendingJob)await request(`/jobs/${pendingJob}/cancel`,'POST',{}).catch(()=>{});
  if(controller.signal.aborted){setStatus(label+'已取消');setTerminal(true);setProgress(0);}
  control.current=null;
  setBusy(false);onBusy(false);
 }
 function finishWithError(controller:AbortController,label:string,e:unknown){
  setTerminal(true);setProgress(0);
  setStatus(controller.signal.aborted?'正在结束取消':label+'未完成');
  setError(controller.signal.aborted?'操作已取消':(e as Error).message);
 }
 function check(signal:AbortSignal){if(signal.aborted)throw new Error('操作已取消');}
 function options(sampleSeconds?:number){
  const base:any={encoder};
  if(encoder==='libvpx-vp9'){base.crf=crf;base.cpu_used=effort;}
  else if(encoder==='libx264'||encoder==='libx265'){base.crf=Math.min(crf,51);base.preset=x264Preset;}
  else {base.cq=cq;base.preset=nvencPreset;}
  if(sampleSeconds)base.sample_seconds=sampleSeconds;
  return base;
 }
 function syncTrialPosition(source:HTMLVideoElement|null,target:HTMLVideoElement|null,force=false){
  if(source&&target)trialSync.current.sync(source,target,force);
 }
 async function readySource(signal:AbortSignal){
  const selected=file;
  if(!selected)throw new Error('请选择视频文件。');
  const metadata=(id:string,inner:AbortSignal)=>request<Asset&{recycle_at?:string|null}>(`/assets/${id}/metadata`,'GET',undefined,inner);
  const gone=(error:unknown)=>error instanceof ApiError&&[404,410].includes(error.status);
  return readyVideoSource(sourceAsset,async()=>{
   setStatus('正在上传并保留原视频');
   return upload(selected,false,setProgress,signal,undefined,undefined,phase=>setStatus(phase==='checking'?'正在校验原视频':phase==='compressing'?'正在压缩原视频':'正在上传并保留原视频'),false);
  },async asset=>{
   setStatus('正在读取原视频信息');
   try{
    const value=await withRequestTimeout(inner=>metadata(asset.id,inner),{signal,message:'读取原视频信息超时，请重试。'});
    if(value.id!==asset.id)throw Error('返回的文件编号与当前视频不一致。');
    return value.recycle_at?null:{...asset,...value};
   }catch(error){
    if(gone(error))return null;
    throw error;
   }
  },async asset=>{
   setStatus('正在等待原视频处理完成');
   try{
    const value=await waitForAssetReady<Asset&{recycle_at?:string|null}>(asset,signal,{read:metadata,timeoutMs:VIDEO_JOB_TIMEOUT_MS});
    return value.recycle_at?null:value;
   }catch(error){
    if(gone(error))return null;
    throw error;
   }
  });
 }
 async function waitJob(id:string,signal:AbortSignal){
  const value=await waitForJobEvents<VideoJob>(`/jobs/${encodeURIComponent(id)}`,{
   signal,read:request<VideoJob>,timeoutMs:VIDEO_JOB_TIMEOUT_MS,
   onValue(next){
    setProgress(videoJobPercent(next,100));
    setTaskLog(String(next.log||''));
   },
  });
  if(value.status!=='completed')throw new Error(value.error||'服务器编码未完成');
  return value;
 }
 async function start(){
  if(control.current||!file||pendingChoice||(optimize&&(!encoderAvailable||!encodingValid)))return;
  const controller=new AbortController();
  control.current=controller;
  setBusy(true);onBusy(true);setError('');setProgress(0);setTerminal(false);setStatus('正在准备视频处理');setTaskLog('');
  try{
   let asset:Asset;
   let original:Asset|null=null;
   const policy=await request<{upload_max_mib:number}>('/me','GET',undefined,controller.signal);
   if(!optimize&&file.size<=policy.upload_max_mib*1024*1024&&sourceAsset.current){
    asset=await readySource(controller.signal);
   }else if(!optimize||(method==='browser'&&file.size>policy.upload_max_mib*1024*1024)){
    setStatus(file.size>policy.upload_max_mib*1024*1024?'正在压缩视频以满足上传限制':'正在上传视频');
    asset=await upload(file,false,setProgress,controller.signal,undefined,undefined,phase=>setStatus(phase==='checking'?'正在校验视频':phase==='compressing'?'正在压缩视频以满足上传限制':'正在上传视频'),false);
   }else if(method==='browser'){
    original=await readySource(controller.signal);
    check(controller.signal);
    setStatus('正在加载并使用浏览器多线程编码');
    const {encodeVideoInWorkspace}=await import('../lib/browserEncodingClient');
    const encoded=await encodeVideoInWorkspace(file,crf,effort,setProgress,controller.signal);
    check(controller.signal);
    setStatus('正在上传优化版本');
    asset=await upload(encoded,false,setProgress,controller.signal,undefined,undefined,phase=>setStatus(phase==='checking'?'正在校验优化版本':phase==='compressing'?'正在压缩优化版本':'正在上传优化版本'),false);
    await request(`/assets/${asset.id}/original`,'POST',{source_asset_id:original.id},controller.signal);
   }else{
    original=await readySource(controller.signal);
    check(controller.signal);
    const task=await request<any>(`/assets/${original.id}/encode`,'POST',options(),controller.signal);
    job.current=task.job_id;
    setStatus('服务器排队或编码中');
    await waitJob(task.job_id,controller.signal);
    asset={...await request<Asset>(`/assets/${task.asset_id}/metadata`,'GET',undefined,controller.signal),id:task.asset_id,url:`/api/v1/assets/${task.asset_id}`};
    job.current=null;
   }
   check(controller.signal);
   const outputSize=Number(asset.size||file.size);
   setFinalSize({source:file.size,output:outputSize});
   if(optimize&&original&&needsTeacherVersionChoice(original.size,outputSize)){
    setPendingChoice({source:original,output:asset});
    setStatus('编码结果不小于原文件，请选择最终版本');
   }else{
    setPendingChoice(null);
    onAsset(asset);
    setStatus('视频已上传');
   }
   setProgress(100);
  }catch(e){
   finishWithError(controller,'视频处理',e);
  }finally{
   await finishOperation(controller,'视频处理');
  }
 }
 async function trialEncode(){
  if(control.current||pendingChoice||!file||!optimize||!encoderAvailable||!encodingValid)return;
  const controller=new AbortController();
  control.current=controller;
  setBusy(true);onBusy(true);setError('');setProgress(0);setTerminal(false);setStatus('正在准备试编码');setTaskLog('');clearTrial();
  const started=performance.now();
  const parameters=encodingParameterSummary(method,encoder,crf,effort,cq,x264Preset,nvencPreset);
  try{
   if(method==='browser'){
    setStatus('正在试编码前 10 秒');
    const {encodeVideoInWorkspace}=await import('../lib/browserEncodingClient');
    const encoded=await encodeVideoInWorkspace(file,crf,effort,setProgress,controller.signal,undefined,10);
    const url=URL.createObjectURL(encoded);
    localTrialUrl.current=url;
    setTrial({url,size:encoded.size,sourceSize:file.size,seconds:(performance.now()-started)/1000,local:true,parameters});
   }else{
    const source=await readySource(controller.signal);
    const task=await request<any>(`/assets/${source.id}/encode`,'POST',options(10),controller.signal);
    job.current=task.job_id;
    setStatus('服务器正在试编码前 10 秒');
    const result=await waitJob(task.job_id,controller.signal);
    job.current=null;
    setTrial({url:`/api/v1/assets/${task.asset_id}`,size:Number(result.result?.size||0),sourceSize:file.size,seconds:(performance.now()-started)/1000,local:false,parameters});
   }
   setStatus('试编码完成');
   setProgress(100);
  }catch(e){
   finishWithError(controller,'试编码',e);
  }finally{
   await finishOperation(controller,'试编码');
  }
 }
 function cancel(){control.current?.abort();}
 function saveTemplate(){
  const name=templateName.trim();
  if(!name){setError('请输入参数模板名称。');return;}
  if(!encodingValid){setError('请检查编码参数的取值范围。');return;}
  const next:EncodingTemplate={name,...encodingParameters};
  const values=[...templates.filter(value=>value.name!==name),next].sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
  try{localStorage.setItem(templateStorageKey,JSON.stringify(values));}
  catch{setError('无法保存参数模板，请检查浏览器本地存储权限或可用空间。');return;}
  setError('');setTemplates(values);setTemplateName('');setStatus('参数模板已保存');
 }
 function applyTemplate(name:string){
  const value=templates.find(item=>item.name===name);
  if(!value)return;
  setMethod(value.method);if(value.method==='server')setServerEncoder(value.encoder);
  setCrf(value.crf);setEffort(value.effort);setCq(value.cq);
  setX264Preset(value.x264Preset||'medium');setNvencPreset(value.nvencPreset||'p6');
 }

 return <div className="video-upload">
  <ErrorMessage message={error}/>
  <UploadPicker label="视频文件" buttonLabel={file?'更换视频文件':'选择视频文件'} accept={videoUploadAccept}
   description="支持 MP4、WebM 和 MOV。选择或拖入单个视频，确认参数后再上传。"
   selectedSummary={file?<>{file.name} · {sizeLabel(file.size)}</>:undefined}
   disabled={busy} drop onFiles={files=>{if(files[0])chooseFile(files[0]);}}/>
  <label className="checkbox"><input type="checkbox" checked={optimize} disabled={busy} onChange={e=>setOptimize(e.target.checked)}/>优化视频编码</label>
  {optimize&&<>
   <div className="form-grid">
    <label>编码位置<select aria-label="编码位置" value={method} disabled={busy} onChange={e=>{const value=e.target.value as 'server'|'browser';setMethod(value);}}><option value="server">远程服务器</option><option value="browser">浏览器多线程</option></select></label>
    <label>编码器<select aria-label="编码器" value={encoderAvailable?encoder:''} disabled={busy||method==='browser'||!available.length} onChange={e=>{const value=e.target.value;setServerEncoder(value);if(value==='libx264'||value==='libx265')setCrf(Math.min(crf,51));}}>{!encoderAvailable&&<option value="" disabled>{capabilityState==='loading'?'正在检测服务器编码能力':'请选择可用编码器'}</option>}{(method==='browser'?['libvpx-vp9']:available).map(value=><option key={value} value={value}>{encoderLabels[value]}</option>)}</select></label>
    {!encoderAvailable?<p className="muted" style={{gridColumn:'1/-1',margin:0}}>{capabilityState==='loading'?'正在检测服务器编码能力。':capabilityState==='error'?'暂时无法查询服务器编码能力，请重试或选择浏览器编码。':available.length?'当前编码器不可用，请选择其他编码器。':'当前没有可用的服务器编码服务，请选择浏览器编码或直接上传原视频。'}</p>:encoder==='libvpx-vp9'?<>
     <label>CRF 质量参数<input type="number" min={0} max={63} disabled={busy} value={crf} onChange={e=>setCrf(Number(e.target.value))}/></label>
     <label>编码速度与努力程度<select value={effort} disabled={busy} onChange={e=>setEffort(Number(e.target.value))}>{[0,1,2,3,4,5].map(value=><option key={value} value={value}>{value} · {value===0?'压缩努力程度最高':value===5?'速度最快':value===2?'推荐':'平衡选项'}</option>)}</select></label>
    </>:(encoder==='libx264'||encoder==='libx265')?<>
     <label>CRF 质量参数<input type="number" min={0} max={51} disabled={busy} value={Math.min(crf,51)} onChange={e=>setCrf(Number(e.target.value))}/></label>
     <label>CPU 编码预设<select value={x264Preset} disabled={busy} onChange={e=>setX264Preset(e.target.value)}>{x264Presets.map(value=><option key={value} value={value}>{value}</option>)}</select></label>
    </>:<>
     <label>CQ 质量参数<input type="number" min={0} max={51} disabled={busy} value={cq} onChange={e=>setCq(Number(e.target.value))}/></label>
     <label>NVENC 预设<select disabled={busy} value={nvencPreset} onChange={e=>setNvencPreset(e.target.value)}>{[1,2,3,4,5,6,7].map(p=><option key={p} value={`p${p}`}>p{p} · {p===7?'压缩努力程度较高':p===1?'速度较快':'质量与速度平衡'}</option>)}</select></label>
    </>}
   </div>
   <div className="form-grid">
    <label>参数模板<select value="" disabled={busy} onChange={e=>applyTemplate(e.target.value)}><option value="">选择已保存模板</option>{templates.map(value=><option key={value.name} value={value.name}>{value.name}</option>)}</select></label>
    <label>保存当前参数<input value={templateName} disabled={busy} placeholder="模板名称" onChange={e=>setTemplateName(e.target.value)}/></label>
   </div>
   <div className="actions"><button type="button" className="secondary" disabled={busy||!encoderAvailable||!encodingValid} onClick={saveTemplate}>保存参数模板</button><button type="button" className="secondary" disabled={busy||!!pendingChoice||!file||!encoderAvailable||!encodingValid} onClick={()=>void trialEncode()}>试编码前 10 秒</button></div>
   {encoderAvailable&&!encodingValid&&<p className="error" role="alert">请检查编码参数的取值范围。</p>}
   <p className="muted">默认保留原始分辨率、帧率和宽高比。CRF / CQ 越低，通常保留更多细节且文件更大。服务器优先使用 H.265；CPU 的 H.264 模式使用 AAC 音频，可作为兼容版本。</p>
  </>}
  {trial&&<div className="upload-box"><strong>试编码画面对照</strong><div className="trial-comparison"><figure><figcaption>源视频</figcaption><ResizableCourseVideo label="调整源视频高度"><AdaptiveVideo crossOrigin="anonymous" ref={trialSourceVideo} className="course-video" controls playsInline preload="metadata" src={sourcePreview} onTimeUpdate={()=>syncTrialPosition(trialSourceVideo.current,trialOutputVideo.current)} onSeeked={()=>syncTrialPosition(trialSourceVideo.current,trialOutputVideo.current)}/></ResizableCourseVideo></figure><figure><figcaption>试编码结果</figcaption><ResizableCourseVideo label="调整试编码结果高度"><AdaptiveVideo crossOrigin="anonymous" ref={trialOutputVideo} className="course-video" controls playsInline preload="metadata" src={trial.url} onTimeUpdate={()=>syncTrialPosition(trialOutputVideo.current,trialSourceVideo.current)} onSeeked={()=>syncTrialPosition(trialOutputVideo.current,trialSourceVideo.current)}/></ResizableCourseVideo></figure></div><div className="actions"><button type="button" className="secondary" onClick={()=>syncTrialPosition(trialSourceVideo.current,trialOutputVideo.current,true)}>同步到源视频位置</button></div><p className="muted">试编码结果 {sizeLabel(trial.size)} · 原文件 {sizeLabel(trial.sourceSize)} · 处理耗时 {trial.seconds.toFixed(1)} 秒 · 实际参数：{trial.parameters}。在两段视频共有的时长范围内，播放或拖动任一预览会同步另一段视频的播放位置。</p></div>}
  {finalSize&&<p className="notice" role="status">编码前 {sizeLabel(finalSize.source)} · 编码后 {sizeLabel(finalSize.output)}{finalSize.output<finalSize.source?` · 减少 ${((1-finalSize.output/finalSize.source)*100).toFixed(1)}%`:finalSize.output>finalSize.source?` · 增加 ${((finalSize.output/finalSize.source-1)*100).toFixed(1)}%`:' · 大小相同'}</p>}
  {pendingChoice&&<div className="upload-box" role="group" aria-label="编码结果版本选择"><strong>编码结果没有减小文件体积</strong><p className="muted">原视频会继续保留。请选择课程内容实际使用的版本。</p><div className="actions"><button type="button" className="secondary" onClick={()=>{onAsset(pendingChoice.source);setPendingChoice(null);setStatus('已保留原视频');}}>保留原视频</button><button type="button" onClick={()=>{onAsset(pendingChoice.output);setPendingChoice(null);setStatus('已采用优化版本');}}>采用优化版本</button></div></div>}
  <div className="actions"><button disabled={busy||!file||!!pendingChoice||(optimize&&(!encoderAvailable||!encodingValid))} onClick={()=>void start()} type="button">{busy?'处理中…':error?'重试视频处理':'上传视频'}</button>{busy&&<button className="secondary" type="button" onClick={cancel}>取消</button>}</div>
  {(status||busy)&&<div className="upload-transfer"><div className="upload-transfer-meta">
   {status&&<span role="status">{status}{!terminal&&<> · {Math.round(progress)}%</>}</span>}
   {busy&&!terminal&&<progress max={100} value={progress} aria-label="视频处理进度"/>}
  </div></div>}
  {taskLog&&<details className="upload-box"><summary>服务器编码日志</summary><pre>{taskLog}</pre></details>}
 </div>;
}
