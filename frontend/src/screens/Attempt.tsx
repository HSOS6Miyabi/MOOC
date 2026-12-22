import JudgeDiagnostics from '../components/JudgeDiagnostics';
import {JudgeProgressOverlayProvider} from '../components/JudgeProgressOverlay';
import {ExperimentNavigator,groupQuestions,isAnswered} from '../components/ExperimentNavigator';
import {teacherTrial} from '../lib/teacherTrial';
import PlainTextArea from "../components/PlainTextArea";
import {EditorPolicy} from '../components/EditorActions';
import AssessmentMarkdown from '../components/AssessmentMarkdown';
import QuestionAttachmentVideo from '../components/QuestionAttachmentVideo';
import {UserIdentity} from '../components/UserAvatar';
import {useCallback,useContext,useEffect,useRef,useState} from 'react';
import {NavigationGuardContext} from '../lib/navigationGuard';
import {ApiError,notifyAccessModeChanged,request} from '../lib/api';
import {installExamControls} from '../lib/examSecurity';
import {registerCodeEditorSave} from '../lib/editorPageShortcuts';
import {SerialFlush} from '../lib/latestRequest';
import {withRequestTimeout} from '../lib/requestTimeout';
import {subscribeAttemptGradeEvents} from '../lib/attemptGradeEvents';
import {GradingReadQueue} from '../lib/qualityReview';
import {mergeAnswers,ownValue,resolveAnswers,type Answers} from '../lib/answerRecovery';
import {Panel,ErrorMessage,PageHeading} from '../components/ui';
import {Card} from '../components/ui/card';
import JavaAnswer from '../components/JavaAnswer';
import {EditorDraftSaveHint} from '../components/EditorPreferencesButton';
import ConfirmationDialog from '../components/ConfirmationDialog';
import AskAI from '../components/AskAI';
import QualityReview from '../components/QualityReview';
import JudgeTaskStatus from '../components/JudgeTaskStatus';
import ManualGrade from '../components/ManualGrade';

export function QuestionAttachments({attemptId,attachments}:{attemptId?:string;attachments:any[]}){
 if(!attachments?.length)return null;
 return <div className="question-attachments" aria-label="题目附件">{attachments.map(attachment=>{
  const url=!attemptId?`/api/v1/assets/${attachment.id}`:`/api/v1/attempts/${attemptId}/assets/${attachment.id}`;
  const preview=`${url}/preview`;
  return <div className={'question-attachment'+(String(attachment.media_type||'').startsWith('video/')?' question-video-attachment':'')} key={attachment.id}>
   {String(attachment.media_type||'').startsWith('image/')
    ?<img src={url} alt={attachment.name||'题目图片'} loading="lazy"/>
    :String(attachment.media_type||'').startsWith('video/')?<QuestionAttachmentVideo src={url} codec={attachment.codec} name={attachment.name}/>:<span className="attachment-icon" aria-hidden="true">📎</span>}
   <div><strong>{attachment.name||'题目附件'}</strong><small>{attachment.media_type||'文件'}</small></div>
   <a className="text-button" href={attachment.preview_ready?preview:url} target="_blank" rel="noreferrer">{attachment.preview_ready?'预览':'打开'}</a>
  </div>;
 })}</div>;
}

type AttemptProps={id:string;trial?:any;onBack?:()=>void;secure?:boolean;classId?:string;userId?:string;assistantEnabled?:boolean;permissions?:string[]};
export default function Attempt(props:AttemptProps){
 return <AttemptSession key={props.id} {...props}/>;
}
function AttemptSession({id,trial,onBack,secure=false,classId,userId,assistantEnabled=true,permissions}:AttemptProps){
 const [activeQuestion,setActiveQuestion]=useState(0);
 const permitted=(code:string)=>!permissions||permissions.includes(code);
 const navigation=useContext(NavigationGuardContext);
 const [data,setData]=useState<any>(null),[answers,setAnswers]=useState<any>({}),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[now,setNow]=useState(Date.now()),[fullscreen,setFullscreen]=useState(!!document.fullscreenElement);
 const navigationViews=useRef(new Map<string,{selected:string;positions:Map<string,number>}>()).current;
 function navigationView(q:string){let v=navigationViews.get(q);if(!v){v={selected:'',positions:new Map()};navigationViews.set(q,v)}return v;}
 const current=useRef<any>(null),draft=useRef<any>({}),dirty=useRef(false),saving=useRef(new SerialFlush()).current,submitting=useRef(false),loadSequence=useRef(0);
 const deadlineAttempted=useRef(false);
 const retryGradeFeed=useRef<()=>boolean>(()=>false),[gradeFeedUnavailable,setGradeFeedUnavailable]=useState(false);
 const gradingReads=useRef(new GradingReadQueue()).current,gradingController=useRef<AbortController|null>(null),sessionActive=useRef(true);
 const pendingGrades=useRef(new Map<string,{dirty:boolean;busy:boolean}>());
 const onGradePending=useCallback((questionId:string,dirty:boolean,busy:boolean)=>{if(dirty||busy)pendingGrades.current.set(questionId,{dirty,busy});else pendingGrades.current.delete(questionId);},[]);
 useEffect(()=>{const leave=(event:BeforeUnloadEvent)=>{if(pendingGrades.current.size){event.preventDefault();event.returnValue='';}};window.addEventListener('beforeunload',leave);return()=>window.removeEventListener('beforeunload',leave);},[]);
 const [confirmSubmit,setConfirmSubmit]=useState(false);
 const baseAnswers=useRef<Answers>({}),unconfirmed=useRef<Answers|undefined>(undefined);
 const conflictRef=useRef<{keys:string[];remote:Answers}|null>(null),[conflict,setConflict]=useState<{keys:string[];remote:Answers}|null>(null);
 const [tabLock,setTabLock]=useState<{id:string;state:'checking'|'owned'|'occupied'|'unsupported'}>({id:'',state:'checking'}),[lockRetry,setLockRetry]=useState(0);
 const working=!!data&&data.status==='working'&&!data.can_manage;
 const examination=data?.mode==='exam';
 const clipboardRestricted=working&&(secure||(data.config.disable_copy_paste??examination));
 const browserRestricted=working&&(secure||(examination&&(data.config.restrict_browser??true)));
 const singleTab=working&&(secure||(data.config.single_session??examination));
 const tabReady=!singleTab||(tabLock.id===id&&['owned','unsupported'].includes(tabLock.state));
 const clock=useRef({server:Date.now(),monotonic:performance.now()});
 const serverNow=()=>clock.current.server+performance.now()-clock.current.monotonic;
 useEffect(()=>{
  if(!singleTab)return;
  let active=true,release:(()=>void)|undefined;
  setTabLock({id,state:'checking'});
  if(!navigator.locks){setTabLock({id,state:'unsupported'});return;}
  void navigator.locks.request('smartcourse-exam-attempt:'+id,{ifAvailable:true},async lock=>{
   if(!active)return;
   if(!lock){setTabLock({id,state:'occupied'});return;}
   try{await load();}catch(e){if(active){setError((e as Error).message);setTabLock({id,state:'occupied'});}return;}
   if(!active)return;
   setTabLock({id,state:'owned'});
   await new Promise<void>(resolve=>{release=resolve;});
  }).catch(()=>{if(active)setTabLock({id,state:'unsupported'});});
  return()=>{active=false;release?.();};
 },[id,singleTab,lockRetry]);
 async function load(signal?:AbortSignal){const sequence=++loadSequence.current;const value=trial??await request(`/attempts/${id}`,'GET',undefined,signal);if(sequence!==loadSequence.current||signal?.aborted)return false;if(value.server_time){clock.current={server:new Date(value.server_time).getTime(),monotonic:performance.now()};setNow(serverNow());}current.current=value;setData(value);baseAnswers.current=value.answers||{};unconfirmed.current=undefined;conflictRef.current=null;setConflict(null);draft.current=value.answers||{};setAnswers(draft.current);dirty.current=false;return true;}
 function refreshGrading(message:string){
  return gradingReads.run(async()=>{
   if(!sessionActive.current)throw new DOMException('操作已取消','AbortError');
   const controller=new AbortController();gradingController.current=controller;
   let timedOut=false;
   const timer=window.setTimeout(()=>{timedOut=true;controller.abort();},30000);
   try{
    if(!await load(controller.signal))throw new Error('评分结果正在更新，请重新读取。');
    if(sessionActive.current)setNotice(message);
   }catch(e){if(timedOut)throw new Error('读取评分结果超时，请重试。');throw e;}
   finally{window.clearTimeout(timer);if(gradingController.current===controller)gradingController.current=null;}
  });
 }
 useEffect(()=>{sessionActive.current=true;void load().catch(e=>setError(e.message));return()=>{sessionActive.current=false;gradingController.current?.abort();loadSequence.current++;void save().catch(()=>{});};},[id]);
 useEffect(()=>{
  setGradeFeedUnavailable(false);
  if(trial||!data||data.can_manage||data.status==='working'||data.score!==null||secure)return;
  let closed=false,next=false,active:AbortController|undefined;
  const refresh=()=>{
   if(closed)return;
   next=true;
   if(active)return;
   next=false;
   const controller=new AbortController();
   active=controller;
   const timer=window.setTimeout(()=>controller.abort(),15000);
   void load(controller.signal).catch(e=>{
    if(!closed&&!controller.signal.aborted)setError((e as Error).message);
   }).finally(()=>{
    window.clearTimeout(timer);active=undefined;
    if(next&&!closed)refresh();
   });
  };
  const feed=subscribeAttemptGradeEvents(id,refresh,()=>{
   closed=true;active?.abort();current.current=null;draft.current={};setData(null);setAnswers({});
   setError('已无权查看这次作答。');notifyAccessModeChanged();
  },()=>{if(!closed)setGradeFeedUnavailable(true);},()=>{if(!closed)setGradeFeedUnavailable(false);});
  retryGradeFeed.current=feed.reconnect;
  return ()=>{closed=true;retryGradeFeed.current=()=>false;active?.abort();feed.stop();};
 },[id,trial,data?.status,data?.score,data?.can_manage,secure]);
 const change=useCallback((key:string,value:any)=>{if(submitting.current||conflictRef.current||current.current?.status!=='working'||current.current.can_manage)return;draft.current={...draft.current,[key]:value};setAnswers(draft.current);dirty.current=!trial;setNotice(trial?'试答内容仅在当前页面保留':'有尚未保存的更改');},[trial]);
 async function recoverAnswers(bounded=false){
  const read=(signal?:AbortSignal)=>request(`/attempts/${id}`,'GET',undefined,signal);
  const latest=await (bounded?withRequestTimeout(read,{message:'未能确认服务器保存的答案状态。'}):read());
  const previousVersion=current.current?.version;
  current.current=latest;setData(latest);
  if(latest.server_time){clock.current={server:new Date(latest.server_time).getTime(),monotonic:performance.now()};setNow(serverNow());}
  if(latest.status!=='working'){
   dirty.current=false;conflictRef.current=null;setConflict(null);setNotice('作答已结束，以下显示服务器保存的答案。');setError('');
   draft.current=latest.answers||{};setAnswers(draft.current);return false;
  }
  const remote:Answers=latest.answers||{},merged=mergeAnswers(baseAnswers.current,draft.current,remote,unconfirmed.current);
  baseAnswers.current=remote;unconfirmed.current=undefined;draft.current=merged.answers;setAnswers(merged.answers);dirty.current=merged.dirty;
  if(merged.conflicts.length){
   const next={keys:merged.conflicts,remote};conflictRef.current=next;setConflict(next);
   setNotice('答案存在版本冲突，请选择保留的答案。');throw new Error('部分题目在其他会话中发生了修改。');
  }
  setError('');setNotice(merged.dirty?'正在重新保存答案':'已同步服务器答案');
  return merged.dirty&&latest.version!==previousVersion;
 }
 function save(){
  return saving.flush(async()=>{
   if(!dirty.current||current.current?.status!=='working'||current.current.can_manage||serverNow()>=new Date(current.current.deadline).getTime())return false;
   if(conflictRef.current)throw new Error('请先处理答案版本冲突。');
   const value=draft.current,version=current.current.version;
   dirty.current=false;
   try{
    const result=await request(`/attempts/${id}/answers`,'PATCH',{version,answers:value});
    current.current={...current.current,version:result.version};
    baseAnswers.current=value;unconfirmed.current=undefined;setError('');
    setNotice(dirty.current?'有尚未保存的更改':'已自动保存');
    return true;
   }catch(e){
    dirty.current=true;
    if(e instanceof ApiError&&e.status===409){const retry=await recoverAnswers();if(!retry&&dirty.current)throw e;return retry;}
    if(e instanceof ApiError&&e.status===0)unconfirmed.current=value;
    setNotice('答案尚未保存，请重试');throw e;
   }
  });
 }
 function resolveConflict(useLocal:boolean){
  const pending=conflictRef.current;if(!pending)return;
  draft.current=resolveAnswers(draft.current,pending.remote,pending.keys,useLocal);
  setAnswers(draft.current);conflictRef.current=null;setConflict(null);
  dirty.current=true;setError('');void save().catch(e=>setError(e.message));
 }
 async function submit(reason:'manual'|'deadline'='manual'){
  if(submitting.current||!current.current||current.current.status!=='working'||current.current.can_manage)return;
  submitting.current=true;setConfirmSubmit(false);setBusy(true);setError('');
  try{
   if(trial){
    const result=await teacherTrial(id,{revision:trial.revision,question_ids:trial.questions.map((q:any)=>q.id),answers:draft.current},setNotice);
    current.current={...trial,...result,status:'submitted'};
    setData(current.current);setNotice('试答已完成，自动评分不含开放题。');
    return;
   }
   try{await save();}catch(e){if(serverNow()<new Date(current.current.deadline).getTime())throw e;}
   if(current.current.status!=='working')return;
   const expired=serverNow()>=new Date(current.current.deadline).getTime();
   const unsaved=dirty.current;
   const write=(signal?:AbortSignal)=>request(`/attempts/${id}/submit`,'POST',{version:current.current.version,answers:draft.current},signal);
   try{await (reason==='deadline'?withRequestTimeout(write,{message:'到期提交未及时返回。'}):write());}
   catch(e){if(e instanceof ApiError&&[0,409].includes(e.status)){await recoverAnswers(reason==='deadline');if(current.current.status!=='working'){notifyAccessModeChanged();return;}setNotice('答案已同步，请再次确认提交。');}throw e;}
   dirty.current=false;
   current.current={...current.current,status:'submitted'};
   setData((previous:any)=>previous?{...previous,status:'submitted',questions:[],answers:{},grading:{},score:null,judge_jobs:[]}:previous);
   setNotice(expired&&unsaved?'作答已提交，截止后仅保留服务器已保存的答案。':'已提交。');
   notifyAccessModeChanged();
   await load();
  }catch(e){
   setError((e as Error).message);
   if(reason==='deadline')setNotice(trial?'试答未能自动提交，请手动重试。':'未能确认到期提交，请手动重试，或等待服务器按截止时间处理。');
  }finally{submitting.current=false;setBusy(false);}
 }
 function submitAtDeadline(time=serverNow()){
  const attempt=current.current;
  if(deadlineAttempted.current||attempt?.status!=='working'||attempt.can_manage||!(time>=new Date(attempt.deadline).getTime()))return;
  // AttemptSession is keyed by id. Mark before I/O so clocks, effect restarts,
  // and navigation cannot retry a failing POST/recovery GET in the background.
  deadlineAttempted.current=true;
  if(!submitting.current)void submit('deadline');
 }
 function mayConfirmExpiredDraftExit(){
  const attempt=current.current;
  return !secure&&(attempt?.mode==='homework'||attempt?.mode==='lab')&&attempt.status==='working'
   &&!attempt.can_manage&&!attempt.config?.restrict_browser&&!attempt.config?.require_fullscreen
   &&dirty.current&&deadlineAttempted.current&&!submitting.current&&!saving.active
   &&serverNow()>=new Date(attempt.deadline).getTime();
 }
 function returnToList(){
  if(!onBack||submitting.current)return;
  if(mayConfirmExpiredDraftExit()){
   // The workspace guard owns the confirmation for this button and for
   // navigation elsewhere; never prompt twice or retry the expired write.
   if(navigation.check())onBack();
   return;
  }
  submitting.current=true;setBusy(true);
  void (async()=>{
   try{
    await save();
    if(dirty.current){setError('作答尚未保存，请提交或重新保存后返回。');return;}
    submitting.current=false;
    if(navigation.check())onBack();
   }catch(e){setError((e as Error).message);}
   finally{submitting.current=false;setBusy(false);}
  })();
 }
 useEffect(()=>navigation.register(()=>{
  if([...pendingGrades.current.values()].some(grade=>grade.busy)){setNotice('正在保存评分，请等待完成。');return false;}
  if(pendingGrades.current.size&&!window.confirm('还有未保存的评分，是否放弃修改？'))return false;
  if(!working||!tabReady||current.current?.status!=='working')return true;
  if(confirmSubmit)return false;
  if(submitting.current){setNotice('正在提交作答，请等待完成。');return false;}
  if(saving.active){setNotice('正在保存答案，保存完成后可切换页面。');return false;}
  if(!dirty.current)return true;
  if(serverNow()>=new Date(current.current.deadline).getTime()){
   if(mayConfirmExpiredDraftExit())return window.confirm('作答已截止，仍有修改未保存。离开后，这些修改可能丢失。确定离开吗？');
   submitAtDeadline();return false;
  }
  setNotice('正在保存答案，保存完成后可切换页面。');
  void save().catch(e=>setError((e as Error).message));
  return false;
 }),[navigation,id,working,tabReady,confirmSubmit,secure]);
 useEffect(()=>{if(!working||!tabReady)return;const tick=()=>{const time=serverNow();setNow(time);submitAtDeadline(time);};tick();const timer=setInterval(tick,1000);return()=>clearInterval(timer);},[id,tabReady,working]);
 useEffect(()=>{
  if(trial||!working||!tabReady)return;
  return registerCodeEditorSave(()=>{
   if(!submitting.current&&dirty.current)void save().catch(e=>setError(e.message));
  });
 },[id,working,tabReady,trial]);
 useEffect(()=>{if(trial||!working||!tabReady)return;const timer=setInterval(()=>{if(!submitting.current&&!conflictRef.current)void save().catch(e=>setError(e.message));},5000);return()=>clearInterval(timer);},[id,tabReady,working]);
 useEffect(()=>{
  if(trial||!working||!tabReady)return;
  const monitoringActive=()=>!submitting.current&&current.current?.status==='working';
  const emit=(kind:string,details:Record<string,string>={})=>{if(!monitoringActive())return;void request(`/attempts/${id}/events`,'POST',{kind,details}).catch(()=>{});};
  const cleanupControls=installExamControls({clipboard:clipboardRestricted,browser:browserRestricted},emit);
  const visibility=()=>{
   if(!monitoringActive())return;
   if(!document.hidden){emit('visibility_visible');return;}
   if(dirty.current&&!conflictRef.current)void save().catch(()=>{});
   const url=`/api/v1/attempts/${id}/events`,body=JSON.stringify({kind:'visibility_hidden',details:{}});
   try{if(navigator.sendBeacon?.(url,new Blob([body],{type:'application/json'})))return;}catch{}
   void fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body,keepalive:true}).catch(()=>{});
  };
  const fullscreen=()=>{setFullscreen(!!document.fullscreenElement);emit(document.fullscreenElement?'fullscreen_enter':'fullscreen_exit');};
  let disconnected=!navigator.onLine;
  const offline=()=>{disconnected=true;};
  const online=()=>{if(disconnected){disconnected=false;emit('reconnected',{source:'browser_online'});}};
  const leave=(event:BeforeUnloadEvent)=>{if(dirty.current||saving.active||submitting.current){event.preventDefault();event.returnValue='';}};
  document.addEventListener('visibilitychange',visibility);
  document.addEventListener('fullscreenchange',fullscreen);
  window.addEventListener('offline',offline);window.addEventListener('online',online);window.addEventListener('beforeunload',leave);
  return()=>{cleanupControls();document.removeEventListener('visibilitychange',visibility);document.removeEventListener('fullscreenchange',fullscreen);window.removeEventListener('offline',offline);window.removeEventListener('online',online);window.removeEventListener('beforeunload',leave);};
 },[id,working,tabReady,clipboardRestricted,browserRestricted]);
 if(!data)return <Panel><ErrorMessage message={error?'暂时无法读取作答，请重试或联系教师。':''}/>{error?<button className="secondary" onClick={()=>{setError('');void load().catch(e=>setError(e.message));}}>重新加载作答</button>:<p role="status">正在加载作答…</p>}</Panel>;
 if(working&&!tabReady)return <><PageHeading eyebrow="SECURE EXAM" title={data.title}/><Panel title={tabLock.id===id&&tabLock.state==='occupied'?'暂时无法进入作答':'正在进入作答'}><ErrorMessage message={error?'暂时无法进入作答，请重试或联系教师。':''}/><p>请返回原考试页面，或联系教师。</p><button className="secondary" onClick={()=>setLockRetry(n=>n+1)}>重新检查</button></Panel></>;
 const lab=working && data.mode==='lab';
 const qs:any[]=data.questions||[], active=Math.max(0,Math.min(activeQuestion,qs.length-1));
 const shown=lab?(groupQuestions(qs).find(g=>g.includes(active))||[]):qs.map((_:any,i:number)=>i);
 const select=(i:number)=>{setActiveQuestion(i);requestAnimationFrame(()=>requestAnimationFrame(()=>{const el=document.getElementById('sc-question-'+i);el?.focus({preventScroll:true});el?.scrollIntoView({block:'start'});}));};
 const unanswered=qs.filter(q=>!isAnswered(q,answers[q.id])).length;
 const remaining=Math.max(0,Math.ceil((new Date(data.deadline).getTime()-now)/1000));
 const remainingLabel=remaining>=86400?`${Math.floor(remaining/86400)} 天 ${Math.floor(remaining%86400/3600)} 小时 ${Math.floor(remaining%3600/60)} 分`:remaining>=3600?`${Math.floor(remaining/3600)} 小时 ${Math.floor(remaining%3600/60)} 分 ${remaining%60} 秒`:`${Math.floor(remaining/60)} 分 ${String(remaining%60).padStart(2,'0')} 秒`;
 return <JudgeProgressOverlayProvider key={id}><PageHeading eyebrow={trial?'教师试答 · 不计入统计':secure?'SECURE EXAM':'ASSESSMENT'} title={data.title} description={working?`剩余 ${remainingLabel}`:data.status==='working'?'学生正在作答':'作答已提交'}>{!trial&&!secure&&data.status!=='working'&&<button className="secondary" onClick={()=>{if(!retryGradeFeed.current())void load().catch(e=>setError(e.message));}}>刷新评分</button>}{onBack&&!secure&&<button className="secondary" disabled={busy} onClick={returnToList}>返回列表</button>}</PageHeading>{data.can_manage&&!secure&&data.student&&<Panel><div className="profile-summary"><UserIdentity name={data.student.name} username={data.student.username} assetId={data.student.avatar_asset_id} size={48} detail={data.student.student_no||'学生'}/></div></Panel>}<ErrorMessage message={error&&!trial&&!data.can_manage&&(secure||data.mode==='exam')?'操作未完成，请重试或联系教师。':error}/>{!working&&notice&&<p className="notice" role="status">{notice}</p>}{gradeFeedUnavailable&&<p className="notice" role="status">实时评分状态暂不可用。恢复网络后会再次连接，也可点击「刷新评分」。</p>}{working&&conflict&&<Panel title="答案版本冲突"><p>第 {conflict.keys.map(key=>data.questions.findIndex((q:any)=>q.id===key)+1).join('、')} 题存在不同版本。其他题目的修改已合并。</p>{conflict.keys.map(key=><details key={key}><summary>查看第 {data.questions.findIndex((q:any)=>q.id===key)+1} 题的两个版本</summary><div className="form-grid"><div><strong>本机答案</strong><pre className="answer-conflict-value">{JSON.stringify(ownValue(answers,key)??null,null,2)}</pre></div><div><strong>服务器答案</strong><pre className="answer-conflict-value">{JSON.stringify(ownValue(conflict.remote,key)??null,null,2)}</pre></div></div></details>)}<div className="actions"><button type="button" disabled={busy} onClick={()=>resolveConflict(true)}>保留本机答案</button><button type="button" className="secondary" disabled={busy} onClick={()=>resolveConflict(false)}>使用服务器答案</button></div></Panel>}{working&&(clipboardRestricted||browserRestricted)&&<p className="muted exam-security-note" role="note">请独立作答，遵守考试要求。</p>}{working&&data.config.require_fullscreen&&!fullscreen&&<Panel><p>请进入全屏后开始作答。</p><button onClick={()=>{if(!document.fullscreenEnabled||!document.documentElement.requestFullscreen){setError('暂时无法进入全屏，请重试或联系教师。');return;}void document.documentElement.requestFullscreen().catch(e=>setError(e.message));}}>进入全屏</button></Panel>}
 {data.config.instructions&&(lab
  ?<Card className="panel lab-instructions"><AssessmentMarkdown text={data.config.instructions}/></Card>
  :<Panel><AssessmentMarkdown text={data.config.instructions}/></Panel>)}
 {working&&data.config.require_fullscreen&&!fullscreen?<Panel><p>进入全屏后显示试题。</p></Panel>:secure&&!working?<Panel title="考试已提交"><p>请等待考试结束或教师通知。</p></Panel>:<><div className={lab?'lab-layout':undefined}>{lab&&<ExperimentNavigator questions={qs} answers={answers} active={active} select={select}/>}<div className={lab?'lab-question-list':undefined}>{shown.map((index:number)=>{const q=qs[index];return <section key={q.id} tabIndex={-1} id={'sc-question-'+index} data-question-id={q.id}><Panel title={`${index+1}. ${q.prompt}`}><p className="muted">{q.points} 分</p><AssessmentMarkdown text={q.description}/>{q.runtime_files?.length>0&&<section aria-label="程序运行资料"><strong>公开运行资料</strong><p>下载的原文件也会只读放入每次运行的工作目录。</p>{q.runtime_files.map((f:any)=><a key={f.id} download={f.name} href={trial?`/api/v1/classes/${data.class_id}/question-data/${f.id}`:`/api/v1/attempts/${id}/questions/${encodeURIComponent(q.id)}/data/${f.id}`}>{f.name} ({f.size} B) </a>)}</section>}<QuestionAttachments attemptId={trial?undefined:id} attachments={q.attachments||[]}/>{q.type==='single'&&q.options.map((option:any)=><label className="answer-option" key={option.id}><input type="radio" name={q.id} disabled={!working||busy||!!conflict} checked={ownValue<any>(answers,q.id)===option.id} onChange={()=>change(q.id,option.id)}/><span>{option.id}. {option.text}</span></label>)}{q.type==='multiple'&&q.options.map((option:any)=><label className="answer-option" key={option.id}><input type="checkbox" disabled={!working||busy||!!conflict} checked={(ownValue<any>(answers,q.id)||[]).includes(option.id)} onChange={e=>change(q.id,e.target.checked?[...(ownValue<any>(answers,q.id)||[]),option.id]:(ownValue<any>(answers,q.id)||[]).filter((v:string)=>v!==option.id))}/><span>{option.id}. {option.text}</span></label>)}{['fill','open'].includes(q.type)&&<PlainTextArea aria-label={`第 ${index+1} 题答案`} disabled={!working||busy||!!conflict} rows={q.type==='open'?(lab?10:6):(lab?3:2)} value={ownValue<any>(answers,q.id)||''} onChange={e=>change(q.id,e.target.value)}/>} {q.type==='java'&&<EditorPolicy.Provider value={{clipboardRestricted:!trial&&clipboardRestricted,browserRestricted:!trial&&browserRestricted}}><EditorDraftSaveHint.Provider value={!trial&&working&&tabReady?'answer':null}><JavaAnswer navigationView={lab?navigationView(q.id):undefined} semanticEnabled={!!(data.editor_gateway_enabled||trial?.editor_gateway_enabled)} attemptId={id} question={q} value={ownValue<any>(answers,q.id)} onChange={change} readOnly={!working||busy||!!conflict} trialRevision={trial?.revision} allowImport={!trial&&!clipboardRestricted} allowRun={q.public_run_allowed!==false} exam={data.mode==='exam'&&!data.can_manage}/></EditorDraftSaveHint.Provider></EditorPolicy.Provider>}
 {data.can_manage&&permitted('class.quality.read')&&permitted('class.quality.write')&&data.status!=='working'&&q.type==='java'&&<QualityReview attemptId={id} questionId={q.id} onApplied={()=>refreshGrading('质量审阅计分权重已保存。')}/>}
 {data.can_manage&&!permissions&&ownValue<any>(data.grading,q.id)?.job_id&&<JudgeTaskStatus id={ownValue<any>(data.grading,q.id).job_id} onChange={()=>void load().catch(e=>setError(e.message))}/>}
 {!data.can_manage&&!secure&&(data.judge_jobs||[]).filter((task:any)=>task.question_id===q.id).map((task:any)=><JudgeTaskStatus key={task.job_id} id={task.job_id} attemptId={id} onChange={()=>void load().catch(e=>setError(e.message))}/>)}
 {data.status!=='working'&&q.answer!==undefined&&<div className="grade-feedback"><strong>参考答案：{Array.isArray(q.answer)?q.answer.join('、'):String(q.answer)}</strong>{q.explanation&&<p className="preserve-lines">{q.explanation}</p>}</div>}
 {ownValue<any>(data.grading,q.id)&&<div className="grade-feedback"><strong>{ownValue<any>(data.grading,q.id).score??'待评分'} / {q.points}</strong><p>{ownValue<any>(data.grading,q.id).comment}</p>{q.type==='java'&&<JudgeDiagnostics result={ownValue<any>(data.grading,q.id)} showVerdict/>}{trial&&q.type==='java'&&ownValue<any>(data.grading,q.id).details&&<details><summary>查看判题详情</summary><pre>{JSON.stringify(ownValue<any>(data.grading,q.id).details,null,2)}</pre></details>}<span className="muted">{({queued:'判题排队中',error:'等待教师处理',manual:'等待教师评分',graded:'已评分'} as any)[ownValue<any>(data.grading,q.id).status]||ownValue<any>(data.grading,q.id).status}</span></div>}{data.can_manage&&permitted('class.grade.write')&&data.status!=='working'&&<ManualGrade attemptId={id} questionId={q.id} points={q.points} grade={ownValue<any>(data.grading,q.id)} onPendingChange={onGradePending} onSaved={()=>refreshGrading('评分已保存。')}/>}</Panel></section>})}</div></div>{!working&&<Panel><strong>{trial?'自动评分合计':'总分'}：{data.score??'等待评分或公布'}</strong></Panel>}</>}
 {working&&confirmSubmit&&<ConfirmationDialog title="提交本次作答" confirmLabel="确认提交" onCancel={()=>setConfirmSubmit(false)} onConfirm={()=>void submit()}><p>{unanswered?'还有 '+unanswered+' 题未作答。':'所有题目均已作答。'}提交后，本次答案将无法修改。请确认已完成作答。</p></ConfirmationDialog>}
 {working&&<div className="attempt-submit-row"><div className="attempt-status"><small role="status">{notice||(trial?'试答内容仅在当前页面保留':'作答自动保存')}</small></div><div className="actions">{!trial&&<button className="secondary" disabled={busy||!!conflict} onClick={()=>void save().catch(e=>setError(e.message))}>保存答案</button>}<button disabled={busy||!!conflict} onClick={()=>setConfirmSubmit(true)}>{busy?'正在提交…':'提交作答'}</button></div></div>}
 {data.can_manage&&<Panel title="作答管理"><div className="actions">{data.status==='working'?(permitted('class.exam.reset')&&<button onClick={async()=>{try{await request(`/attempts/${id}/reset-session`,'POST',{});setNotice('已解除原会话绑定，学生可重新进入。');}catch(e){setError((e as Error).message);}}}>重置作答会话</button>):(permitted('class.grade.write')&&<button onClick={async()=>{try{await request(`/attempts/${id}/regrade`,'POST',{});await load();}catch(e){setError((e as Error).message);}}}>重新自动评分</button>)}</div><details><summary>考试行为记录（{data.events?.length||0}）</summary><pre>{JSON.stringify(data.events,null,2)}</pre></details></Panel>}
 {assistantEnabled&&!secure&&['homework','lab'].includes(data.mode)&&classId&&userId&&<AskAI classId={classId} userId={userId} assessmentId={data.assessment_id}/>}
 </JudgeProgressOverlayProvider>;
}
