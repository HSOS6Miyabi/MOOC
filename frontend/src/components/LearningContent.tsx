import {useEffect,useRef,useState,useMemo,lazy,Suspense} from 'react';
import {CheckCircle2,Clock,Download} from 'lucide-react';
import {request,type Course} from '../lib/api';
import {Panel,ErrorMessage} from './ui';
import Modal from './Modal';
import AdaptiveVideo from './AdaptiveVideo';
import {assetHtml,mediaRetryPosition,retryAssetMedia} from '../lib/assetMedia';
import {LearningEvents} from '../lib/learningEvents';
import {LearningResume} from '../lib/learningResume';
import {withRequestTimeout} from '../lib/requestTimeout';
const PdfViewer=lazy(()=>import('./PdfViewer'));
type Progress={completed:boolean;active_seconds:number;watched_ratio:number;last_position:number};
export default function LearningContent({course,classId,allowDownload=true,trackProgress=true}:{course:Course;classId:string;allowDownload?:boolean;trackProgress?:boolean}){
 const video=useRef<HTMLVideoElement>(null),submit=useRef<(confirm:boolean)=>Promise<void>>(async()=>{});
 const [progress,setProgress]=useState<Progress>({completed:false,active_seconds:0,watched_ratio:0,last_position:0}),[error,setError]=useState(''),[media,setMedia]=useState<any>(null),[busy,setBusy]=useState(false);
 const [videoSrc,setVideoSrc]=useState(course.asset_id?`/api/v1/assets/${course.asset_id}`:''),[playbackError,setPlaybackError]=useState(false),[compatibility,setCompatibility]=useState<'idle'|'requesting'|'processing'|'failed'>('idle'),[playbackRate,setPlaybackRate]=useState(1);
 const [worksheet,setWorksheet]=useState<string|null>(null),[wrapCells,setWrapCells]=useState(false),[cellDetail,setCellDetail]=useState<{label:string;value:string}|null>(null);
 const [learningError,setLearningError]=useState('');
 const [metadataRevision,setMetadataRevision]=useState(0),[metadataLoading,setMetadataLoading]=useState(false);
 const html=useMemo(()=>assetHtml(course.body_html),[course.body_html]);
 const videoRetryPosition=useRef<number|null>(null),compatibilityRequest=useRef<AbortController|null>(null);
 const [compatibilityError,setCompatibilityError]=useState(''),[playbackRevision,setPlaybackRevision]=useState(0);
 useEffect(()=>{
  setMedia(null);setWorksheet(null);setCellDetail(null);setError('');setCompatibilityError('');videoRetryPosition.current=null;
  setVideoSrc(course.asset_id?`/api/v1/assets/${course.asset_id}`:'');setPlaybackError(false);setCompatibility('idle');
  return()=>{compatibilityRequest.current?.abort();compatibilityRequest.current=null;};
 },[course.asset_id]);
 useEffect(()=>{
  if(!course.asset_id){setMetadataLoading(false);return;}
  const controller=new AbortController();
  setMetadataLoading(true);setError('');
  void request(`/assets/${course.asset_id}/metadata`,'GET',undefined,controller.signal).then(value=>{
   if(controller.signal.aborted)return;
   setMedia(value);
   const previews=value?.metadata?.worksheet_previews;
   setWorksheet(previous=>Array.isArray(previews)&&previews.length
    ?previews.some(sheet=>String(sheet.name)===previous)?previous:String(previews[0].name)
    :null);
  }).catch(e=>{if(!controller.signal.aborted)setError((e as Error).message);}).finally(()=>{if(!controller.signal.aborted)setMetadataLoading(false);});
  return()=>controller.abort();
 },[course.asset_id,metadataRevision]);
 function applyCompatibility(value:{status:string;url?:string;error?:string}){
  if(value.status==='ready'&&value.url){
   if(video.current)videoRetryPosition.current=mediaRetryPosition(videoRetryPosition.current,video.current);
   setVideoSrc(value.url);setPlaybackRevision(value=>value+1);setPlaybackError(false);setCompatibility('idle');setCompatibilityError('');return false;
  }
  if(value.status==='processing'){setCompatibility('processing');return true;}
  setCompatibility('failed');setCompatibilityError(value.error||(value.status==='missing'?'兼容视频任务已停止，请重新生成。':'兼容视频生成失败，请稍后重试。'));return false;
 }
 useEffect(()=>{
  if(compatibility!=='processing'||!course.asset_id)return;
  const controller=new AbortController();let timer:number|undefined;
  const poll=async()=>{
   try{
    const value=await request(`/assets/${course.asset_id}/compatibility`,'GET',undefined,controller.signal);
    if(!controller.signal.aborted&&applyCompatibility(value))timer=window.setTimeout(poll,2000);
   }catch(e){if(!controller.signal.aborted){setCompatibility('failed');setCompatibilityError((e as Error).message);}}
  };
  void poll();return()=>{controller.abort();window.clearTimeout(timer);};
 },[compatibility,course.asset_id]);
 useEffect(()=>{
  if(!trackProgress)return;
  let disposed=false,lastTick=Date.now(),lastInteraction=Date.now(),lastPosition=0,lastVideoWall=Date.now();
  let restore:(()=>void)|null=null,initialized=false,loadingProgress=false;
  const resume=new LearningResume(),progressRead=new AbortController();
  const element=video.current;
  setLearningError('');setProgress({completed:false,active_seconds:0,watched_ratio:0,last_position:0});
  const path=`/classes/${classId}/items/${course.id}/learning` as const;
  const events=new LearningEvents(course.revision,async event=>{
   const value=await withRequestTimeout(signal=>request<Progress>(path,'POST',event,signal),{message:'保存学习进度超时，将自动重试。'});
   if(!disposed){setProgress(value);setLearningError('');}
  });
  const interact=()=>{lastInteraction=Date.now();};
  const seek=()=>{if(element)lastPosition=element.currentTime;lastVideoWall=Date.now();};
  const choosePosition=()=>{resume.beginPlayback();seek();};
  const visible=()=>document.visibilityState==='visible'&&document.hasFocus();
  const time=()=>{if(!element)return;const now=Date.now(),position=element.currentTime;const length=position-lastPosition;
   if(visible()&&!element.seeking&&!element.paused&&length>0&&length<=(now-lastVideoWall)/1000*element.playbackRate+1.5)events.addRange(lastPosition,position);
   lastPosition=position;lastVideoWall=now;
  };
  const flush=async(confirm=false,final=false)=>{
   if(!initialized)return;
   try{await events.flush(resume.pending??element?.currentTime??0,confirm,final);}
   catch(e){if(!disposed)setLearningError((e as Error).message);}
  };
  const loadProgress=async()=>{
   if(loadingProgress||disposed)return;loadingProgress=true;
   try{
    const data=await withRequestTimeout(signal=>request(`/classes/${classId}/progress?item_id=${course.id}`,'GET',undefined,signal),{signal:progressRead.signal,message:'读取学习进度超时，将自动重试。'});
    if(disposed)return;
    const old=data.items.find((p:any)=>p.item_id===course.id&&p.revision===course.revision);
    if(old){setProgress(p=>({...p,...old}));if(element&&resume.prepare(old.last_position,element.currentTime)){
     restore=()=>{if(disposed)return;const position=resume.restore(element.duration);if(position!==null){videoRetryPosition.current=null;element.currentTime=position;}seek();};
     if(element.readyState>0)restore();else element.addEventListener('loadedmetadata',restore,{once:true});
    }}
    initialized=true;await flush();
   }catch(e){if(!disposed)setLearningError((e as Error).message);}
   finally{loadingProgress=false;}
  };
  submit.current=flush;void loadProgress();
  element?.addEventListener('timeupdate',time);element?.addEventListener('seeking',choosePosition);element?.addEventListener('seeked',seek);element?.addEventListener('play',choosePosition);
  for(const event of ['pointerdown','keydown','touchstart','scroll'])window.addEventListener(event,interact,{passive:true});
  const ticking=setInterval(()=>{const now=Date.now(),delta=Math.min(3,(now-lastTick)/1000);lastTick=now;if(visible()&&(course.kind==='video'?!!element&&!element.paused&&!element.seeking:now-lastInteraction<120000))events.addSeconds(delta);},1000);
  const saving=setInterval(()=>{if(initialized)void flush();else void loadProgress();},15000);
  return()=>{disposed=true;progressRead.abort();clearInterval(ticking);clearInterval(saving);element?.removeEventListener('timeupdate',time);element?.removeEventListener('seeking',choosePosition);element?.removeEventListener('seeked',seek);element?.removeEventListener('play',choosePosition);if(restore)element?.removeEventListener('loadedmetadata',restore);for(const event of ['pointerdown','keydown','touchstart','scroll'])window.removeEventListener(event,interact);void flush(false,true);element?.pause();};
 },[classId,course.id,course.revision,trackProgress]);
 async function requestCompatibility(){
  if(!course.asset_id||compatibilityRequest.current||compatibility==='processing')return;
  const controller=new AbortController();compatibilityRequest.current=controller;
  setCompatibilityError('');setCompatibility('requesting');
  try{
   const value=await request(`/assets/${course.asset_id}/compatibility`,'POST',{},controller.signal);
   if(!controller.signal.aborted)applyCompatibility(value);
  }catch(e){if(!controller.signal.aborted){setCompatibility('failed');setCompatibilityError((e as Error).message);}}
  finally{if(compatibilityRequest.current===controller)compatibilityRequest.current=null;}
 }
 return <Panel><p className="eyebrow">{course.chapter||'课程内容'}</p><h1>{course.title}</h1><ErrorMessage message={error}/><ErrorMessage message={learningError}/>{course.asset_id&&course.kind==='video'&&<><AdaptiveVideo ref={video} className="course-video" controls playsInline crossOrigin="anonymous" src={videoSrc} revision={playbackRevision} onPlaybackError={position=>{if(position!==null)videoRetryPosition.current=position;setPlaybackError(true);}} onLoadedMetadata={event=>{event.currentTarget.playbackRate=playbackRate;if(videoRetryPosition.current!==null){if(videoRetryPosition.current<event.currentTarget.duration)event.currentTarget.currentTime=videoRetryPosition.current;videoRetryPosition.current=null;}}}>{course.subtitle_asset_id&&<track kind="subtitles" srcLang="zh" label="课程字幕" src={`/api/v1/assets/${course.subtitle_asset_id}`} onError={event=>retryAssetMedia(event.currentTarget)} default/>}</AdaptiveVideo><div className="video-controls"><label>播放速度<select aria-label="播放速度" value={playbackRate} onChange={e=>{const rate=Number(e.target.value);setPlaybackRate(rate);if(video.current)video.current.playbackRate=rate;}}>{[0.5,0.75,1,1.25,1.5,1.75,2].map(rate=><option key={rate} value={rate}>{rate}×</option>)}</select></label><span className="muted">断点续播和有效观看区间会按实际播放位置计算。</span></div>{playbackError&&trackProgress&&<div className="upload-box"><p>当前设备无法播放此视频，可以生成同分辨率的 H.264/AAC 兼容版本。</p><button type="button" className="secondary" disabled={compatibility==='requesting'||compatibility==='processing'} aria-busy={compatibility==='requesting'||compatibility==='processing'} onClick={()=>void requestCompatibility()}>{compatibility==='requesting'?'正在创建兼容任务…':compatibility==='processing'?'正在生成兼容版本…':compatibility==='failed'?'重新生成兼容版本':'生成兼容版本'}</button><ErrorMessage message={compatibilityError}/></div>}</>} {course.asset_id&&course.kind==='file'&&media?.media_type?.startsWith('video/')&&<AdaptiveVideo className="course-video" controls playsInline crossOrigin="anonymous" src={videoSrc} codec={media.metadata?.codec}/>} {course.asset_id&&course.kind==='document'&&(media?.preview_ready?<>{Array.isArray(media?.metadata?.worksheet_previews)&&media.metadata.worksheet_previews.length>0&&<section className={"worksheet-preview"+(wrapCells?" worksheet-wrap":"")}><nav className="worksheet-links" aria-label="工作表预览入口"><strong>工作表预览</strong>{media.metadata.worksheet_previews.map((sheet:any)=><button type="button" className={worksheet===sheet.name?'text-button active':'text-button'} aria-pressed={worksheet===sheet.name} key={sheet.name} onClick={()=>setWorksheet(String(sheet.name))}>{sheet.name}</button>)}</nav><div className="section-actions worksheet-options"><span className="muted">横向滚动查看其他列，点击长文本查看完整内容。</span><label className="checkbox"><input type="checkbox" checked={wrapCells} onChange={e=>setWrapCells(e.target.checked)}/>自动换行</label></div>{media.metadata.worksheet_previews.filter((sheet:any)=>sheet.name===worksheet).map((sheet:any)=><div className="table-scroll" role="region" tabIndex={0} key={sheet.name} aria-label={`${sheet.name}工作表预览`}><table><tbody>{(sheet.rows||[]).map((row:any[],rowIndex:number)=><tr key={rowIndex}>{row.map((cell:any,columnIndex:number)=><td key={columnIndex}>{String(cell??'').length>24||String(cell??'').includes('\n')?<button type="button" className="worksheet-cell-value" title={String(cell??'')} onClick={()=>setCellDetail({label:`第 ${rowIndex+1} 行，第 ${columnIndex+1} 列`,value:String(cell??'')})}>{String(cell??'')}</button>:String(cell??'')}</td>)}</tr>)}</tbody></table>{(!sheet.rows||sheet.rows.length===0)&&<p className="muted">此工作表在预览范围内没有可显示的单元格。</p>}</div>)}</section>}<Suspense fallback={<p>正在加载文档查看器…</p>}><PdfViewer title={course.title} url={`/api/v1/assets/${course.asset_id}/preview`}/></Suspense></>:<div className="upload-box"><p className="muted">{media?.state==='failed'?'文档处理失败，请联系教师重新处理。':'正在准备文档预览…'}</p><button type="button" className="secondary" disabled={metadataLoading} onClick={()=>setMetadataRevision(value=>value+1)}>刷新状态</button></div>)}<div className="markdown-body" onErrorCapture={event=>{if(event.target instanceof HTMLImageElement)retryAssetMedia(event.target);}} dangerouslySetInnerHTML={{__html:html}}/>{course.asset_id&&allowDownload&&<a className="text-button" href={`/api/v1/assets/${course.asset_id}`} target="_blank" rel="noopener noreferrer"><Download size={15}/>查看原文件</a>}
 {cellDetail&&<Modal title={cellDetail.label} onDismiss={()=>setCellDetail(null)}><div className="dialog"><h2>{cellDetail.label}</h2><p className="preserve-lines worksheet-cell-detail">{cellDetail.value}</p><button type="button" className="secondary" onClick={()=>setCellDetail(null)}>关闭</button></div></Modal>}
  {trackProgress&&<div className="learning-status"><span className={progress.completed?'complete':'muted'}>{progress.completed?<CheckCircle2 size={17}/>:<Clock size={17}/>} {progress.completed?'已完成':course.kind==='video'?`有效观看 ${Math.round((progress.watched_ratio||0)*100)}%`:`有效阅读 ${Math.floor(progress.active_seconds)} 秒 / ${course.reading_seconds} 秒`}</span>{course.kind!=='video'&&!progress.completed&&<button disabled={busy||progress.active_seconds<course.reading_seconds} onClick={async()=>{setBusy(true);await submit.current(true);setBusy(false);}}>确认完成</button>}</div>}</Panel>;
}
