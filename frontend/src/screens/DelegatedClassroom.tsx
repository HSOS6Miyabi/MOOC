import {useEffect,useState,useCallback} from 'react';
import {request,type ApiRequestPath,type Course,type Collection} from '../lib/api';
import {allows,useModuleFeatures} from '../lib/features';
import {PageHeading,Panel,ErrorMessage,Tabs,Empty} from '../components/ui';
import Assessments from './Assessments';
import Statistics from './Statistics';
import GradeCalculation from './GradeCalculation';
import Gradebook from '../components/Gradebook';
import Discussion from '../components/Discussion';
import CourseKnowledge from './CourseKnowledge';
import AssistantCenter from './AssistantCenter';
import TeachingWorkspace from './TeachingWorkspace';
import Construction from './Construction';
import LearningInsights from './LearningInsights';
import Evaluation from './Evaluation';
import DifySettings from '../components/DifySettings';
import ModuleSettings from '../components/ModuleSettings';
import ClassCollectionSettings from '../components/ClassCollectionSettings';
import QuestionEditor,{newQuestion} from '../components/QuestionEditor';
import LearningContent from '../components/LearningContent';
import {ClassAcademicSettings} from '../components/AcademicManagement';
type Info={id:string;name:string;description:string;archived:boolean;organization_id?:string|null;period_id?:string|null;permissions?:string[]};
type PermissionTab={id:string;label:string;codes:string[];any?:boolean;module?:string};
const tabs:PermissionTab[]=[
 {id:'assessments',label:'考核管理',codes:['class.assessment.read'],module:'assessments'},
 {id:'proctor',label:'监考',codes:['class.exam.monitor'],module:'assessments'},
 {id:'members',label:'教学班成员',codes:['class.members.read','class.members.write'],any:true},
 {id:'invites',label:'入班邀请',codes:['class.invites.read','class.invites.write'],any:true},
 {id:'statistics',label:'学习统计',codes:['class.statistics.read'],module:'statistics'},
 {id:'gradebook',label:'成绩册',codes:['class.gradebook.read'],module:'statistics'},
 {id:'grades',label:'成绩计算',codes:['class.grade_rules.read','class.grade_rules.write'],module:'statistics'},
 {id:'content',label:'课程与资料',codes:['class.content.read'],module:'content'},
 {id:'discussion',label:'讨论',codes:['class.discussion.read'],module:'discussion'},
 {id:'questions',label:'题库',codes:['class.question.read','class.question.write'],any:true,module:'assessments'},
 {id:'knowledge',label:'知识库',codes:['class.knowledge.read'],module:'knowledge'},
 {id:'dify',label:'Dify 配置',codes:['class.dify.read','class.dify.write'],module:'assistant'},
 {id:'evaluation',label:'多主体评价',codes:['class.assessment.read','class.evaluation.read'],module:'evaluation'},
 {id:'assistant',label:'AI 助教',codes:['class.assistant.read','class.assistant.write'],module:'assistant'},
 {id:'teaching',label:'教学工作台',codes:['class.teaching.read','class.teaching.write','class.teaching.apply'],module:'teaching'},
 {id:'construction',label:'建设指标',codes:['class.construction.read','class.construction.write'],module:'construction'},
 {id:'insights',label:'学情与预警',codes:['class.insights.read','class.insights.write'],module:'insights'},
 {id:'settings',label:'教学班设置',codes:['class.settings.write','class.delete'],any:true},
];
const statusLabel:Record<string,string>={active:'已加入',pending:'待审批',removed:'已移除',working:'作答中',submitted:'已提交',graded:'已评分'};
const kindLabel:Record<string,string>={single:'单选题',multiple:'多选题',fill:'填空题',open:'开放题',java:'Java 编程题'};
export default function DelegatedClassroom({classroom,userId,onBack}:{classroom:Info;userId:string;onBack:()=>void}){
 const [info,setInfo]=useState(classroom),[error,setError]=useState(''),[data,setData]=useState<any>(null),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[refresh,setRefresh]=useState(0),[username,setUsername]=useState(''),[collection,setCollection]=useState<Collection|null>(null),[course,setCourse]=useState<Course|null>(null),[dirty,setDirty]=useState(false),[question,setQuestion]=useState<any>(null),[questionId,setQuestionId]=useState(''),[inviteExpiry,setInviteExpiry]=useState(''),[inviteLimit,setInviteLimit]=useState(''),[inviteApproval,setInviteApproval]=useState(true),[newInvite,setNewInvite]=useState(''),[availableCollections,setAvailableCollections]=useState<Collection[]>([]),[linkId,setLinkId]=useState('');
 const features=useModuleFeatures(info.id);
 const codes=info.permissions??[],has=(code:string)=>codes.includes(code);
 const available=tabs.filter(t=>(t.any?t.codes.some(has):t.codes.every(has))&&(!t.module||allows(features.data,t.module)));
 const [tab,setTab]=useState('overview');
 const active=available.some(t=>t.id===tab);
 const changeDirty=useCallback((value:boolean)=>setDirty(value),[]);
 const path=!active?'':tab==='proctor'?`/classes/${info.id}/proctoring`:tab==='members'&&has('class.members.read')?`/classes/${info.id}/members`:tab==='invites'&&has('class.invites.read')?`/classes/${info.id}/invites`:tab==='content'?(collection?`/collections/${collection.id}/items?class_id=${info.id}`:`/classes/${info.id}/collections`):tab==='questions'&&has('class.question.read')?`/classes/${info.id}/questions`:'';
 async function reloadInfo(){setInfo(await request<Info>(`/classes/${info.id}`));}
 useEffect(()=>{void reloadInfo().catch(e=>setError(e.message));},[info.id]);
 useEffect(()=>{if(!active){setTab(available[0]?.id??'overview');setCollection(null);setCourse(null);setQuestion(null);}},[active,available.map(t=>t.id).join(',')]);
 useEffect(()=>{if(!path){setData(null);return;}const controller=new AbortController();setData(null);setError('');void request(path as ApiRequestPath,'GET',undefined,controller.signal).then(setData).catch(e=>{if(!controller.signal.aborted)setError(e.message);});return()=>controller.abort();},[path,refresh]);
 useEffect(()=>{if(tab==='content'&&has('class.content.link'))void request<{items:Collection[]}>('/collections').then(v=>setAvailableCollections(v.items)).catch(e=>setError(e.message));},[tab,info.id,refresh,codes.join(',')]);
 useEffect(()=>{if(!dirty&&!question)return;const guard=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',guard);return()=>window.removeEventListener('beforeunload',guard);},[dirty,question]);
 function changeTab(next:string){if(next===tab||busy)return;if((dirty||question)&&!window.confirm('当前页面有未保存的修改，是否离开？'))return;setTab(next);setDirty(false);setQuestion(null);setCollection(null);setCourse(null);setNotice('');}
 async function mutate(path:ApiRequestPath,method:string,body:unknown,message:string){if(busy)return false;setBusy(true);setError('');try{await request(path,method,body);setNotice(message);setRefresh(x=>x+1);return true;}catch(e){setError((e as Error).message);return false;}finally{setBusy(false);}}
 async function openKnowledge(collectionId:string,itemId:string){if(!has('class.content.read'))throw new Error('当前角色没有查看原始课程内容的权限。');const [collections,items]=await Promise.all([request<{items:Collection[]}>(`/classes/${info.id}/collections`),request<{items:Course[]}>(`/collections/${collectionId}/items?class_id=${info.id}`)]);const selected=collections.items.find(c=>c.id===collectionId),item=items.items.find(c=>c.id===itemId);if(!selected||!item)throw new Error('该教学内容目前不可访问。');setTab('content');setCollection(selected);setCourse(item);}
 const rows=Array.isArray(data)?data:data?.items;
 return <><PageHeading eyebrow="CLASSROOM" title={info.name} description="授权管理空间"><button className="secondary" disabled={busy} onClick={()=>{if(!(dirty||question)||window.confirm('当前页面有未保存的修改，是否离开？'))onBack();}}>返回教学班列表</button></PageHeading><ErrorMessage message={error}/>{notice&&<p role="status" className="notice">{notice}</p>}{available.length>0?<Tabs wrap disabled={busy} value={tab} onChange={changeTab} tabs={available}/>:features.isLoading?<p role="status">正在读取教学班功能配置…</p>:<Empty>当前角色没有可在此教学班办理的业务。</Empty>}
 {active&&tab==='assessments'&&<Assessments classId={info.id} manage userId={userId} permissions={codes} assistantEnabled={false}/>}
 {active&&tab==='statistics'&&<Statistics classId={info.id} manage permissions={codes} onDirtyChange={changeDirty}/>}
 {active&&tab==='gradebook'&&<Gradebook classId={info.id} permissions={codes}/>}
 {active&&tab==='grades'&&<GradeCalculation classId={info.id} onDirtyChange={changeDirty}/>}
 {active&&tab==='discussion'&&<Panel><Discussion classId={info.id} userId={userId} manage={has('class.discussion.moderate')} compose={false}/></Panel>}
 {active&&tab==='knowledge'&&<CourseKnowledge classId={info.id} manage={has('class.knowledge.write')} manageDify={has('class.dify.read')&&has('class.dify.write')} onOpenItem={openKnowledge}/>}
 {active&&tab==='evaluation'&&<Evaluation classId={info.id} manage={has('class.evaluation.write')} onDirtyChange={changeDirty}/>}
 {active&&tab==='dify'&&<DifySettings classId={info.id}/>}
 {active&&tab==='assistant'&&<AssistantCenter classId={info.id} onDirtyChange={changeDirty}/>}
 {active&&tab==='teaching'&&<TeachingWorkspace classId={info.id} onDirtyChange={changeDirty}/>}
 {active&&tab==='construction'&&<Construction classId={info.id}/>}
 {active&&tab==='insights'&&<LearningInsights classId={info.id}/>}
 {active&&tab==='settings'&&<>{has('class.settings.write')&&<><Panel title="基本信息"><form onSubmit={e=>{e.preventDefault();void mutate(`/classes/${info.id}/settings`,'PATCH',{name:info.name,description:info.description,archived:info.archived},'教学班设置已保存。');}}><label>名称<input required value={info.name} onChange={e=>setInfo({...info,name:e.target.value})}/></label><label>介绍<textarea value={info.description} onChange={e=>setInfo({...info,description:e.target.value})}/></label><label className="checkbox"><input type="checkbox" checked={info.archived} onChange={e=>setInfo({...info,archived:e.target.checked})}/>归档</label><button disabled={busy}>保存</button></form></Panel><ModuleSettings classId={info.id}/><ClassAcademicSettings classroom={info} owner={false} onChange={()=>void reloadInfo()} onBack={onBack}/></>}{has('class.delete')&&<Panel title="删除教学班"><button disabled={busy} onClick={async()=>{if(!window.confirm('确定删除该教学班？'))return;if(await mutate(`/classes/${info.id}/delete`,'POST',{},'教学班已删除。'))onBack();}}>删除教学班</button></Panel>}</>}
 {active&&tab==='members'&&<Panel title="教学班成员">{has('class.members.write')&&<form onSubmit={async e=>{e.preventDefault();if(await mutate(`/classes/${info.id}/members`,'POST',{username:username.trim(),role:'student'},'学生成员已保存。'))setUsername('');}}><label>学生账号<input required value={username} onChange={e=>setUsername(e.target.value)}/></label><button disabled={busy||!username.trim()}>添加学生</button></form>}{Array.isArray(rows)&&<div className="table-scroll"><table><thead><tr><th>姓名</th><th>账号</th><th>身份</th><th>状态</th>{has('class.members.write')&&<th>操作</th>}</tr></thead><tbody>{rows.map((r:any)=><tr key={r.id??r.user_id}><td>{r.display_name}</td><td>{r.username}</td><td>{r.role==='student'?'学生':'教师'}</td><td>{statusLabel[r.status]??r.status}</td>{has('class.members.write')&&<td>{r.role==='student'&&r.id!==userId&&<button disabled={busy} className="text-button" onClick={()=>{const status=r.status==='active'?'removed':'active';if(window.confirm(status==='removed'?'确定移除该学生？':'确认学生入班？'))void mutate(`/classes/${info.id}/members`,'POST',{username:r.username,role:'student',status},'成员状态已保存。');}}>{r.status==='active'?'移除':r.status==='pending'?'批准':'恢复'}</button>}</td>}</tr>)}</tbody></table></div>}</Panel>}
 {active&&tab==='invites'&&<Panel title="入班邀请">{has('class.invites.write')&&<form onSubmit={async e=>{e.preventDefault();setBusy(true);try{const result=await request<{url:string}>(`/classes/${info.id}/invites`,'POST',{expires_at:inviteExpiry?new Date(inviteExpiry).toISOString():null,max_uses:inviteLimit?Number(inviteLimit):null,approval:inviteApproval});setNewInvite(result.url);setRefresh(x=>x+1);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}><div className="form-grid"><label>到期时间<input type="datetime-local" value={inviteExpiry} onChange={e=>setInviteExpiry(e.target.value)}/></label><label>使用人数上限<input type="number" min={1} value={inviteLimit} onChange={e=>setInviteLimit(e.target.value)}/></label><label className="checkbox"><input type="checkbox" checked={inviteApproval} onChange={e=>setInviteApproval(e.target.checked)}/>入班需要审批</label></div><button disabled={busy}>生成入班链接</button></form>}{newInvite&&<label>新入班链接<input readOnly value={newInvite} onFocus={e=>e.target.select()}/></label>}{Array.isArray(rows)&&<div className="table-scroll"><table><thead><tr><th>入班链接</th><th>已使用</th><th>到期时间</th><th>审批</th><th>状态</th>{has('class.invites.write')&&<th>操作</th>}</tr></thead><tbody>{rows.map((r:any)=><tr key={r.token}><td><a href={'/join/'+r.token} target="_blank" rel="noreferrer">打开链接</a></td><td>{r.uses} / {r.max_uses??'不限'}</td><td>{r.expires_at?new Date(r.expires_at).toLocaleString():'不限'}</td><td>{r.approval?'需要':'无需'}</td><td>{r.enabled?'已启用':'已停用'}</td>{has('class.invites.write')&&<td><button className="text-button" disabled={busy} onClick={()=>void mutate(`/classes/${info.id}/invites/${r.token}`,'PATCH',{enabled:!r.enabled},'邀请状态已保存。')}>{r.enabled?'停用':'启用'}</button></td>}</tr>)}</tbody></table></div>}</Panel>}
 {active&&tab==='proctor'&&<Panel title="考试监考"><div className="actions"><button className="secondary" onClick={()=>setRefresh(x=>x+1)}>刷新考试状态</button></div><div className="table-scroll"><table><thead><tr><th>考试</th><th>考生</th><th>状态</th><th>异常记录</th><th>最近事件</th>{has('class.exam.reset')&&<th>操作</th>}</tr></thead><tbody>{Array.isArray(rows)&&rows.map((r:any)=><tr key={r.id}><td>{r.title}</td><td>{r.display_name}<small>{r.username}</small></td><td>{statusLabel[r.status]??r.status}</td><td>{r.event_count}</td><td>{r.last_event??'—'}</td>{has('class.exam.reset')&&<td><button className="text-button" disabled={busy||r.status!=='working'} onClick={()=>{if(window.confirm('解除该考生的原作答会话？'))void mutate(`/attempts/${r.id}/reset-session`,'POST',{},'作答会话已重置。');}}>重置作答会话</button></td>}</tr>)}</tbody></table></div>{Array.isArray(rows)&&!rows.length&&<Empty>暂无考试作答记录。</Empty>}</Panel>}
 {active&&tab==='content'&&<Panel title={collection?collection.name:'课程与资料'}>{collection&&<button className="secondary" onClick={()=>{setCollection(null);setCourse(null);}}>返回集合</button>}{!collection&&has('class.content.link')&&<form onSubmit={e=>{e.preventDefault();void mutate(`/classes/${info.id}/collections`,'POST',{collection_id:linkId},'集合已关联。');}}><label>关联集合<select value={linkId} required onChange={e=>setLinkId(e.target.value)}><option value="">请选择集合</option>{availableCollections.filter(c=>!rows?.some((r:Collection)=>r.id===c.id)).map(c=><option value={c.id} key={c.id}>{c.name}</option>)}</select></label><button disabled={busy||!linkId}>关联</button></form>}{collection&&has('class.content.link')&&<ClassCollectionSettings classId={info.id} collection={collection} onSaved={c=>setCollection(c)} onUnlinked={()=>{setCollection(null);setCourse(null);setRefresh(x=>x+1);}}/>}{Array.isArray(rows)&&rows.map((r:any)=><div className="section-actions" key={r.id}><span>{r.title??r.name}</span><button className="text-button" onClick={()=>{if(collection)setCourse(r);else{setCollection(r);setCourse(null);}}}>查看内容</button></div>)}{course&&collection&&<LearningContent key={course.id} course={course} classId={info.id} allowDownload={collection.allow_download!==false} trackProgress={false}/>}</Panel>}
 {active&&tab==='questions'&&<Panel title="教学班题库">{has('class.question.write')&&<button className="secondary" disabled={busy||!!question} onClick={()=>{setQuestion(newQuestion());setQuestionId('');}}>添加题目</button>}{question&&<form onSubmit={async e=>{e.preventDefault();if(await mutate((`/classes/${info.id}/questions`+(questionId?'/'+questionId:'')) as ApiRequestPath,questionId?'PATCH':'POST',question,'题目已保存。'))setQuestion(null);}}><QuestionEditor value={question} onChange={setQuestion} onRemove={()=>setQuestion(null)}/><div className="actions"><button type="button" className="secondary" onClick={()=>setQuestion(null)}>取消</button><button disabled={busy}>保存题目</button></div></form>}{Array.isArray(rows)&&<div className="table-scroll"><table><thead><tr><th>题目</th><th>题型</th><th>分值</th>{has('class.question.write')&&<th>操作</th>}</tr></thead><tbody>{rows.map((r:any)=><tr key={r.id}><td>{r.spec?.prompt}</td><td>{kindLabel[r.spec?.type]??r.spec?.type}</td><td>{r.spec?.points}</td>{has('class.question.write')&&<td><button className="text-button" disabled={busy||!!question} onClick={()=>{setQuestion({...r.spec});setQuestionId(r.id);}}>编辑</button><button className="text-button" disabled={busy||!!question} onClick={()=>{if(window.confirm('确定删除该题目？'))void mutate(`/classes/${info.id}/questions/${r.id}`,'DELETE',undefined,'题目已删除。');}}>删除</button></td>}</tr>)}</tbody></table></div>}</Panel>}
 {path&&!data&&!error&&<p role="status">正在加载…</p>}</>;
}
