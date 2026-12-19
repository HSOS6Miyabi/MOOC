import AssessmentMarkdown from '../components/AssessmentMarkdown';
import {PageSizeSelect} from '../components/AdminTableTools';
import {usePersistentPageSize} from '../lib/usePersistentPageSize';
import {UserIdentity} from '../components/UserAvatar';
import {useCallback,useEffect,useRef,useState} from 'react';
import {Download,RefreshCw} from 'lucide-react';
import {request} from '../lib/api';
import {csv} from '../lib/export';
import {Panel,ErrorMessage,Empty} from '../components/ui';
import Modal from '../components/Modal';

const keys=['teacher','self','peer','automatic'] as const;
type Source=typeof keys[number];
const labels:Record<Source,string>={teacher:'教师评价',self:'学生自评',peer:'学生互评',automatic:'智能评测'};
type Weights=Record<Source,number>;
type Policy={state:'draft'|'open'|'published'|'unavailable';version:number;weights:Weights;rubric:string[];peer_count:number;published_at?:string};
type Result={scores:Record<Source,number|null>;missing:Source[];peer_received:number;peer_expected:number;final_score:number|null;missing_as_zero:boolean};
type Target={target_id:string;name?:string;username?:string|null;avatar_asset_id?:string|null;student_no?:string;kind?:'self'|'peer';completed?:boolean;result?:Result|null};
type Data={policy:Policy;can_manage:boolean;eligible?:number;items:Target[];feedback?:{kind:Source;comment:string}[]};
type Detail={submission:{questions:any[];answers:Record<string,unknown>};kind:'teacher'|'self'|'peer';previous:{scores:number[];comment:string}|null;rubric:string[];editable:boolean};
type Assessment={id:string;title:string;mode:string;published:boolean;deleted?:boolean};
const questionTypes:Record<string,string>={single:'单选题',multiple:'多选题',fill:'填空题',open:'主观题',java:'Java 编程题'};
const statusLabel={draft:'配置阶段',open:'评价进行中',published:'已公布',unavailable:'尚未开放'};
const fmt=(value:number|null|undefined)=>value==null?'待评价':value.toFixed(2).replace(/\.00$/,'');
function ResultView({result,weights}:{result:Result;weights:Weights}){
 return <div className="evaluation-result"><div className="evaluation-total"><span>综合成绩（满分 100）</span><strong>{fmt(result.final_score)}</strong></div><div className="evaluation-components">{keys.map(key=><div key={key}><span>{labels[key]} · {weights[key]}%</span><strong>{weights[key]===0?'不计入':fmt(result.scores[key])}</strong>{key==='peer'&&weights.peer>0&&<small>{result.peer_received} / {result.peer_expected} 份</small>}</div>)}</div>{result.missing.length>0&&<p className="muted">{result.missing_as_zero?'未完成的评价按零分处理：':'尚未完成：'}{result.missing.map(k=>labels[k]).join('、')}</p>}</div>;
}
function Submission({detail}:{detail:Detail}){
 return <div className="evaluation-submission">{detail.submission.questions.map((q,index)=>{
  const answer=detail.submission.answers[q.id];
  let value:string;
  if(typeof answer==='string')value=q.options?.find((o:any)=>o.id===answer)?.text||answer;
  else if(Array.isArray(answer))value=answer.map(a=>q.options?.find((o:any)=>o.id===a)?.text||String(a)).join('、');
  else if(answer==null)value='未填写';
  else value=JSON.stringify(answer,null,2);
  return <details key={q.id} open={index===0}><summary>第 {index+1} 题 · {questionTypes[q.type]||'题目'}</summary><p className="evaluation-prompt">{q.prompt}</p><AssessmentMarkdown text={q.description}/><div className="evaluation-answer"><small>提交内容</small><pre>{value||'未填写'}</pre></div></details>;
 })}</div>;
}
function ReviewDialog({assessmentId,target,title,onClose,onSaved,readOnly=false}:{assessmentId:string;target:Target;title:string;onClose:()=>void;onSaved:()=>void;readOnly?:boolean}){
 const [detail,setDetail]=useState<Detail|null>(null),[scores,setScores]=useState<string[]>([]),[comment,setComment]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const path=`/assessments/${assessmentId}/evaluation` as const;
 const [retry,setRetry]=useState(0);
 const changed=!!detail&&(comment!==(detail.previous?.comment||'')||scores.some((score,index)=>score!==(detail.previous?String(detail.previous.scores[index]??''):'')));
 function close(){if(!busy&&(!changed||window.confirm('评价尚未保存，是否放弃修改？')))onClose();}
 useEffect(()=>{if(!changed&&!busy)return;const leave=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};window.addEventListener('beforeunload',leave);return()=>window.removeEventListener('beforeunload',leave);},[changed,busy]);
 useEffect(()=>{const controller=new AbortController();setError('');void request<Detail>(`${path}/${target.target_id}`,'GET',undefined,controller.signal).then(value=>{if(controller.signal.aborted)return;setDetail(value);setScores(value.previous?value.previous.scores.map(String):value.rubric.map(()=>''));setComment(value.previous?.comment||'');}).catch(e=>{if(!controller.signal.aborted)setError(e.message);});return()=>controller.abort();},[path,target.target_id,retry]);
 const valid=!!detail&&scores.length===detail.rubric.length&&scores.every(s=>s.trim()!==''&&Number.isFinite(Number(s))&&Number(s)>=0&&Number(s)<=100);
 async function save(){
  if(readOnly||!detail?.editable||!valid||busy)return;setBusy(true);setError('');
  try{await request(`${path}/reviews`,'POST',{target_id:target.target_id,scores:scores.map(Number),comment});onSaved();}
  catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 return <Modal title={title} onDismiss={close}><form className="dialog evaluation-review-dialog" onSubmit={e=>{e.preventDefault();void save();}}><h2>{title}</h2><ErrorMessage message={error}/>{detail?<><p className="muted">查看提交内容，按照下列评价标准独立评分。每项满分 100，取各项平均值。</p><Submission detail={detail}/><fieldset className="course-feature-fieldset" disabled={busy||readOnly||!detail.editable}><div className="evaluation-rubric">{detail.rubric.map((criterion,index)=><label key={index}>{criterion}<input type="number" min={0} max={100} step="0.01" required value={scores[index]??''} onChange={e=>setScores(old=>old.map((s,i)=>i===index?e.target.value:s))}/></label>)}</div><label>评价意见<textarea maxLength={2000} rows={4} value={comment} onChange={e=>setComment(e.target.value)} placeholder="说明优点与具体改进建议。"/></label></fieldset>{valid&&<p className="evaluation-preview-score">本次评价：<strong>{fmt(scores.reduce((sum,s)=>sum+Number(s),0)/scores.length)} 分</strong></p>}</>:error?<button type="button" className="secondary" onClick={()=>setRetry(n=>n+1)}>重新加载</button>:<p className="muted" role="status">正在读取作答内容…</p>}
 <div className="actions"><button className="secondary" type="button" disabled={busy} onClick={close}>关闭</button>{!readOnly&&detail?.editable&&<button type="submit" disabled={!valid||busy}>{busy?'正在保存…':'提交评价'}</button>}</div></form></Modal>;
}
function Activity({assessment,manage,onDirtyChange,readOnly=false}:{assessment:Assessment;manage:boolean;onDirtyChange:(value:boolean)=>void;readOnly?:boolean}){
 const [data,setData]=useState<Data|null>(null),[draft,setDraft]=useState<Policy|null>(null),[rubric,setRubric]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[target,setTarget]=useState<Target|null>(null),[targetTitle,setTargetTitle]=useState(''),[filter,setFilter]=useState(''),[page,setPage]=useState(0),[zero,setZero]=useState(false);
 const [pageSize,setPageSize]=usePersistentPageSize('evaluation-students',20);
 const path=`/assessments/${assessment.id}/evaluation` as const;
 const apply=(value:Data)=>{setData(value);setDraft(value.policy);setRubric(value.policy.rubric?.join('\n')||'');};
 const load=useCallback(async(signal?:AbortSignal)=>{
  setLoading(true);setError('');
  try{const value=await request<Data>(path,'GET',undefined,signal);if(!signal?.aborted)apply(value);}
  catch(e){if(!signal?.aborted)setError((e as Error).message);}
  finally{if(!signal?.aborted)setLoading(false);}
 },[path]);
 useEffect(()=>{const controller=new AbortController();void load(controller.signal);return()=>controller.abort();},[load]);
 const dirty=!!data&&!!draft&&(JSON.stringify(draft.weights)!==JSON.stringify(data.policy.weights)||draft.peer_count!==data.policy.peer_count||rubric!==(data.policy.rubric?.join('\n')||''));
 useEffect(()=>{onDirtyChange(dirty);return()=>onDirtyChange(false);},[dirty,onDirtyChange]);
 const sum=draft?.weights?keys.reduce((total,k)=>total+draft.weights[k],0):0;
 const valid=sum===100&&!!rubric.trim()&&!!draft&&keys.every(k=>Number.isInteger(draft.weights[k])&&draft.weights[k]>=0&&draft.weights[k]<=100);
 async function save(){
  if(readOnly||!draft||!valid||busy)return;setBusy(true);setError('');setNotice('');
  try{apply(await request<Data>(path,'PATCH',{version:draft.version,weights:draft.weights,peer_count:draft.peer_count,rubric:rubric.split('\n').map(s=>s.trim()).filter(Boolean)}));setNotice('评价设置已保存。');}
  catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 async function action(action:'open'|'reset'|'publish'){
  if(readOnly||!data||busy)return;
  const confirmText=action==='open'?'将固定已提交学生的最近一次作答并分配匿名互评任务。确定开放评价吗？':action==='reset'?'重置将删除本次自评、互评及教师评价，返回设置阶段。确定重置吗？':zero?'缺失评价将按零分处理。公布后综合成绩不可修改，确定公布吗？':'公布后综合成绩不可修改，确定公布吗？';
  if(!window.confirm(confirmText))return;
  setBusy(true);setError('');setNotice('');
  try{apply(await request<Data>(path,'POST',{action,version:data.policy.version,confirmed:true,missing_as_zero:action==='publish'&&zero}));setZero(false);setNotice(action==='open'?'评价已开放。':action==='reset'?'评价已重置。':'综合成绩已公布。');}
  catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 const openReview=(t:Target,title:string)=>{setTarget(t);setTargetTitle(title);};
 const items=data?.items.filter(item=>!manage||[item.name,item.username,item.student_no].filter(Boolean).join(' ').toLowerCase().includes(filter.trim().toLowerCase()))||[];
 const pageCount=Math.max(1,Math.ceil(items.length/pageSize)),visiblePage=Math.min(page,pageCount-1);
 useEffect(()=>{if(page!==visiblePage)setPage(visiblePage);},[page,visiblePage]);
 if(!data||!draft)return <Panel><ErrorMessage message={error}/>{loading?<p role="status" className="muted">正在读取评价…</p>:<button className="secondary" onClick={()=>void load()}>重新加载</button>}</Panel>;
 const state=data.policy.state;
 const weights=data.policy.weights;
 const own=data.items.find(i=>i.kind==='self'),peer=data.items.filter(i=>i.kind==='peer');
 const complete=data.items.filter(item=>item.result?.final_score!=null&&item.result.missing.length===0).length;
 return <div className="evaluation-activity"><ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}
 <Panel><div className="section-actions"><div><span className="pill">{statusLabel[state]}</span><h3>{assessment.title}</h3></div><button className="secondary" disabled={busy||loading||dirty} onClick={()=>void load()}><RefreshCw size={16}/>刷新</button></div>{state==='unavailable'?<Empty>教师尚未开放多主体评价。</Empty>:<p className="muted">综合成绩独立于原作业评分。各主体按百分制评分，按教师设定的权重计算。</p>}</Panel>
 {manage&&state==='draft'&&<Panel title="评价设置"><form onSubmit={e=>{e.preventDefault();void save();}}><fieldset className="course-feature-fieldset" disabled={busy||readOnly}>
 <p className="muted">设置四类主体的权重，总和必须为 100%。智能评测使用客观题及程序自动判题结果；主观题可将智能评测权重设为 0。</p>
 <div className="evaluation-weights">{keys.map(k=><label key={k}>{labels[k]}（%）<input type="number" min={0} max={100} step={1} required value={draft.weights[k]} onChange={e=>setDraft({...draft,weights:{...draft.weights,[k]:Number(e.target.value)}})}/></label>)}</div><p className={sum===100?'muted':'error'} role="status">当前权重合计：{sum}%</p>
 <label>评价标准（每行一项）<textarea rows={5} required value={rubric} onChange={e=>setRubric(e.target.value)} placeholder="知识与方法"/></label>
 <label>每名学生互评份数<input type="number" min={1} max={5} required value={draft.peer_count} disabled={draft.weights.peer===0} onChange={e=>setDraft({...draft,peer_count:Number(e.target.value)})}/></label>
 <p className="muted">作业（含迟交）截止且全部作答提交后，系统使用最近一次提交生成评价任务。互评时隐藏学生姓名，答卷中请勿填写个人身份信息。</p>
 {!readOnly&&<div className="actions"><button type="submit" disabled={!valid||busy}>{busy?'正在处理…':'保存评价设置'}</button><button type="button" className="secondary" disabled={dirty||draft.version===0||busy} onClick={()=>void action('open')}>开放评价</button></div>}
 </fieldset></form></Panel>}
 {state!=='draft'&&state!=='unavailable'&&<>
 {!manage&&own?.result&&state==='published'&&<Panel title="我的综合成绩"><ResultView result={own.result} weights={weights}/>{data.feedback?.length? <div className="evaluation-feedback"><h3>评价意见</h3>{data.feedback.map((entry,index)=><div key={index}><strong>{labels[entry.kind]}</strong><p>{entry.comment}</p></div>)}</div>:null}</Panel>}
 {(manage||state!=='published'||!own?.result)&&<Panel title="评价权重"><div className="evaluation-weight-display">{keys.map(k=><div key={k}><span>{labels[k]}</span><strong>{weights[k]}%</strong></div>)}</div></Panel>}
 {manage?<><Panel title="评价进度"><div className="course-metric-grid"><div className="course-metric"><span>提交人数</span><strong>{data.items.length} / {data.eligible}</strong></div><div className="course-metric"><span>评价已齐全</span><strong>{complete} / {data.items.length}</strong></div></div>
 <div className="section-actions"><input aria-label="搜索评价学生" placeholder="搜索姓名、账号或学号" value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}/><button className="secondary" onClick={()=>csv('多主体评价成绩',['姓名','学号',...keys.map(k=>labels[k]),'综合成绩','缺失评价'],data.items.map(i=>[i.name,i.student_no,...keys.map(k=>i.result?.scores[k]),i.result?.final_score,i.result?.missing.map(k=>labels[k]).join('、')]))}><Download size={16}/>导出 CSV</button></div>
 <div className="evaluation-student-list"><div className="evaluation-list-heading"><span>学生</span><span>综合成绩</span>{keys.map(k=><span key={k}>{labels[k]}<small>{weights[k]}%</small></span>)}<span>操作</span></div>{items.slice(visiblePage*pageSize,(visiblePage+1)*pageSize).map(item=><article className="evaluation-student" key={item.target_id}><div className="evaluation-student-name"><UserIdentity name={item.name} username={item.username} assetId={item.avatar_asset_id} size={32} detail={item.student_no}/></div><div className="evaluation-list-total"><small className="evaluation-mobile-label">综合成绩</small><strong>{fmt(item.result?.final_score)}</strong></div>{keys.map(k=><div key={k} className="evaluation-list-component"><span className="evaluation-mobile-label">{labels[k]} · {weights[k]}%</span><strong>{weights[k]===0?'不计入':fmt(item.result?.scores[k])}</strong>{k==='peer'&&weights.peer>0&&item.result&&<small>{item.result.peer_received} / {item.result.peer_expected} 份</small>}</div>)}<div className="evaluation-list-action"><button className="secondary" onClick={()=>openReview(item,'教师评价 · '+item.name)}>{state==='published'||weights.teacher===0?'查看提交':item.result?.scores.teacher==null?'填写教师评价':'修改教师评价'}</button></div>{!!item.result?.missing.length&&<div className="evaluation-list-missing">{item.result.missing_as_zero?'未完成的评价按零分处理：':'尚未完成：'}{item.result.missing.map(k=>labels[k]).join('、')}</div>}</article>)}</div>{!items.length&&<Empty>没有匹配的提交记录。</Empty>}
 <div className="workspace-pagination" role="navigation" aria-label="评价学生列表分页"><button type="button" className="secondary" disabled={visiblePage===0} onClick={()=>setPage(visiblePage-1)}>上一页</button><span aria-live="polite">{visiblePage+1} / {pageCount} 页 · {items.length} 名学生</span><button type="button" className="secondary" disabled={visiblePage+1>=pageCount} onClick={()=>setPage(visiblePage+1)}>下一页</button><PageSizeSelect pageSize={pageSize} onPageSize={size=>{setPageSize(size);setPage(0);}}/></div>
 </Panel>{!readOnly&&state==='open'&&<Panel title="公布综合成绩"><p className="muted">全部必需评价完成后可公布。若个别学生未完成评价，教师可明确选择按零分处理缺失部分，已完成的评分保持原有权重。</p><label className="checkbox"><input type="checkbox" checked={zero} onChange={e=>setZero(e.target.checked)}/>将缺失的评价按零分处理</label><div className="actions"><button disabled={busy||(!zero&&complete!==data.items.length)} onClick={()=>void action('publish')}>公布综合成绩</button><button className="secondary" disabled={busy} onClick={()=>void action('reset')}>重置评价</button></div></Panel>}</>:<><Panel title="我的评价任务">{!own?<Empty>你没有本次评价对应的提交记录。</Empty>:<><div className="evaluation-task-list">{weights.self>0&&<div className="evaluation-task"><div><strong>学生自评</strong><small>{own.completed?'已完成':'待完成'}</small></div><button className="secondary" onClick={()=>openReview(own,'学生自评')}>{state==='published'?'查看自评':own.completed?'修改自评':'开始自评'}</button></div>}{peer.map((item,index)=><div className="evaluation-task" key={item.target_id}><div><strong>匿名互评 {index+1}</strong><small>{item.completed?'已完成':'待完成'}</small></div><button className="secondary" onClick={()=>openReview(item,`匿名互评 ${index+1}`)}>{state==='published'?'查看互评':item.completed?'修改互评':'开始互评'}</button></div>)}{weights.self===0&&!peer.length&&<p className="muted">本次评价无需提交自评或互评。</p>}</div></>}</Panel></>}
 </>}
 {target&&<ReviewDialog readOnly={readOnly} assessmentId={assessment.id} target={target} title={targetTitle} onClose={()=>setTarget(null)} onSaved={()=>{setTarget(null);setNotice('评价已保存。');void load();}}/>}
 </div>;
}
export default function Evaluation({classId,manage,onDirtyChange,readOnly=false}:{classId:string;manage:boolean;onDirtyChange?:(value:boolean)=>void;readOnly?:boolean}){
 const dirty=useRef(false);
 const changeDirty=useCallback((value:boolean)=>{dirty.current=value;onDirtyChange?.(value);},[onDirtyChange]);
 const [items,setItems]=useState<Assessment[]>([]),[id,setId]=useState(''),[error,setError]=useState(''),[loading,setLoading]=useState(true);
 useEffect(()=>{const controller=new AbortController();setLoading(true);void request<{items:Assessment[]}>(`/classes/${classId}/assessments`,'GET',undefined,controller.signal).then(value=>{if(controller.signal.aborted)return;const items=value.items.filter(a=>!a.deleted&&a.mode!=='exam'&&a.published);setItems(items);setId(current=>items.some(i=>i.id===current)?current:items.length===1?items[0].id:'');}).catch(e=>{if(!controller.signal.aborted)setError(e.message);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});return()=>controller.abort();},[classId]);
 const selected=items.find(item=>item.id===id);
 return <div className="evaluation-screen"><div className="section-actions"><div><h2>多主体评价</h2><p className="muted">{manage?'配置评价标准和权重，管理评价进度并公布综合成绩。':'完成自评及匿名互评，查看已公布的综合成绩。'}</p></div></div><ErrorMessage message={error}/><Panel><label>选择作业或实验<select aria-label="选择评价作业或实验" value={id} onChange={e=>{if(!dirty.current||window.confirm('评价设置有未保存的修改，是否放弃？'))setId(e.target.value);}}><option value="">请选择</option>{items.map(a=><option value={a.id} key={a.id}>{a.title}</option>)}</select></label>{!loading&&!items.length&&<Empty>暂无已发布的作业或实验。</Empty>}</Panel>{selected&&<Activity key={selected.id} assessment={selected} manage={manage} readOnly={readOnly} onDirtyChange={changeDirty}/>}</div>;
}
