import {useEffect,useRef,useState,lazy,Suspense} from 'react';
import {CheckCircle2,Clock,Download} from 'lucide-react';
import {request,type Course} from '../lib/api';
import {Panel,ErrorMessage} from './ui';
const PdfViewer=lazy(()=>import('./PdfViewer'));
type Progress={completed:boolean;active_seconds:number;watched_ratio:number;last_position:number};
export default function LearningContent({course,classId,allowDownload=true}:{course:Course;classId:string;allowDownload?:boolean}){
 const video=useRef<HTMLVideoElement>(null),submit=useRef<(confirm:boolean)=>Promise<void>>(async()=>{});
 const [progress,setProgress]=useState<Progress>({completed:false,active_seconds:0,watched_ratio:0,last_position:0}),[error,setError]=useState(''),[media,setMedia]=useState<any>(null),[busy,setBusy]=useState(false);
 useEffect(()=>{let disposed=false;setMedia(null);if(course.asset_id)void request(`/assets/${course.asset_id}/metadata`).then(value=>{if(!disposed)setMedia(value);}).catch(e=>{if(!disposed)setError(e.message);});return()=>{disposed=true;};},[course.asset_id]);
 useEffect(()=>{
  let disposed=false,inFlight=false,seconds=0,lastTick=Date.now(),lastInteraction=Date.now(),lastPosition=0,lastVideoWall=Date.now();const ranges:[number,number][]=[];const element=video.current;
  setError('');setProgress({completed:false,active_seconds:0,watched_ratio:0,last_position:0});
  const interact=()=>{lastInteraction=Date.now();};const seek=()=>{if(video.current)lastPosition=video.current.currentTime;lastVideoWall=Date.now();};
  const time=()=>{const element=video.current;if(!element)return;const now=Date.now(),position=element.currentTime;const length=position-lastPosition;if(!element.seeking&&!element.paused&&length>0&&length<=(now-lastVideoWall)/1000*element.playbackRate+1.5){const last=ranges[ranges.length-1];if(last&&Math.abs(last[1]-lastPosition)<0.1)last[1]=position;else if(ranges.length<32)ranges.push([lastPosition,position]);}lastPosition=position;lastVideoWall=now;};
  const flush=async(confirm=false)=>{
   if(inFlight)return;inFlight=true;const active=Math.min(30,seconds),segments=ranges.splice(0);seconds=0;
   try{const value=await request<Progress>(`/classes/${classId}/items/${course.id}/learning`,'POST',{event_id:crypto.randomUUID(),revision:course.revision,active_seconds:active,ranges:segments,last_position:element?.currentTime||0,confirm});if(!disposed)setProgress(value);}
   catch(e){seconds+=active;ranges.unshift(...segments);if(!disposed)setError((e as Error).message);}
   finally{inFlight=false;}
  };
  submit.current=flush;
  void request(`/classes/${classId}/progress`).then(data=>{if(disposed)return;const old=data.items.find((p:any)=>p.item_id===course.id&&p.revision===course.revision);if(old){setProgress(p=>({...p,...old}));if(video.current){const element=video.current;const restore=()=>{if(old.last_position>0&&old.last_position<element.duration)element.currentTime=old.last_position;seek();};if(element.readyState>0)restore();else element.addEventListener('loadedmetadata',restore,{once:true});}}return flush();}).catch(e=>{if(!disposed)setError(e.message);});
  element?.addEventListener('timeupdate',time);element?.addEventListener('seeking',seek);element?.addEventListener('seeked',seek);element?.addEventListener('play',seek);
  for(const event of ['pointerdown','keydown','touchstart','scroll'])window.addEventListener(event,interact,{passive:true});
  const ticking=setInterval(()=>{const now=Date.now(),delta=Math.min(3,(now-lastTick)/1000);lastTick=now;if(document.visibilityState==='visible'&&document.hasFocus()&&(course.kind==='video'?!!element&&!element.paused&&!element.seeking:now-lastInteraction<120000))seconds=Math.min(60,seconds+delta);},1000);
  const saving=setInterval(()=>void flush(),15000);
  return()=>{disposed=true;clearInterval(ticking);clearInterval(saving);element?.removeEventListener('timeupdate',time);element?.removeEventListener('seeking',seek);element?.removeEventListener('seeked',seek);element?.removeEventListener('play',seek);for(const event of ['pointerdown','keydown','touchstart','scroll'])window.removeEventListener(event,interact);void flush();element?.pause();};
 },[classId,course.id,course.revision]);
 return <Panel><p className="eyebrow">{course.chapter||'课程内容'}</p><h1>{course.title}</h1><ErrorMessage message={error}/>{course.asset_id&&course.kind==='video'&&<video ref={video} className="course-video" controls playsInline src={`/api/v1/assets/${course.asset_id}`}>{course.subtitle_asset_id&&<track kind="subtitles" srcLang="zh" label="课程字幕" src={`/api/v1/assets/${course.subtitle_asset_id}`} default/>}</video>} {course.asset_id&&course.kind==='document'&&(media?.preview_ready?<>{Array.isArray(media?.metadata?.worksheets)&&media.metadata.worksheets.length>0&&<nav className="worksheet-links" aria-label="工作表预览入口"><strong>工作表预览</strong>{media.metadata.worksheets.map((name:string)=><button type="button" className="text-button" key={name} onClick={()=>document.querySelector('.pdf-viewer')?.scrollIntoView({behavior:'smooth',block:'start'})}>{name}</button>)}</nav>}<Suspense fallback={<p>正在加载文档查看器…</p>}><PdfViewer title={course.title} url={`/api/v1/assets/${course.asset_id}/preview`}/></Suspense></>:<div className="upload-box"><p className="muted">{media?.state==='failed'?'文档处理失败，请联系教师重新处理。':'正在准备文档预览…'}</p><button className="secondary" onClick={async()=>{try{setMedia(await request(`/assets/${course.asset_id}/metadata`));}catch(e){setError((e as Error).message);}}}>刷新状态</button></div>)}<div className="markdown-body" dangerouslySetInnerHTML={{__html:course.body_html}}/>{course.asset_id&&allowDownload&&<a className="text-button" href={`/api/v1/assets/${course.asset_id}`} target="_blank" rel="noopener noreferrer"><Download size={15}/>查看原文件</a>}
 <div className="learning-status"><span className={progress.completed?'complete':'muted'}>{progress.completed?<CheckCircle2 size={17}/>:<Clock size={17}/>} {progress.completed?'已完成':course.kind==='video'?`有效观看 ${Math.round((progress.watched_ratio||0)*100)}%`:`有效阅读 ${Math.floor(progress.active_seconds)} 秒 / ${course.reading_seconds} 秒`}</span>{course.kind!=='video'&&!progress.completed&&<button disabled={busy||progress.active_seconds<course.reading_seconds} onClick={async()=>{setBusy(true);await submit.current(true);setBusy(false);}}>确认完成</button>}</div></Panel>;
}
