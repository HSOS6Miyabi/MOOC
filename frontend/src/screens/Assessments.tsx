import './teaching-form-layout.css';
import AssessmentStartButton from '../components/AssessmentStartButton';
import {judgeQuestionOffered} from '../components/programming';
import {DescriptionEditor} from '../components/AssessmentMarkdown';
import {randomUuid} from '../lib/uuid';
import {UserIdentity} from '../components/UserAvatar';
import {useCallback,useContext,useEffect,useId,useMemo,useRef,useState,type FormEvent} from 'react';
import {NavigationGuardContext} from '../lib/navigationGuard';
import {LatestRequest,resolveRoster} from '../lib/latestRequest';
import {notifyAccessModeChanged,request} from '../lib/api';
import {displayDate} from '../lib/taskWorkspace';
import {Panel,ErrorMessage,Empty} from '../components/ui';
import QuestionEditor,{newQuestion} from '../components/QuestionEditor';
import UploadPicker from '../components/UploadPicker';
import Attempt from './Attempt';
import AskAI from '../components/AskAI';
import SimilarityReview from '../components/SimilarityReview';
import './assessment-save-feedback.css';
const defaults=()=>({title:'',mode:'homework',published:false,config:{duration_minutes:null,max_attempts:100,shuffle_questions:false,shuffle_options:false,single_session:false,disable_copy_paste:false,require_fullscreen:false,restrict_browser:false,release_scores:false,allow_late:false,late_until:null,instructions:''},questions:[newQuestion()]});
const modeDefaults=(mode:string)=>mode==='exam'?{duration_minutes:60,max_attempts:1,single_session:true,shuffle_questions:true,shuffle_options:true,disable_copy_paste:true,require_fullscreen:true,restrict_browser:true}:{duration_minutes:null,max_attempts:100,single_session:false,shuffle_questions:false,shuffle_options:false,disable_copy_paste:false,require_fullscreen:false,restrict_browser:false};
export default function Assessments({classId,manage,userId,initialAssessmentId,initialAttemptId,initialReview,onRouteAssessment,assistantEnabled=true,permissions}:{classId:string;manage:boolean;userId:string;initialAssessmentId?:string;initialAttemptId?:string;initialReview?:boolean;onRouteAssessment?:(assessmentId?:string,attemptId?:string,review?:boolean)=>void;assistantEnabled?:boolean;permissions?:string[]}){
 const permitted=(code:string)=>!permissions||permissions.includes(code);
 const [trial,setTrial]=useState<any>(null);
 async function startTrial(id:string){
  const token=viewRequests.begin();
  setError('');
  try{
   const paper=await request(`/assessments/${id}`,'GET',undefined,token.signal);
   if(!viewRequests.isCurrent(token)||!paper.can_manage)return;
   const config=paper.config,exam=paper.mode==='exam';
   const shuffle=(items:any[])=>{
    for(let i=items.length-1;i>0;i--){
     const j=Math.floor(Math.random()*(i+1));
     [items[i],items[j]]=[items[j],items[i]];
    }
   };
   if((config.shuffle_questions??exam)||config.random_count)shuffle(paper.questions);
   if(config.random_count)paper.questions=paper.questions.slice(0,config.random_count);
   if(config.shuffle_options??exam)for(const q of paper.questions)if(q.options)shuffle(q.options);
   setTrial({...paper,can_manage:false,status:'working',answers:{},grading:{},score:null,
    config:{...config,require_fullscreen:false,single_session:false,disable_copy_paste:false,restrict_browser:false},
    deadline:new Date(Date.now()+(config.duration_minutes||(exam?60:10080))*60000).toISOString()});
  }catch(e){if(viewRequests.isCurrent(token))setError((e as Error).message);}
 }
 const canEdit=manage&&permitted('class.assessment.write'),canReview=manage&&permitted('class.attempt.read');
 const canSecure=manage&&['class.exam.monitor','class.exam.configure','class.members.read'].every(permitted);
 const [target,setTarget]=useState(initialAssessmentId??''),initialAttemptRestored=useRef(!initialAttemptId&&!initialReview),initialDestination=useRef({assessmentId:initialAssessmentId,attemptId:initialAttemptId,review:initialReview}).current;
 const [loaded,setLoaded]=useState(false);
 const [saveError,setSaveError]=useState(''),saveErrorId=useId();
 const [items,setItems]=useState<any[]>([]),[error,setError]=useState(''),[editing,setEditing]=useState<any>(null),[attempt,setAttempt]=useState<string|null>(null),[review,setReview]=useState<any>(null),[attempts,setAttempts]=useState<any[]>([]),[members,setMembers]=useState<any[]>([]),[roster,setRoster]=useState<string[]>([]),[rosterText,setRosterText]=useState(''),[start,setStart]=useState(''),[end,setEnd]=useState(''),[policies,setPolicies]=useState<any[]>([]),[secureHistory,setSecureHistory]=useState<any[]>([]),[bank,setBank]=useState<any[]>([]),[bankType,setBankType]=useState(''),[bankDifficulty,setBankDifficulty]=useState(''),[bankTopic,setBankTopic]=useState(''),[trash,setTrash]=useState(false),[busy,setBusy]=useState(false);
 const listRequests=useRef(new LatestRequest()).current,viewRequests=useRef(new LatestRequest()).current,rosterReads=useRef(new LatestRequest()).current;
 const [rosterReading,setRosterReading]=useState(false);
 const [reviewReady,setReviewReady]=useState(false),[viewLoading,setViewLoading]=useState(false),[secureBusy,setSecureBusy]=useState(false);
 const [regradeSelected,setRegradeSelected]=useState<string[]>([]),[regradeBusy,setRegradeBusy]=useState(false),[regradeNotice,setRegradeNotice]=useState('');
 const navigation=useContext(NavigationGuardContext),saveLock=useRef(false),original=useRef<any>(null),uploads=useRef(new Set<string>());
 const [judgeRuntimes,setJudgeRuntimes]=useState<unknown>([]);
 const unavailableQuestion=!!editing&&editing.questions.some((q:any)=>!judgeQuestionOffered(q,judgeRuntimes));
 const [uploadCount,setUploadCount]=useState(0),[bankNotice,setBankNotice]=useState('');
 const uploadState=useCallback((id:string,active:boolean)=>{if(active)uploads.current.add(id);else uploads.current.delete(id);setUploadCount(uploads.current.size);},[]);
 const editorDirty=!!editing&&editing!==original.current;
 const canLeaveEditor=()=>!saveLock.current&&!uploads.current.size&&(!editorDirty||window.confirm('考核有未保存的修改，是否放弃？'));
 useEffect(()=>navigation.register(()=>!secureBusy&&!regradeBusy&&canLeaveEditor()),[navigation,secureBusy,regradeBusy,editorDirty]);
 useEffect(()=>{
  if(!editorDirty&&!busy&&!uploadCount&&!secureBusy&&!regradeBusy)return;
  const leave=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
  window.addEventListener('beforeunload',leave);
  return()=>window.removeEventListener('beforeunload',leave);
 },[editorDirty,busy,uploadCount,secureBusy,regradeBusy]);
 useEffect(()=>{if(!loaded||initialAttemptRestored.current||!initialDestination.assessmentId)return;const item=items.find(value=>value.id===initialDestination.assessmentId);if(!item){initialAttemptRestored.current=true;setError('指定考核已不可访问。');return;}if(!initialDestination.attemptId){initialAttemptRestored.current=true;void inspect(item,false);return;}const controller=new AbortController();void request(`/assessments/${item.id}/attempts`,'GET',undefined,controller.signal).then(value=>{if(controller.signal.aborted)return;initialAttemptRestored.current=true;if(value.items.some((entry:any)=>entry.id===initialDestination.attemptId)){setReview(item);setAttempt(initialDestination.attemptId!);}else setError('指定作答已不可访问。');}).catch(e=>{if(!controller.signal.aborted){initialAttemptRestored.current=true;setError(e.message);}});return()=>controller.abort();},[loaded,items,initialDestination]);
 const eligibleRegrade=attempts.filter(a=>a.status!=='working');
 const selectedRoster=useMemo(()=>new Set(roster),[roster]);
 useEffect(()=>()=>{listRequests.cancel();viewRequests.cancel();rosterReads.cancel();},[listRequests,viewRequests,rosterReads]);
 async function load(){
  const token=listRequests.begin();
  try{const value=await request(`/classes/${classId}/assessments?include_deleted=${trash}`,'GET',undefined,token.signal);if(listRequests.isCurrent(token)){setItems(value.items);setJudgeRuntimes(value.judge_runtimes);setLoaded(true);}}
  catch(e){if(listRequests.isCurrent(token))setError((e as Error).message);}
 }
 useEffect(()=>{setLoaded(false);void load();return()=>listRequests.cancel();},[classId,trash]);
 function closeView(){
  onRouteAssessment?.(target||undefined);
  setBankNotice('');setSaveError('');original.current=null;setRegradeNotice('');setRegradeSelected([]);viewRequests.cancel();rosterReads.cancel();setRosterReading(false);setReview(null);setEditing(null);setViewLoading(false);setReviewReady(false);setSecureBusy(false);setError('');
 }
 async function inspect(item:any,updateRoute=true){
  if(updateRoute)onRouteAssessment?.(item.id,undefined,true);
  const token=viewRequests.begin();
  setError('');setEditing(null);setReview(item);setReviewReady(false);setViewLoading(true);setSecureBusy(false);
  setRegradeSelected([]);setAttempts([]);setMembers([]);setPolicies([]);setSecureHistory([]);setRoster([]);rosterReads.cancel();setRosterReading(false);setRosterText('');setStart('');setEnd('');
  try{
   const secureExam=canSecure&&item.mode==='exam';
   const [attemptData,memberData,secureData]=await Promise.all([
    (!manage||canReview)?request(`/assessments/${item.id}/attempts`,'GET',undefined,token.signal):Promise.resolve({items:[]}),
    secureExam?request(`/classes/${classId}/members`,'GET',undefined,token.signal):Promise.resolve({items:[]}),
    secureExam?request(`/assessments/${item.id}/secure`,'GET',undefined,token.signal):Promise.resolve({items:[],history:[]})
   ]);
   if(!viewRequests.isCurrent(token))return;
   const eligible=memberData.items.filter((member:any)=>member.role==='student'&&member.status==='active');
   setAttempts(attemptData.items);setMembers(eligible);setPolicies(secureData.items);setSecureHistory(secureData.history||[]);
   const policy=secureData.items.find((value:any)=>value.enabled);
   if(policy){
    const ids=new Set(eligible.map((member:any)=>member.id));
    setRoster(policy.participants.filter((id:string)=>ids.has(id)));
    setStart(localDate(policy.starts_at));setEnd(localDate(policy.ends_at));
   }
   setReviewReady(true);
  }catch(e){if(viewRequests.isCurrent(token))setError((e as Error).message);}
  finally{if(viewRequests.isCurrent(token))setViewLoading(false);}
 }
 async function regradeBatch(all:boolean){
  const item=review,token=viewRequests.current();
  if(!item||!manage||!permitted('class.grade.write')||!reviewReady||regradeBusy||(!all&&!regradeSelected.length))return;
  const count=all?eligibleRegrade.length:regradeSelected.length;
  if(!window.confirm(`确认对 ${count} 份已提交作答重新评分？已保存的人工评分将保留，编程题将重新进入判题队列。`))return;
  setRegradeBusy(true);setRegradeNotice('');setError('');
  try{
   const result=await request<{regraded:number;skipped:number;queued_jobs:number}>(`/assessments/${item.id}/regrade`,'POST',all?{scope:'all'}:{scope:'selected',attempt_ids:regradeSelected});
   if(viewRequests.isCurrent(token)){await inspect(item);setRegradeNotice(`已重新评分 ${result.regraded} 份作答，跳过 ${result.skipped} 份未提交作答，${result.queued_jobs} 个编程题等待判题。`);}
  }catch(e){if(viewRequests.isCurrent(token))setError((e as Error).message);}
  finally{setRegradeBusy(false);}
 }
 async function edit(id?:string){
  const token=viewRequests.begin();
  setError('');setSaveError('');setReview(null);setEditing(null);setViewLoading(true);
  try{
   const [draft,questions]=await Promise.all([
    id?request(`/assessments/${id}`,'GET',undefined,token.signal):Promise.resolve(defaults()),
    permitted('class.question.read')?request(`/classes/${classId}/questions`,'GET',undefined,token.signal):Promise.resolve({items:[]})
   ]);
   if(viewRequests.isCurrent(token)){original.current=draft;setEditing(draft);setBankNotice('');setBankType('');setBankDifficulty('');setBankTopic('');setBank(questions.items);if('judge_runtimes' in questions)setJudgeRuntimes(questions.judge_runtimes);}
  }catch(e){if(viewRequests.isCurrent(token))setError((e as Error).message);}
  finally{if(viewRequests.isCurrent(token))setViewLoading(false);}
 }
 async function saveAssessment(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(saveLock.current||uploads.current.size)return;
  saveLock.current=true;const token=viewRequests.current();
  setBusy(true);setError('');setSaveError('');
  try{
   await request(editing.id?`/assessments/${editing.id}`:`/classes/${classId}/assessments`,editing.id?'PATCH':'POST',editing);
   if(viewRequests.isCurrent(token)){closeView();await load();}
  }catch(e){
   if(viewRequests.isCurrent(token))setSaveError(e instanceof Error&&e.message?e.message:'保存未完成，请重试。');
  }finally{saveLock.current=false;setBusy(false);}
 }
 async function changeSecure(enabled:boolean){
  const token=viewRequests.current(),item=review;
  if(!item||!reviewReady||secureBusy||(enabled&&rosterReading)||!viewRequests.isCurrent(token))return;
  setSecureBusy(true);setError('');
  try{
   const body=enabled?{enabled:true,participants:roster,starts_at:start?new Date(start).toISOString():null,ends_at:new Date(end).toISOString()}:{enabled:false};
   await request(`/assessments/${item.id}/secure`,'POST',body);
   if(viewRequests.isCurrent(token))await inspect(item);
  }catch(e){if(viewRequests.isCurrent(token))setError((e as Error).message);}
  finally{if(viewRequests.isCurrent(token))setSecureBusy(false);}
 }
 async function readRosterFile(file?:File){
  if(!file||busy||secureBusy||!canSecure||review?.mode!=='exam'||!reviewReady)return;
  const view=viewRequests.current(),read=rosterReads.begin();setRosterReading(true);setError('');
  const isCurrent=()=>viewRequests.isCurrent(view)&&rosterReads.isCurrent(read);
  try{const value=await file.text();if(isCurrent())setRosterText(value);}
  catch(error){if(isCurrent())setError(error instanceof Error&&error.message?error.message:'无法读取名单文件。');}
  finally{if(isCurrent())setRosterReading(false);}
 }
 function editRosterText(value:string){rosterReads.cancel();setRosterReading(false);setRosterText(value);}
 function importRoster(){
  if(rosterReading)return;
  const {selected,unknown,ambiguous}=resolveRoster(rosterText,members);
  if(unknown.length||ambiguous.length){
   setError([unknown.length?`以下学号或机构账号不在当前教学班有效学生名单中：${unknown.join('、')}`:'',ambiguous.length?`以下标识对应多名学生，请改用唯一机构账号：${ambiguous.join('、')}`:''].filter(Boolean).join('；'));return;
  }
  setError('');setRoster(selected);
 }
 const updateQuestion=useCallback((value:any)=>setEditing((current:any)=>current?{...current,questions:current.questions.map((q:any)=>q.id===value.id?value:q)}:current),[]);
 const removeQuestion=useCallback((id:string)=>setEditing((current:any)=>current?{...current,questions:current.questions.filter((q:any)=>q.id!==id)}:current),[]);
 const bankTopics=Array.from(new Set<string>(bank.flatMap(item=>(item.spec||item).topics||[]))).sort((a,b)=>a.localeCompare(b,'zh-CN'));
 const filteredBank=bank.filter(item=>{const q=item.spec||item;return (!bankType||q.type===bankType)&&(!bankDifficulty||(q.difficulty||'medium')===bankDifficulty)&&(!bankTopic||(q.topics||[]).includes(bankTopic));});
 if(trial&&canEdit)return <Attempt id={trial.id} trial={trial} assistantEnabled={false} onBack={()=>setTrial(null)}/>;
 if(attempt)return <Attempt id={attempt} classId={classId} userId={userId} permissions={permissions} assistantEnabled={assistantEnabled} onBack={()=>{setAttempt(null);onRouteAssessment?.(review?.id||target||undefined,undefined,!!review);void load();if(review)void inspect(review);}}/>;
 return <><ErrorMessage message={error&&!manage&&review?.mode==='exam'?'操作未完成，请重试或联系教师。':error}/><div className="section-actions"><h2>作业、实验与考试</h2>{manage&&!editing&&!review&&<div className="actions"><label className="checkbox"><input type="checkbox" checked={trash} onChange={e=>setTrash(e.target.checked)}/>显示回收站内容</label>{canEdit&&<button onClick={()=>void edit()}>创建作业、实验或考试</button>}</div>}</div>
 {editing?<form className="assessment-author-form" onSubmit={saveAssessment}><fieldset className="workspace-fieldset" disabled={busy}><Panel title={editing.id?'编辑作业、实验或考试':'创建作业、实验或考试'}><h3>1. 作业信息</h3><label>标题<input required value={editing.title} onChange={e=>setEditing({...editing,title:e.target.value})}/></label><div className="form-grid assessment-compact-fields"><label>类型<select value={editing.mode} onChange={e=>{const mode=e.target.value;setEditing({...editing,mode,config:{...editing.config,...modeDefaults(mode)}});}}><option value="homework">作业</option><option value="lab">实验</option><option value="exam">考试</option></select></label><label>{editing.mode==='exam'?'作答时长（分钟）':'单次作答时长（分钟，可留空）'}<input type="number" min={1} max={43200} required={editing.mode==='exam'} value={editing.config.duration_minutes??''} onChange={e=>setEditing({...editing,config:{...editing.config,duration_minutes:e.target.value?Number(e.target.value):null}})}/></label><label>最多作答次数<input type="number" min={1} max={1000} value={editing.config.max_attempts} onChange={e=>setEditing({...editing,config:{...editing.config,max_attempts:Number(e.target.value)}})}/></label></div><h3>2. 开放时间与成绩</h3><div className="form-grid assessment-compact-fields">{[['opens_at','开放时间'],['closes_at','正常截止时间'],['answer_release_at','答案公布时间']].map(([key,label])=><label key={key}>{label}<input type="datetime-local" value={editing.config[key]?localDate(editing.config[key]):''} onChange={e=>setEditing({...editing,config:{...editing.config,[key]:e.target.value?new Date(e.target.value).toISOString():null}})}/></label>)}{editing.config.allow_late&&<label>迟交截止时间<input required type="datetime-local" value={editing.config.late_until?localDate(editing.config.late_until):''} onChange={e=>setEditing({...editing,config:{...editing.config,late_until:e.target.value?new Date(e.target.value).toISOString():null}})}/></label>}<label>多次成绩策略<select value={editing.config.score_policy||'highest'} onChange={e=>setEditing({...editing,config:{...editing.config,score_policy:e.target.value}})}><option value="highest">最高成绩</option><option value="latest">最近一次成绩</option></select></label></div><div className="check-grid assessment-compact-fields">{[['release_scores','公布评分'],['allow_late','允许迟交']].map(([key,label])=><label key={key} className="checkbox"><input type="checkbox" checked={!!(editing.config[key]??(editing.mode==='exam'&&['restrict_browser','disable_copy_paste','require_fullscreen','single_session','shuffle_questions','shuffle_options'].includes(key)))} onChange={e=>setEditing({...editing,config:{...editing.config,[key]:e.target.checked,...(key==='allow_late'&&!e.target.checked?{late_until:null}:{})}})}/>{label}</label>)}</div><details className="form-stage"><summary>组卷与考试限制<small>按需调整随机抽题、顺序、会话和剪贴板限制；收起不会清除设置。</small></summary><label>随机抽题数（留空取全部）<input type="number" min={1} max={editing.questions.length} value={editing.config.random_count||''} onChange={e=>setEditing({...editing,config:{...editing.config,random_count:e.target.value?Number(e.target.value):null}})}/></label><div className="check-grid assessment-compact-fields">{[['shuffle_questions','打乱题目顺序'],['shuffle_options','打乱选项顺序'],['single_session','仅限一个登录会话作答'],['disable_copy_paste','禁用复制粘贴'],['require_fullscreen','要求全屏作答'],['restrict_browser','限制浏览器操作及教学空间访问']].map(([key,label])=><label key={key} className="checkbox"><input type="checkbox" checked={!!(editing.config[key]??(editing.mode==='exam'&&['restrict_browser','disable_copy_paste','require_fullscreen','single_session','shuffle_questions','shuffle_options'].includes(key)))} onChange={e=>setEditing({...editing,config:{...editing.config,[key]:e.target.checked,...(key==='allow_late'&&!e.target.checked?{late_until:null}:{})}})}/>{label}</label>)}</div></details><details className="form-stage"><summary>给学生的作答说明（可选）</summary><DescriptionEditor label="说明" disabled={busy} value={editing.config.instructions} onChange={instructions=>setEditing((current:any)=>current&&({...current,config:{...current.config,instructions}}))}/></details><label className="checkbox"><input type="checkbox" checked={editing.published} disabled={!editing.published&&unavailableQuestion} onChange={e=>setEditing({...editing,published:e.target.checked})}/>发布给学生</label>{unavailableQuestion&&<p className="notice" role="status">有题目使用暂不可用的判题环境。历史配置不变，发布前需选择可用环境。</p>}</Panel><Panel title="题目"><h3>3. 题目与分值</h3>{editing.questions.map((q:any,index:number)=><div key={q.id} className="question-entry"><div className="question-number">第 {index+1} 题</div><QuestionEditor historyContext={'assessment:'+classId+':'+(editing.id??'draft')} semanticAssessment={editing.editor_gateway_enabled?editing.id:undefined} classId={classId} value={q} judgeRuntimes={judgeRuntimes} disabled={busy} onUploadStateChange={uploadState} onChange={updateQuestion} onRemove={removeQuestion}/>{permitted('class.question.write')&&permitted('class.question.read')&&<button className="text-button" type="button" disabled={busy||uploadCount>0} onClick={async()=>{if(saveLock.current||uploads.current.size)return;saveLock.current=true;setBusy(true);setError('');setBankNotice('');const token=viewRequests.current();try{await request(`/classes/${classId}/questions`,'POST',q);if(!viewRequests.isCurrent(token))return;setBankNotice('题目已保存到教学班题库。');try{const value=await request(`/classes/${classId}/questions`,'GET',undefined,token?.signal);if(viewRequests.isCurrent(token))setBank(value.items);}catch(e){if(viewRequests.isCurrent(token))setError('题目已保存，但未能刷新题库：'+(e as Error).message);}}catch(e){if(viewRequests.isCurrent(token))setError((e as Error).message);}finally{saveLock.current=false;setBusy(false);}}}>保存到教学班题库</button>}</div>)}<details className="form-stage"><summary>从教学班题库选题（可选）</summary><div className="form-grid assessment-compact-fields"><label>题库题型<select value={bankType} onChange={e=>setBankType(e.target.value)}><option value="">全部题型</option><option value="single">单项选择</option><option value="multiple">多项选择</option><option value="fill">填空</option><option value="open">开放性答题</option><option value="java">Java 编程</option></select></label><label>题库难度<select value={bankDifficulty} onChange={e=>setBankDifficulty(e.target.value)}><option value="">全部难度</option><option value="easy">简单</option><option value="medium">中等</option><option value="hard">困难</option></select></label><label>题库知识点<select value={bankTopic} onChange={e=>setBankTopic(e.target.value)}><option value="">全部知识点</option>{bankTopics.map(topic=><option key={topic} value={topic}>{topic}</option>)}</select></label></div></details><div className="actions"><button type="button" className="secondary" onClick={()=>setEditing({...editing,questions:[...editing.questions,newQuestion()]})}>添加题目</button><select aria-label="从题库添加" value="" onChange={e=>{const found=filteredBank.find(q=>q.id===e.target.value);if(found)setEditing({...editing,questions:[...editing.questions,{...(found.spec||found),id:randomUuid()}]});}}><option value="">从题库添加</option>{filteredBank.map(q=>{const spec=q.spec||q;const difficulty=({easy:'简单',medium:'中等',hard:'困难'} as any)[spec.difficulty||'medium'];return <option key={q.id} value={q.id}>{difficulty} · {spec.prompt}</option>;})}</select></div></Panel></fieldset>{bankNotice&&<p className="notice" role="status">{bankNotice}</p>}{uploadCount>0&&<p className="muted" role="status">正在上传题目附件，请等待上传完成后保存。</p>}<div className="editor-actions">{saveError&&<p id={saveErrorId} className="assessment-save-error" role="alert" tabIndex={0}>{saveError}</p>}<span className="muted">共 {editing.questions.length} 题 · {editing.questions.reduce((sum:number,q:any)=>sum+Number(q.points||0),0)} 分</span><div className="actions"><button className="secondary" type="button" disabled={busy||uploadCount>0} onClick={()=>{if(canLeaveEditor())closeView();}}>取消</button><button type="submit" aria-describedby={saveError?saveErrorId:undefined} disabled={busy||uploadCount>0||!editing.questions.length||(editing.published&&unavailableQuestion)}>{busy?'正在保存…':'保存'}</button></div></div></form>:review?<><button className="text-button" disabled={regradeBusy||secureBusy} onClick={closeView}>← 返回全部作业与考试</button><Panel title={review.title}>{manage&&permitted('class.grade.write')&&reviewReady&&<><div className="section-actions"><span className="muted">已选择 {regradeSelected.length} / {eligibleRegrade.length} 份已提交作答</span><div className="actions"><button className="secondary" disabled={regradeBusy||!regradeSelected.length} onClick={()=>void regradeBatch(false)}>重新评分所选作答</button><button disabled={regradeBusy||!eligibleRegrade.length} onClick={()=>void regradeBatch(true)}>{regradeBusy?'正在处理…':'重新评分全部作答'}</button></div></div>{regradeNotice&&<p role="status" className="notice">{regradeNotice}</p>}</>}<div className="table-scroll"><table><thead><tr>{manage&&permitted('class.grade.write')&&<th><input type="checkbox" aria-label="选择全部已提交作答" disabled={regradeBusy||!eligibleRegrade.length} checked={eligibleRegrade.length>0&&eligibleRegrade.every(a=>regradeSelected.includes(a.id))} onChange={e=>setRegradeSelected(e.target.checked?eligibleRegrade.map(a=>a.id):[])}/></th>}<th>学生</th><th>状态</th><th>成绩</th>{attempts.some(a=>a.evaluation_score!=null)&&<th>综合成绩</th>}<th>提交时间</th><th>操作</th></tr></thead><tbody>{attempts.map(a=><tr key={a.id}>{manage&&permitted('class.grade.write')&&<td><input type="checkbox" aria-label={`选择 ${a.name} 的作答`} disabled={regradeBusy||a.status==='working'} checked={regradeSelected.includes(a.id)} onChange={e=>setRegradeSelected(current=>e.target.checked?[...current,a.id]:current.filter(id=>id!==a.id))}/></td>}<td><UserIdentity name={a.name} username={a.username} assetId={a.avatar_asset_id} size={32} detail={a.student_no}/></td><td>{({working:'作答中',submitted:'等待评分',graded:'已评分'} as any)[a.status]}{a.late&&<small className="pill">迟交</small>}</td><td>{a.score??'待公布或评分'}</td>{attempts.some(a=>a.evaluation_score!=null)&&<td>{a.evaluation_score??'待评价'}</td>}<td>{a.submitted_at?new Date(a.submitted_at).toLocaleString():'尚未提交'}</td><td><button className="text-button" disabled={regradeBusy} onClick={()=>{setAttempt(a.id);onRouteAssessment?.(review.id,a.id,true);}}>查看作答</button></td></tr>)}</tbody></table></div>{viewLoading?<p role="status">正在读取作答与考试设置…</p>:reviewReady&&!attempts.length?<Empty>暂无作答记录。</Empty>:null}</Panel>{manage&&permitted('class.similarity.read')&&permitted('class.similarity.write')&&reviewReady&&<SimilarityReview assessmentId={review.id} students={attempts}/>}
 {canSecure&&review.mode==='exam'&&reviewReady&&<Panel title="安全考试模式"><p className="muted">仅名单内学生可在指定时段开始考试。安全模式始终限制复制、粘贴、文件导入、浏览器操作和登录会话；全屏要求可在考试设置中调整。提交后仍需等待统一结束或教师解除。</p><div className="form-grid"><label>开始时间<input type="datetime-local" value={start} onChange={e=>setStart(e.target.value)}/></label><label>统一结束时间<input type="datetime-local" value={end} onChange={e=>setEnd(e.target.value)}/></label></div><label className="checkbox"><input type="checkbox" checked={!!members.length&&roster.length===members.length} onChange={e=>setRoster(e.target.checked?members.map(m=>m.id):[])}/>选择全部学生</label><label>按学号或机构账号导入名单<textarea aria-label="安全考试名单导入" rows={4} placeholder="每行一个学号，也可以使用逗号或空格分隔" value={rosterText} onChange={e=>editRosterText(e.target.value)}/></label><div className="actions"><UploadPicker label="读取名单文件" accept=".txt,.csv,text/plain,text/csv" compact drop={false} disabled={busy||secureBusy} onFiles={files=>void readRosterFile(files[0])}/>{rosterReading&&<span role="status">正在读取名单文件…</span>}<button type="button" className="secondary" disabled={rosterReading||!rosterText.trim()} onClick={importRoster}>校验并导入名单</button><span className="muted">已选择 {roster.length} 人</span></div><div className="check-grid">{members.map(m=><label className="checkbox" key={m.id}><input type="checkbox" checked={selectedRoster.has(m.id)} onChange={e=>setRoster(e.target.checked?[...roster,m.id]:roster.filter(id=>id!==m.id))}/><UserIdentity name={m.display_name} username={m.username} assetId={m.avatar_asset_id} size={26} detail={m.student_no}/></label>)}</div><div className="actions"><button disabled={secureBusy||rosterReading||!roster.length||!end} onClick={()=>void changeSecure(true)}>启用安全考试</button><button className="secondary" disabled={secureBusy} onClick={()=>void changeSecure(false)}>解除安全考试</button></div>{policies.map(p=><p className="muted" key={p.id}>{p.enabled?'已启用':'已解除'} · {p.participants.length} 人 · {new Date(p.starts_at).toLocaleString()} 至 {new Date(p.ends_at).toLocaleString()}</p>)}{secureHistory.length>0&&<><h3>安全考试操作历史</h3><div className="table-scroll"><table aria-label="安全考试操作历史"><thead><tr><th>操作</th><th>操作人</th><th>时间</th><th>范围</th></tr></thead><tbody>{secureHistory.map(entry=><tr key={entry.id}><td>{entry.action==='secure_exam_enabled'?'启用安全考试':'解除安全考试'}</td><td>{entry.actor_name?<UserIdentity name={entry.actor_name} username={entry.actor_username} assetId={entry.actor_avatar_asset_id} size={32}/>:'未知用户'}</td><td>{new Date(entry.created_at).toLocaleString()}</td><td>{entry.action==='secure_exam_enabled'?`${entry.details?.participants?.length??0} 人`:`${entry.details?.policy_ids?.length??0} 项策略`}</td></tr>)}</tbody></table></div></>}</Panel>}</>:<>{target&&<div className="section-actions"><span className="muted">正在查看指定任务</span><button className="secondary" onClick={()=>{setTarget('');onRouteAssessment?.();}}>显示全部作业与考试</button></div>}{items.filter(item=>!target||item.id===target).map(item=><Panel key={item.id}><div className="section-actions"><div><span className="pill">{item.mode==='exam'?'考试':item.mode==='lab'?'实验':'作业'} · {item.deleted?'已删除':item.published?'已发布':'草稿'}</span><h3>{item.title}</h3><p className="muted">{item.question_count} 道题 · {item.config.duration_minutes?`${item.config.duration_minutes} 分钟`:'截止时间控制'} · 最多 {item.config.max_attempts??(item.mode==='exam'?1:100)} 次 · 已作答 {item.attempt_count} 次</p><p className="muted assessment-dates">开放：{displayDate(item.config.opens_at)} · 正常截止：{displayDate(item.config.closes_at)}{item.config.allow_late&&item.config.late_until?` · 迟交截止：${displayDate(item.config.late_until)}`:''}</p></div><div className="actions">{manage?<>{canEdit&&<button className="secondary" disabled={item.deleted} title={item.deleted?'恢复后可以编辑':undefined} onClick={()=>void edit(item.id)}>编辑</button>}{canEdit&&!item.deleted&&<button className="secondary" onClick={()=>void startTrial(item.id)}>教师试答</button>}{(canReview||(canSecure&&item.mode==='exam'))&&<button onClick={()=>void inspect(item)}>作答与安全模式</button>}{canEdit&&<button className="text-button" onClick={async()=>{if(!item.deleted&&!window.confirm('确定删除吗？可从已删除内容中恢复。'))return;try{await request(`/assessments/${item.id}`,'PATCH',{deleted:!item.deleted});await load();}catch(e){setError((e as Error).message);}}}>{item.deleted?'恢复':'删除'}</button>}</>:<><button className="secondary" onClick={()=>void inspect(item)}>我的作答</button><AssessmentStartButton id={item.id} label="开始或继续作答" onError={setError} onStarted={value=>{if(value.browser_restricted===true||(item.mode==='exam'&&value.browser_restricted!==false)){try{sessionStorage.setItem('smartcourse-started-exam:'+item.id,value.attempt_id);}catch{}notifyAccessModeChanged();}else{setAttempt(value.attempt_id);onRouteAssessment?.(item.id,value.attempt_id);}}}/></>}</div></div></Panel>)}{(!loaded||viewLoading)&&!error&&<Panel><p role="status">正在加载作业与考试…</p></Panel>}{loaded&&!items.some(item=>!target||item.id===target)&&<Panel><Empty>{target?'指定任务已不可见或已删除。':'暂无作业或考试。'}</Empty></Panel>}</>}
 {!permissions&&assistantEnabled&&<AskAI classId={classId} userId={userId} assessmentId={['homework','lab'].includes(review?.mode)?review.id:undefined}/>}
 </>;
}
function localDate(value:string){const date=new Date(value);return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);}
