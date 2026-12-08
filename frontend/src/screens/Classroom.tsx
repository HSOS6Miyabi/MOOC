import ModuleSettings from '../components/ModuleSettings';
import {allows,useModuleFeatures} from '../lib/features';
import UserAvatar from '../components/UserAvatar';
import {useContext,useEffect,useRef,useState,lazy,useCallback} from 'react';
import {NavigationGuardContext} from '../lib/navigationGuard';
import {ArrowLeft,BookOpen,Link,Plus,Settings,Users} from 'lucide-react';
import {request,type Collection,type Course} from '../lib/api';
import {LatestRequest} from '../lib/latestRequest';
import {PageHeading,Panel,Tabs,ErrorMessage,Empty} from '../components/ui';
import Discussion from '../components/Discussion';
import LearningContent from '../components/LearningContent';
import Assessments from './Assessments';
import AskAI from '../components/AskAI';
import DifySettings from '../components/DifySettings';
import ClassCollectionSettings from '../components/ClassCollectionSettings';
import {ClassAcademicSettings} from '../components/AcademicManagement';
const LearningInsights=lazy(()=>import('./LearningInsights'));
const Statistics=lazy(()=>import('./Statistics'));
const TeachingWorkspace=lazy(()=>import('./TeachingWorkspace'));
const Construction=lazy(()=>import('./Construction'));
const CourseKnowledge=lazy(()=>import('./CourseKnowledge'));
const AssistantCenter=lazy(()=>import('./AssistantCenter'));
const Evaluation=lazy(()=>import('./Evaluation'));
type Member={id:string;username:string;display_name:string;avatar_asset_id?:string|null;role:string;status:string;student_no:string};
type Invite={token:string;enabled:boolean;expires_at:string|null;approval:boolean;uses:number;max_uses:number|null};
import DelegatedClassroom from './DelegatedClassroom';

type SettingsDraft=Pick<ClassroomInfo,'name'|'description'|'archived'|'attachment_max_mib'>;
type ClassroomInfo={id:string;name:string;description:string;archived:boolean;attachment_max_mib?:number|null;upload_max_mib?:number;owner_id:string;owner_name?:string;owner_avatar_asset_id?:string|null;my_role?:string;permissions?:string[];organization_id?:string|null;period_id?:string|null};
function MemberClassroom({classroom,userId,admin,onBack,initialTab,initialAssessmentId,initialInsightsTab,backLabel='返回教学班',onDirtyChange}:{classroom:ClassroomInfo;userId:string;admin:boolean;onBack:()=>void;initialTab?:string;initialAssessmentId?:string;initialInsightsTab?:'alerts';backLabel?:string;onDirtyChange?:(dirty:boolean)=>void}){
 const [info,setInfo]=useState(classroom),[requestedTab,setTab]=useState(initialTab??'content'),[assessmentTarget,setAssessmentTarget]=useState(initialAssessmentId??''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[collections,setCollections]=useState<Collection[]>([]),[available,setAvailable]=useState<Collection[]>([]),[selected,setSelected]=useState<Collection|null>(null),[courses,setCourses]=useState<Course[]>([]),[course,setCourse]=useState<Course|null>(null),[members,setMembers]=useState<Member[]>([]),[invites,setInvites]=useState<Invite[]>([]),[memberName,setMemberName]=useState(''),[memberRole,setMemberRole]=useState('student'),[collectionId,setCollectionId]=useState(''),[inviteSettings,setInviteSettings]=useState({approval:false,max_uses:'',expires_at:''});
 const [selectedMembers,setSelectedMembers]=useState<string[]>([]),[memberBusy,setMemberBusy]=useState(false);
 const manage=admin||info.owner_id===userId||info.my_role==='teacher';
 const featureQuery=useModuleFeatures(info.id);
 const featureEnabled=(key:string)=>allows(featureQuery.data,key);
 const tabs=[{id:'content',label:'课程与资料'},{id:'knowledge',label:'课程知识库'},{id:'discussion',label:'自由讨论'},{id:'assessments',label:'作业与考试'},{id:'statistics',label:'学习与成绩统计'},{id:'insights',label:'智慧学情'},{id:'evaluation',label:'多主体评价'},...(manage?[{id:'assistant',label:'AI 助教管理'},{id:'teaching',label:'AI 教师工作台'},{id:'construction',label:'建设指标'},{id:'members',label:'成员与入班'},{id:'settings',label:'教学班设置'}]:[])].filter(item=>['members','settings'].includes(item.id)||featureEnabled(item.id));
 const tab=tabs.some(item=>item.id===requestedTab)?requestedTab:tabs[0]?.id??'';
 useEffect(()=>{if(featureQuery.data&&tab!==requestedTab)setTab(tab);},[featureQuery.data,tab,requestedTab]);
 const [childDirty,setChildDirty]=useState(false),[settingsDraft,setSettingsDraft]=useState<SettingsDraft|null>(null),[settingsBusy,setSettingsBusy]=useState(false);
 const settingsLock=useRef(false),classMutationLock=useRef(false),loadRequests=useRef(new LatestRequest()).current,memberRequests=useRef(new LatestRequest()).current;
 const [classMutationBusy,setClassMutationBusy]=useState(false),[associationBusy,setAssociationBusy]=useState(false);
 const navigation=useContext(NavigationGuardContext);
 useEffect(()=>navigation.register(()=>!settingsLock.current&&!classMutationLock.current&&!memberBusy),[navigation,memberBusy]);
 const changeDirty=useCallback((value:boolean)=>setChildDirty(value),[]);
 const settings=settingsDraft??{name:info.name,description:info.description,archived:info.archived,attachment_max_mib:info.attachment_max_mib??null};
 const settingsDirty=!!settingsDraft&&(settingsDraft.name!==info.name||settingsDraft.description!==info.description||settingsDraft.archived!==info.archived||(settingsDraft.attachment_max_mib??null)!==(info.attachment_max_mib??null));
 const dirty=childDirty||settingsDirty||settingsBusy;
 useEffect(()=>{onDirtyChange?.(dirty);return()=>onDirtyChange?.(false);},[dirty,onDirtyChange]);
 const canNavigate=()=>navigation.check()&&!settingsBusy&&(!dirty||window.confirm('当前页面有未保存的修改，是否放弃？'));
 useEffect(()=>{if(tab!=='settings')setSettingsDraft(null);},[tab]);
 useEffect(()=>()=>{loadRequests.cancel();memberRequests.cancel();},[loadRequests,memberRequests]);
 useEffect(()=>{setInfo(previous=>({...previous,...classroom}));},[classroom]);
 async function saveSettings(e:React.FormEvent){e.preventDefault();if(settingsLock.current||!settings.name.trim())return;settingsLock.current=true;setSettingsBusy(true);setError('');setNotice('');
  try{const updated={...settings,name:settings.name.trim()};await request(`/classes/${info.id}/settings`,'PATCH',updated);loadRequests.cancel();setInfo(previous=>({...previous,...updated}));setSettingsDraft(null);setNotice('教学班设置已保存。');}
  catch(e){setError((e as Error).message);}finally{settingsLock.current=false;setSettingsBusy(false);}
 }
 async function load(){const controller=loadRequests.begin();try{const [next,content]=await Promise.all([request<ClassroomInfo>(`/classes/${info.id}`,'GET',undefined,controller.signal),featureEnabled('content')?request<{items:Collection[]}>(`/classes/${info.id}/collections`,'GET',undefined,controller.signal):Promise.resolve({items:[] as Collection[]})]);if(loadRequests.isCurrent(controller)){setInfo(next);setCollections(content.items);}}catch(e){if(loadRequests.isCurrent(controller))setError((e as Error).message);}}
 async function loadMembers(){const controller=memberRequests.begin();try{const [roster,links]=await Promise.all([request<{items:Member[]}>(`/classes/${info.id}/members`,'GET',undefined,controller.signal),request<{items:Invite[]}>(`/classes/${info.id}/invites`,'GET',undefined,controller.signal)]);if(memberRequests.isCurrent(controller)){setMembers(roster.items);setInvites(links.items);}}catch(e){if(memberRequests.isCurrent(controller))setError((e as Error).message);}}
 async function classMutation(operation:()=>Promise<void>){if(classMutationLock.current)return;classMutationLock.current=true;setClassMutationBusy(true);setError('');setNotice('');try{await operation();}catch(e){setError((e as Error).message);}finally{classMutationLock.current=false;setClassMutationBusy(false);}}
 function createInvite(){const max=inviteSettings.max_uses.trim()?Number(inviteSettings.max_uses):null;if(max!==null&&(!Number.isInteger(max)||max<1||max>2147483647)){setError('请输入有效的正整数人数上限。');return;}const expiry=inviteSettings.expires_at?new Date(inviteSettings.expires_at):null;if(expiry&&(!Number.isFinite(expiry.getTime())||expiry.getTime()<=Date.now())){setError('请选择将来的入班链接有效期。');return;}
  void classMutation(async()=>{await request(`/classes/${info.id}/invites`,'POST',{approval:inviteSettings.approval,max_uses:max,expires_at:expiry?.toISOString()??null});await loadMembers();setNotice('入班链接已创建。');});
 }
 const linkableCollections=available.filter(c=>!c.deleted&&!collections.some(link=>link.id===c.id));
 useEffect(()=>{if(featureQuery.data)void load();},[classroom.id,featureQuery.data]);
 useEffect(()=>{if(tab==='members'&&manage)void loadMembers();if(tab==='content'&&manage&&featureEnabled('content'))void request('/collections').then(data=>setAvailable(data.items)).catch(e=>setError(e.message));},[tab,manage,featureQuery.data]);
 const collectionRequests=useRef(new LatestRequest()).current;
 const [coursesLoading,setCoursesLoading]=useState(false);
 useEffect(()=>()=>collectionRequests.cancel(),[collectionRequests]);
 function closeCollection(){collectionRequests.cancel();setSelected(null);setCourse(null);setCourses([]);setCoursesLoading(false);}
 async function open(c:Collection){
  const token=collectionRequests.begin();
  setError('');setSelected(c);setCourse(null);setCourses([]);setCoursesLoading(true);
  try{const value=await request(`/collections/${c.id}/items?class_id=${info.id}`,'GET',undefined,token.signal);if(collectionRequests.isCurrent(token))setCourses(value.items);}
  catch(e){if(collectionRequests.isCurrent(token))setError((e as Error).message);}
  finally{if(collectionRequests.isCurrent(token))setCoursesLoading(false);}
 }
 async function openKnowledgeItem(collectionId:string,itemId:string){
  const collection=collections.find(c=>c.id===collectionId);if(!collection)throw new Error('资料集合已不再开放。');
  const token=collectionRequests.begin();
  try{
   const result=await request<{items:Course[]}>(`/collections/${collectionId}/items?class_id=${info.id}`,'GET',undefined,token.signal);
   if(!collectionRequests.isCurrent(token))return;
   const item=result.items.find(i=>i.id===itemId);if(!item)throw new Error('资料已不再开放。');
   setSelected(collection);setCourses(result.items);setCourse(item);setCoursesLoading(false);setTab('content');
  }catch(e){if(collectionRequests.isCurrent(token))throw e;}
 }
 async function batchMembers(rows:{username:string;role?:string;status?:string;approve_only?:boolean}[]){if(memberBusy||!rows.length)return;setMemberBusy(true);setError('');try{await request(`/classes/${info.id}/members/bulk`,'POST',{rows});setSelectedMembers([]);setMemberName('');setNotice('成员操作已完成。');await loadMembers();}catch(e){setError((e as Error).message);}finally{setMemberBusy(false);}}
 async function changeMember(member:Member,change:Partial<Member>){await batchMembers([{username:member.username,role:member.role,status:member.status,...change,...(member.status==='pending'&&change.status==='active'?{approve_only:true}:{})}]);}
 return <><PageHeading eyebrow="CLASSROOM" title={info.name} description={info.description}>{info.owner_name&&<span className="user-identity classroom-owner"><UserAvatar name={info.owner_name} assetId={info.owner_avatar_asset_id}/><span>负责人 · {info.owner_name}</span></span>}<button className="secondary" onClick={()=>{if(canNavigate())onBack();}}><ArrowLeft size={16}/>{backLabel}</button></PageHeading><Tabs wrap compact value={tab} onChange={value=>{if(value===tab)return;if(!canNavigate())return false;setChildDirty(false);setNotice('');if(coursesLoading)closeCollection();else collectionRequests.cancel();setTab(value);if(value!=='assessments')setAssessmentTarget('');setError('');}} tabs={tabs} disabled={settingsBusy||associationBusy||classMutationBusy||memberBusy}/><ErrorMessage message={error||featureQuery.error?.message||''}/>{featureQuery.isLoading&&<Panel><p role="status">正在读取课程功能设置…</p></Panel>}{featureQuery.data&&!tabs.length&&<Panel><Empty>本教学班暂未开放学习功能。</Empty></Panel>}{notice&&<p className="notice" role="status">{notice}</p>}
 {tab==='content'&&<>{manage&&!selected&&<Panel title="关联共享集合"><div className="inline-form"><select aria-label="共享集合" disabled={classMutationBusy||!linkableCollections.length} value={collectionId} onChange={e=>setCollectionId(e.target.value)}><option value="">选择课程集或资料集</option>{linkableCollections.map(c=><option key={c.id} value={c.id}>{c.name} · {c.kind==='course'?'课程集':'资料集'}</option>)}</select><button disabled={classMutationBusy||!linkableCollections.some(c=>c.id===collectionId)} onClick={()=>void classMutation(async()=>{await request(`/classes/${info.id}/collections`,'POST',{collection_id:collectionId});setCollectionId('');await load();setNotice('共享集合已关联。');})}><Plus size={16}/>{classMutationBusy?'正在关联…':'关联'}</button></div></Panel>}
 {!selected?<div className="grid classroom-grid">{collections.map(c=><button key={c.id} className="class-card" onClick={()=>void open(c)}><div className="card-body"><BookOpen color="#2563eb"/><h2>{c.name}</h2><p>{c.description}</p>{c.owner_name&&<span className="user-identity class-owner"><UserAvatar name={c.owner_name} assetId={c.owner_avatar_asset_id} size={30}/><span>负责人 · {c.owner_name}</span></span>}<span className="card-action">{c.kind==='course'?'进入课程集':'查看资料集'}</span></div></button>)}{collections.length===0&&<Panel><Empty>还没有开放的课程或资料。</Empty></Panel>}</div>:<><div className="section-actions"><button className="text-button" disabled={associationBusy} onClick={()=>{if(navigation.check())closeCollection();}}>← 全部集合</button><strong>{selected.name}</strong></div><div>{manage&&<ClassCollectionSettings key={selected.id} classId={info.id} collection={selected} onBusyChange={setAssociationBusy} onSaved={value=>{setSelected(value);setCollections(previous=>previous.map(c=>c.id===value.id?value:c));void load();}} onUnlinked={()=>{setCollections(previous=>previous.filter(c=>c.id!==selected.id));closeCollection();void load();}}/>}</div><div className="learning-layout"><nav className="course-list">{courses.map(c=><button key={c.id} className={course?.id===c.id?'selected':''} onClick={()=>{if(c.id!==course?.id&&navigation.check())setCourse(c);}}><small>{c.chapter}</small><span>{c.title}</span></button>)}{coursesLoading?<p role="status" className="muted">正在读取课程与资料…</p>:courses.length===0&&<p className="muted">暂无内容</p>}</nav><div>{course?<><LearningContent key={course.id} course={course} classId={info.id} allowDownload={selected.allow_download!==false}/>{featureEnabled('discussion')&&<Panel><Discussion classId={info.id} itemId={course.id} kind={selected.kind} userId={userId} manage={manage}/></Panel>}</>:<Panel><Empty>从左侧选择一节课程开始学习。</Empty></Panel>}</div></div></>}
 </>}
 {tab==='evaluation'&&<Evaluation key={info.id} classId={info.id} manage={manage} onDirtyChange={changeDirty}/>}
 {tab==='knowledge'&&<CourseKnowledge key={info.id} classId={info.id} manage={manage} onOpenItem={openKnowledgeItem}/>}
 {tab==='assistant'&&manage&&<AssistantCenter key={info.id} classId={info.id} onDirtyChange={changeDirty}/>}
 {tab==='teaching'&&manage&&<TeachingWorkspace key={info.id} classId={info.id} onDirtyChange={changeDirty}/>}
  {tab==='construction'&&manage&&<Construction key={info.id} classId={info.id}/>}
  {tab==='statistics'&&<Statistics classId={info.id} manage={manage} onDirtyChange={changeDirty}/>}
 {tab==='insights'&&<LearningInsights key={info.id} classId={info.id} initialTab={initialInsightsTab}/>}
 {tab==='assessments'&&<Assessments classId={info.id} manage={manage} userId={userId} initialAssessmentId={assessmentTarget} assistantEnabled={featureEnabled('assistant')}/>}
 {tab==='discussion'&&<Panel><Discussion classId={info.id} userId={userId} manage={manage}/></Panel>}
 {tab==='members'&&manage&&<><Panel title="添加成员或协作教师"><form className="inline-form academic-member-form" onSubmit={async e=>{e.preventDefault();const names=Array.from(new Set(memberName.split(/[\s,，;；]+/).filter(Boolean)));await batchMembers(names.map(username=>({username,role:memberRole,status:'active'})));}}><textarea aria-label="账号" rows={3} disabled={memberBusy} placeholder="输入机构账号，可使用换行、空格或逗号分隔多个账号" required value={memberName} onChange={e=>setMemberName(e.target.value)}/><select aria-label="成员角色" disabled={memberBusy} value={memberRole} onChange={e=>setMemberRole(e.target.value)}><option value="student">学生</option><option value="teacher">协作教师</option></select><button type="submit" disabled={memberBusy}><Users size={16}/>添加</button></form></Panel><Panel title="教学班成员"><div className="section-actions"><div className="actions"><label className="checkbox academic-member-select-all"><input type="checkbox" aria-label="选择所有成员" checked={members.some(m=>m.id!==info.owner_id&&m.status!=='removed')&&members.filter(m=>m.id!==info.owner_id&&m.status!=='removed').every(m=>selectedMembers.includes(m.id))} onChange={e=>setSelectedMembers(e.target.checked?members.filter(m=>m.id!==info.owner_id&&m.status!=='removed').map(m=>m.id):[])}/>全选</label><span className="muted" role="status">已选择 {selectedMembers.length} 人</span></div><div className="actions"><button className="secondary" disabled={memberBusy||!members.some(m=>selectedMembers.includes(m.id)&&m.status==='pending')} onClick={()=>void batchMembers(members.filter(m=>selectedMembers.includes(m.id)&&m.status==='pending').map(m=>({username:m.username,status:'active',approve_only:true})))}>批量审批</button><button className="secondary" disabled={memberBusy||!members.some(m=>selectedMembers.includes(m.id)&&m.id!==info.owner_id&&m.status!=='removed')} onClick={()=>{if(window.confirm('移除选中的成员？'))void batchMembers(members.filter(m=>selectedMembers.includes(m.id)&&m.id!==info.owner_id&&m.status!=='removed').map(m=>({username:m.username,status:'removed'})));}}>批量移除</button></div></div><div className="table-scroll admin-records academic-member-records" tabIndex={0} role="region" aria-label="教学班成员表"><table className="member-table responsive-record-table" role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">选择</th><th role="columnheader" scope="col">姓名</th><th role="columnheader" scope="col">账号 / 学号</th><th role="columnheader" scope="col">角色</th><th role="columnheader" scope="col">状态</th><th role="columnheader" scope="col">操作</th></tr></thead><tbody role="rowgroup">{members.map(m=><tr key={m.id} role="row"><td role="cell" className="academic-select-cell" data-label="选择"><input type="checkbox" aria-label={'选择 '+m.display_name} disabled={memberBusy||m.id===info.owner_id||m.status==='removed'} checked={selectedMembers.includes(m.id)} onChange={e=>setSelectedMembers(ids=>e.target.checked?[...ids,m.id]:ids.filter(id=>id!==m.id))}/></td><td role="cell" data-label="姓名" aria-label={m.display_name}><span className="user-identity"><UserAvatar name={m.display_name} assetId={m.avatar_asset_id} size={32}/><span>{m.display_name}</span></span></td><td role="cell" data-label="账号 / 学号">{m.username}<small>{m.student_no}</small></td><td role="cell" data-label="角色">{m.role==='teacher'?'教师':'学生'}</td><td role="cell" data-label="状态">{({active:'已加入',pending:'待审核',removed:'已移除'} as Record<string,string>)[m.status]}</td><td role="cell" data-label="操作"><div className="row-actions">{m.status==='pending'&&<button className="text-button" disabled={memberBusy} onClick={()=>void changeMember(m,{status:'active'})}>通过申请</button>}{m.id!==info.owner_id&&m.status!=='removed'&&<button className="text-button" disabled={memberBusy} onClick={()=>{if(window.confirm('移除 '+m.display_name+'？'))void changeMember(m,{status:'removed'});}}>移除</button>}</div></td></tr>)}</tbody></table></div></Panel>
 <Panel title="创建入班链接"><form onSubmit={e=>{e.preventDefault();createInvite();}}><div className="form-grid"><label>有效期至<input type="datetime-local" disabled={classMutationBusy} value={inviteSettings.expires_at} onChange={e=>setInviteSettings({...inviteSettings,expires_at:e.target.value})}/></label><label>人数上限（可留空）<input type="number" min={1} max={2147483647} step={1} disabled={classMutationBusy} value={inviteSettings.max_uses} onChange={e=>setInviteSettings({...inviteSettings,max_uses:e.target.value})}/></label></div><label className="checkbox"><input type="checkbox" disabled={classMutationBusy} checked={inviteSettings.approval} onChange={e=>setInviteSettings({...inviteSettings,approval:e.target.checked})}/>学生需要教师审核后加入</label><button type="submit" disabled={classMutationBusy}><Link size={16}/>{classMutationBusy?'正在处理…':'创建链接'}</button></form>{invites.map(invite=><div className="content-row" key={invite.token}><div><a className="link" href={`/join/${invite.token}`} target="_blank" rel="noreferrer">{location.origin}/join/{invite.token}</a><p className="muted">{invite.enabled?'已启用':'已停用'} · 已使用 {invite.uses}{invite.max_uses?` / ${invite.max_uses}`:''} 次 · {invite.approval?'需要审核':'直接加入'} · {invite.expires_at?`有效期至 ${new Date(invite.expires_at).toLocaleString()}`:'长期有效'}</p></div><div className="row-actions"><button type="button" className="secondary" onClick={async()=>{try{await navigator.clipboard.writeText(`${location.origin}/join/${invite.token}`);setNotice('入班链接已复制。');}catch{setError('无法访问剪贴板，请选中链接后手动复制。');}}}>复制链接</button><button type="button" className="secondary" disabled={classMutationBusy} onClick={()=>void classMutation(async()=>{await request(`/classes/${info.id}/invites/${invite.token}`,'PATCH',{enabled:!invite.enabled});await loadMembers();setNotice(invite.enabled?'入班链接已停用。':'入班链接已启用。');})}>{invite.enabled?'停用':'启用'}</button></div></div>)}</Panel></>}
 {tab==='settings'&&manage&&<ClassAcademicSettings key={`academic:${info.id}`} classroom={info} owner={admin||info.owner_id===userId} onChange={()=>void load()} onBack={onBack}/>}
 {tab==='settings'&&manage&&<ModuleSettings classId={info.id}/>}
 {tab==='settings'&&manage&&featureEnabled('assistant')&&<DifySettings key={`dify:${info.id}`} classId={info.id}/>}
 {tab==='settings'&&manage&&<Panel title="教学班设置"><form onSubmit={saveSettings}><label>名称<input required disabled={settingsBusy} value={settings.name} onChange={e=>setSettingsDraft({...settings,name:e.target.value})}/></label><label>介绍<textarea rows={5} disabled={settingsBusy} value={settings.description} onChange={e=>setSettingsDraft({...settings,description:e.target.value})}/></label><label>单个附件大小限制（MiB，留空继承系统设置）<input type="number" min={1} max={8192} step={1} disabled={settingsBusy} value={settings.attachment_max_mib??''} onChange={e=>setSettingsDraft({...settings,attachment_max_mib:e.target.value===''?null:Number(e.target.value)})}/></label>{info.upload_max_mib!==undefined&&<p className="attachment-limit-hint muted">系统上限 {info.upload_max_mib} MiB，实际限制 {Math.min(info.upload_max_mib,settings.attachment_max_mib??Infinity)} MiB。适用于讨论区和本教学班题目附件。</p>}<label className="checkbox"><input type="checkbox" disabled={settingsBusy} checked={settings.archived} onChange={e=>setSettingsDraft({...settings,archived:e.target.checked})}/>归档教学班</label><button type="submit" disabled={settingsBusy||!settingsDirty||!settings.name.trim()}><Settings size={16}/>{settingsBusy?'正在保存…':'保存设置'}</button></form></Panel>}
 {featureEnabled('assistant')&&tab!=='assessments'&&<AskAI classId={info.id} itemId={tab==='content'?course?.id:undefined} userId={userId}/>}
 </>;
}


export default function Classroom(props:Parameters<typeof MemberClassroom>[0]){
 const [delegated,setDelegated]=useState(props.classroom.my_role==='delegate'),[dirty,setDirty]=useState(false);
 const onDirtyChange=props.onDirtyChange,navigation=useContext(NavigationGuardContext);
 const changeDirty=useCallback((value:boolean)=>{setDirty(value);onDirtyChange?.(value);},[onDirtyChange]);
 function switchWorkspace(value:boolean){if(!navigation.check())return;if(dirty&&!window.confirm('当前页面有未保存的修改，是否放弃？'))return;changeDirty(false);setDelegated(value);}
 const only=props.classroom.my_role==='delegate';
 const available=!props.admin&&props.classroom.my_role!=='teacher'&&!!props.classroom.permissions?.length;
 if(only||(available&&delegated))return <>{!only&&<button className="secondary" onClick={()=>switchWorkspace(false)}>返回学习空间</button>}<DelegatedClassroom classroom={props.classroom} userId={props.userId} onBack={props.onBack} onDirtyChange={changeDirty}/></>;
 return <>{available&&<button className="secondary" onClick={()=>switchWorkspace(true)}>进入授权管理空间</button>}<MemberClassroom {...props} onDirtyChange={changeDirty}/></>;
}
