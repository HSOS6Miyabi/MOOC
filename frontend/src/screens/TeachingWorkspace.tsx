import {effectiveEffort,ReasoningEffortControl,ReasoningDisclosure,ThinkingStatus,type ReasoningEffort} from '../components/AiReasoning';
import {useContext,useEffect,useRef,useState} from 'react';
import {NavigationGuardContext} from '../lib/navigationGuard';
import {BookOpen,ClipboardList,Download,FileText,Lightbulb,Presentation,Sparkles} from 'lucide-react';
import {request,type ApiRequestPath} from '../lib/api';
import {Panel,ErrorMessage,Empty} from '../components/ui';
import {ResizableCourseText} from '../components/EmbeddedViewportResize';
import QuestionEditor,{newQuestion} from '../components/QuestionEditor';

const tools=[
 {id:'lesson',name:'教案设计',description:'教学目标、重难点、课堂安排与评价',Icon:BookOpen},
 {id:'slides',name:'课件生成',description:'逐页课件、例题、讲解备注与练习',Icon:Presentation},
 {id:'questions',name:'题库生成',description:'选择题、填空题、开放性题目及解析',Icon:ClipboardList},
 {id:'activity',name:'教学活动设计',description:'分组、项目任务、活动流程与评价',Icon:Lightbulb},
 {id:'report',name:'学情分析报告',description:'根据指定期间的班级汇总数据生成报告',Icon:FileText}
];
type Draft={id:string;kind:string;title:string;body:string;version:number;applied:Record<string,unknown>|null;updated_at:string;context?:{reasoning?:string;sources?:{id:string;title:string}[];report?:{from:string;until:string;statistics:Record<string,number|null>}}};
type Workspace={judge_runtimes?:unknown;reasoning_efforts?:ReasoningEffort[];items:Draft[];sources:{id:string;title:string;collection:string}[];collections:{id:string;name:string;published:boolean;can_manage:boolean}[];configured:boolean};
const dateString=(d:Date)=>d.toISOString().slice(0,10);
function download(name:string,content:string,type='text/plain;charset=utf-8'){
 const a=document.createElement('a'),url=URL.createObjectURL(new Blob([content],{type}));
 a.href=url;a.download=name.replace(/[\\/:*?"<>|]/g,'_');a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
const escapeHtml=(value:string)=>value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
function slides(body:string){return body.split(/(?=^##\s)/m).map(s=>s.trim()).filter(Boolean);}
function presentation(title:string,body:string[]){
 const sections=body.map(section=>'<section>'+section+'</section>').join('');
 return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;"><title>'+escapeHtml(title)+'</title><style>body{font:24px/1.6 system-ui,sans-serif;background:#eef2f7;margin:0;color:#182b43}section{max-width:1100px;min-height:65vh;box-sizing:border-box;margin:24px auto;padding:48px;background:white;border-radius:16px;break-after:page}h2{margin-top:0;color:#1748a6;font-size:1.55em}pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere;background:#f1f5f9;padding:1em;border-radius:8px}table{border-collapse:collapse;width:100%;font-size:.8em}td,th{padding:.4em;border:1px solid #dce5ef}@media(max-width:700px){section{padding:24px;font-size:18px}}@media print{body{background:white}section{margin:0;min-height:90vh;border-radius:0}}</style>'+sections+'</html>';
}
const names:Record<string,string>={attendance_expected:'考勤应到人次',attendance_present:'出勤人次',attendance_absent:'缺勤人次',attendance_pct:'出勤率（%）',students:'当前有效学生',active_students:'报告期活跃学生',learning_seconds:'学习秒数',scored_submissions:'有成绩的提交数',scored_students:'有成绩的学生',mean_score_percent:'平均得分百分比',discussion_posts:'讨论发言数'};
export default function TeachingWorkspace({classId,onDirtyChange,readOnly=false,canApply=true}:{classId:string;onDirtyChange?:(value:boolean)=>void;readOnly?:boolean;canApply?:boolean}){
 const endpoint='/classes/'+classId+'/teaching-drafts';
 const api=<T,>(suffix='',method='GET',body?:unknown)=>request<T>((endpoint+suffix) as ApiRequestPath,method,body);
 const [data,setData]=useState<Workspace|null>(null),[kind,setKind]=useState('lesson'),[title,setTitle]=useState(''),[instructions,setInstructions]=useState(''),[sourceIds,setSourceIds]=useState<string[]>([]),[sourceSearch,setSourceSearch]=useState(''),[from,setFrom]=useState(dateString(new Date(Date.now()-30*86400000))),[until,setUntil]=useState(dateString(new Date())),[draft,setDraft]=useState<Draft|null>(null),[saved,setSaved]=useState<Draft|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[search,setSearch]=useState(''),[filter,setFilter]=useState(''),[destination,setDestination]=useState(''),[chapter,setChapter]=useState(''),[confirmed,setConfirmed]=useState(false),[preview,setPreview]=useState(false),[rendered,setRendered]=useState<string[]>([]);
 const [effort,setEffort]=useState<ReasoningEffort>('off'),[generating,setGenerating]=useState(false);
 const dirty=!!draft&&!!saved&&(draft.title!==saved.title||draft.body!==saved.body);
 const editorRef=useRef<HTMLDivElement>(null),operationLock=useRef(false),navigation=useContext(NavigationGuardContext);
 const [loadError,setLoadError]=useState(''),[loading,setLoading]=useState(true);
 const readRequest=useRef<AbortController|null>(null);
 useEffect(()=>navigation.register(()=>!operationLock.current),[navigation]);
 useEffect(()=>{onDirtyChange?.(dirty);return()=>onDirtyChange?.(false);},[dirty,onDirtyChange]);
 useEffect(()=>{if(draft?.id)editorRef.current?.scrollIntoView({block:'start',behavior:'auto'});},[draft?.id]);
 useEffect(()=>{if(!dirty&&!busy)return;const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[dirty,busy]);
 async function reload(){readRequest.current?.abort();const controller=new AbortController();readRequest.current=controller;setLoading(true);setLoadError('');try{const value=await request<Workspace>(endpoint as ApiRequestPath,'GET',undefined,controller.signal);if(!controller.signal.aborted)setData(value);}catch(e){if(!controller.signal.aborted)setLoadError((e as Error).message);}finally{if(!controller.signal.aborted)setLoading(false);}}
 useEffect(()=>{setData(null);void reload();return()=>readRequest.current?.abort();},[classId]);
 const selectDraft=(d:Draft)=>{setDraft(d);setSaved(d);setConfirmed(false);setDestination('');setChapter('');setPreview(false);};
 const canLeave=()=>!operationLock.current&&(!dirty||window.confirm('当前草稿有未保存的修改，是否放弃？'));
 async function perform(action:()=>Promise<void>){if(operationLock.current)return;operationLock.current=true;setBusy(true);setError('');setNotice('');try{await action();}catch(e){setError((e as Error).message);}finally{operationLock.current=false;setBusy(false);}}
 async function open(id:string){if(!canLeave())return;await perform(async()=>selectDraft(await api<Draft>('/'+id)));}
 async function generate(){if(readOnly||!canLeave())return;setGenerating(true);try{await perform(async()=>{selectDraft(await api<Draft>('','POST',{kind,title,instructions,source_ids:kind==='report'?[]:sourceIds,from,until,reasoning_effort:effectiveEffort(effort,data?.reasoning_efforts)}));await reload();setNotice('已生成草稿，请检查内容、修改并保存。');});}finally{setGenerating(false);}}
 async function save(){if(readOnly||!draft)return;await perform(async()=>{selectDraft(await api<Draft>('/'+draft.id,'PATCH',{title:draft.title,body:draft.body,version:draft.version}));await reload();setNotice('草稿已保存。');});}
 async function apply(){if(!canApply||!draft||dirty||!confirmed)return;await perform(async()=>{selectDraft(await api<Draft>('/'+draft.id+'/apply','POST',{version:draft.version,confirmed,collection_id:destination,chapter}));await reload();setNotice(draft.kind==='questions'?'题目已导入本教学班题库。':'已创建课程资源。共享集合的开放范围保持原有设置。');});}
 async function remove(){if(readOnly||!draft||!window.confirm('确定将此草稿移入回收站？'))return;await perform(async()=>{await api('/'+draft.id,'DELETE',{version:draft.version});setDraft(null);setSaved(null);await reload();setNotice('草稿已移入回收站。');});}
 async function renderDraft(d:Draft){return (await request<{sections:string[]}>(('/classes/'+classId+'/teaching-render') as ApiRequestPath,'POST',{sections:d.kind==='slides'?slides(d.body):[d.body]})).sections;}
 async function togglePreview(){if(!draft)return;if(preview){setPreview(false);return;}await perform(async()=>{setRendered(await renderDraft(draft));setPreview(true);});}
 async function exportSlides(){if(!draft)return;await perform(async()=>download(draft.title+'.html',presentation(draft.title,await renderDraft(draft)),'text/html;charset=utf-8'));}
 function editBody(body:string){setDraft(d=>d?{...d,body}:d);setConfirmed(false);}
 const questions:any[]=draft?.kind==='questions'?JSON.parse(draft.body).questions:[];
 const editQuestions=(items:any[])=>editBody(JSON.stringify({questions:items},null,2));
 const candidates=data?.collections.filter(c=>c.can_manage)||[];
 return <div className="teaching-workspace">
  <ErrorMessage message={error}/>{notice&&<p role="status" className="notice">{notice}</p>}
  {!readOnly&&<Panel title="AI 教师工作台">
   <p className="muted">选择教学工具、输入要求，并引用本教学班资料。生成内容仅保存在教师草稿区，经审核后才能应用。</p>
   {!data&&!loadError?<p role="status">正在加载…</p>:data&&!data.configured&&<p className="notice">AI 服务尚未配置。请联系系统管理员；已有草稿仍可编辑和导出。</p>}
   <div className="teaching-tool-grid">{tools.map(({id,name,description,Icon})=><button key={id} type="button" className={'teaching-tool '+(kind===id?'active':'')} aria-pressed={kind===id} onClick={()=>setKind(id)} disabled={busy}><Icon size={21}/><strong>{name}</strong><small>{description}</small></button>)}</div>
   <p className="teaching-selected-description muted">{tools.find(t=>t.id===kind)?.description}</p>
   <form onSubmit={e=>{e.preventDefault();void generate();}}>
    <label>生成标题<input required maxLength={200} placeholder="例如：面向对象程序设计第一章" value={title} onChange={e=>setTitle(e.target.value)} disabled={busy}/></label>
    <label>生成要求<textarea rows={5} maxLength={4000} placeholder="教学对象、课时、难度、教学目标、重点内容或题目数量等" value={instructions} onChange={e=>setInstructions(e.target.value)} disabled={busy}/></label>
    {kind==='report'&&<><div className="form-grid"><label>报告开始日期（UTC）<input required disabled={busy} type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label><label>报告结束日期（UTC）<input required disabled={busy} type="date" min={from} value={until} onChange={e=>setUntil(e.target.value)}/></label></div><p className="muted">自动统计只包含班级汇总数据。请勿在生成要求中填写学生个人身份信息或个人成绩。</p></>}
    {kind!=='report'&&<details className="workspace-details"><summary>选择参考资料（{sourceIds.length}/8）</summary><label>搜索参考资料<input value={sourceSearch} onChange={e=>setSourceSearch(e.target.value)}/></label><div className="workspace-checklist">{data?.sources.filter(s=>(s.title+' '+s.collection).toLowerCase().includes(sourceSearch.toLowerCase())).map(s=><label className="checkbox" key={s.id}><input type="checkbox" checked={sourceIds.includes(s.id)} disabled={busy||(!sourceIds.includes(s.id)&&sourceIds.length>=8)} onChange={e=>setSourceIds(ids=>e.target.checked?[...ids,s.id]:ids.filter(id=>id!==s.id))}/>{s.title} · {s.collection}</label>)}{data?.sources.length===0&&<p className="muted">尚未关联课程资源。</p>}</div></details>}
    <ReasoningEffortControl value={effort} options={data?.reasoning_efforts} onChange={setEffort} disabled={busy}/>
    <ThinkingStatus active={generating}/>
    <button type="submit" disabled={busy||loading||!!loadError||!data?.configured}><Sparkles size={16}/>{busy?'正在处理…':'生成教学草稿'}</button>
   </form>
  </Panel>}
  <div className="teaching-workspace-grid">
   <Panel title="教学草稿">{loadError&&<><ErrorMessage message={loadError}/><button type="button" className="secondary" disabled={busy||loading} onClick={()=>void reload()}>重新读取教学草稿</button></>}<div className="form-grid"><label>搜索草稿<input value={search} onChange={e=>setSearch(e.target.value)}/></label><label>类型<select value={filter} onChange={e=>setFilter(e.target.value)}><option value="">全部</option>{tools.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label></div>
    <div className="draft-list">{data?.items.filter(d=>(!filter||d.kind===filter)&&d.title.toLowerCase().includes(search.toLowerCase())).map(d=><button type="button" key={d.id} className={'draft-row '+(draft?.id===d.id?'active':'')} disabled={busy} onClick={()=>void open(d.id)}><strong>{d.title}</strong><small>{tools.find(t=>t.id===d.kind)?.name} · {d.applied?'已应用':'草稿'} · {new Date(d.updated_at).toLocaleDateString()}</small></button>)}</div>
    {!loadError&&!loading&&data?.items.length===0&&<Empty>生成的教学草稿将在此处显示。</Empty>}{!loadError&&!loading&&!!data?.items.length&&!data.items.some(d=>(!filter||d.kind===filter)&&d.title.toLowerCase().includes(search.toLowerCase()))&&<Empty>没有符合条件的教学草稿。</Empty>}
   </Panel>
   <div className="teaching-draft-editor" ref={editorRef}><Panel title={draft?'草稿编辑与审核':'选择草稿'}>
    {!draft?<Empty>生成新草稿，或选择已有草稿。</Empty>:<>
     <label>草稿标题<input maxLength={200} value={draft.title} disabled={busy||!!draft.applied||readOnly} onChange={e=>{setDraft({...draft,title:e.target.value});setConfirmed(false);}}/></label>
     <p role="status" className="muted">{draft.applied?'已应用，原始草稿保留供查看和导出。':dirty?'有未保存的修改':readOnly?'草稿已保存，可查看及导出。':'草稿已保存，可继续编辑。'}</p>
     <ReasoningDisclosure key={draft.id} reasoning={draft.context?.reasoning}/>
     {draft.context?.report&&<details className="workspace-details" open><summary>报告原始汇总数据</summary><p>{draft.context.report.from} 至 {draft.context.report.until}（UTC）</p><div className="workspace-metrics">{Object.entries(draft.context.report.statistics).map(([key,value])=><div key={key}><small>{names[key]||key}</small><strong>{value===null?'无数据':Number(value.toFixed(2)).toLocaleString()}</strong></div>)}</div></details>}
     {!!draft.context?.sources?.length&&<p className="muted">引用资料：{draft.context.sources.map(s=>s.title).join('、')}</p>}
     {draft.kind==='questions'?<fieldset disabled={busy||!!draft.applied||readOnly} className="workspace-fieldset">{questions.map((q,i)=><div key={q.id}><QuestionEditor draftMode disabled={busy||!!draft.applied||readOnly} historyContext={'construction:'+draft.id} value={q} judgeRuntimes={data?.judge_runtimes} onChange={value=>editQuestions(questions.map((v,j)=>j===i?value:v))} onRemove={()=>editQuestions(questions.filter((_,j)=>j!==i))}/><label>参考解析与评分要点<textarea rows={3} value={q.explanation||''} onChange={e=>editQuestions(questions.map((v,j)=>j===i?{...v,explanation:e.target.value}:v))}/></label></div>)}<button className="secondary" type="button" disabled={questions.length>=30} onClick={()=>editQuestions([...questions,newQuestion()])}>添加题目</button></fieldset>:<>
      <div className="section-actions"><strong>Markdown 正文</strong><button type="button" className="secondary" disabled={busy} onClick={()=>void togglePreview()}>{preview?'返回编辑':'预览内容'}</button></div>
      {preview?<div className="workspace-preview">{rendered.map((html,i)=><ResizableCourseText title={draft.title+(draft.kind==='slides'?' · 第 '+(i+1)+' 页':'')} key={i}><section className="markdown-body workspace-rendered" dangerouslySetInnerHTML={{__html:html}}/></ResizableCourseText>)}</div>:<textarea aria-label="草稿正文" rows={20} value={draft.body} disabled={busy||!!draft.applied||readOnly} onChange={e=>editBody(e.target.value)}/>}
     </>}
     <div className="actions workspace-actions">
      {!readOnly&&!draft.applied&&<button type="button" disabled={busy||!dirty||!draft.title.trim()} onClick={()=>void save()}>保存草稿</button>}
      <button type="button" className="secondary" onClick={()=>download(draft.title+(draft.kind==='questions'?'.json':'.md'),draft.body)}><Download size={16}/>导出{draft.kind==='questions'?' JSON':' Markdown'}</button>
      {draft.kind==='slides'&&<button type="button" className="secondary" disabled={busy} onClick={()=>void exportSlides()}>导出演示课件</button>}
      {!readOnly&&!draft.applied&&<button type="button" className="secondary" disabled={busy} onClick={()=>void remove()}>删除草稿</button>}
     </div>
     {canApply&&!draft.applied&&draft.kind!=='report'&&<div className="workspace-apply">
      <h3>{draft.kind==='questions'?'导入题库':'添加到课程资源'}</h3>
      {draft.kind!=='questions'&&<><label>目标集合<select disabled={busy} value={destination} onChange={e=>{setDestination(e.target.value);setConfirmed(false);}}><option value="">选择有编辑权限的关联集合</option>{candidates.map(c=><option key={c.id} value={c.id}>{c.name}（{c.published?'已发布':'未发布'}）</option>)}</select></label><label>章节或目录<input disabled={busy} maxLength={500} value={chapter} onChange={e=>setChapter(e.target.value)}/></label><p className="muted">如集合已发布，新资源可能立即对其他关联教学班可见。</p></>}
      <label className="checkbox"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={dirty||busy}/>我已审核内容及答案，确认应用此草稿。</label>
      <button type="button" disabled={busy||dirty||!confirmed||(draft.kind!=='questions'&&!destination)} onClick={()=>void apply()}>{draft.kind==='questions'?'导入本班题库':'创建课程资源'}</button>
     </div>}
    </>}
   </Panel></div>
  </div>
 </div>;
}
