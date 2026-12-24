import './teaching-form-layout.css';
import './classroom-add-member-form.css';
import PlainTextArea from "../components/PlainTextArea";
import type {WorkspaceDestination} from '../lib/workspaceRoute';
import ModuleSettings from '../components/ModuleSettings';
import {allows,useModuleFeatures} from '../lib/features';
import {UserIdentity} from '../components/UserAvatar';
import {useContext,useEffect,useRef,useState,lazy,useCallback} from 'react';
import {NavigationGuardContext} from '../lib/navigationGuard';
import {ArrowLeft,Link,Plus,Settings,Users} from 'lucide-react';
import {ApiError,request,type Collection,type Course} from '../lib/api';
import {LatestRequest} from '../lib/latestRequest';
import {PageHeading,Panel,Tabs,ErrorMessage,Empty} from '../components/ui';
import Discussion from '../components/Discussion';
import LearningContent from '../components/LearningContent';
import CourseCollectionNavigation from '../components/CourseCollectionNavigation';
import ClassroomCollectionOverview from '../components/ClassroomCollectionOverview';
import Assessments from './Assessments';
import AskAI from '../components/AskAI';
import DifySettings from '../components/DifySettings';
import ClassCollectionSettings from '../components/ClassCollectionSettings';
import ClassStaffManagement from '../components/ClassStaffManagement';
import {ClassAcademicSettings} from '../components/AcademicManagement';
const LearningInsights=lazy(()=>import('./LearningInsights'));
const Statistics=lazy(()=>import('./Statistics'));
const TeachingWorkspace=lazy(()=>import('./TeachingWorkspace'));
const Construction=lazy(()=>import('./Construction'));
const CourseKnowledge=lazy(()=>import('./CourseKnowledge'));
const AssistantCenter=lazy(()=>import('./AssistantCenter'));
const Evaluation=lazy(()=>import('./Evaluation'));
const Attendance=lazy(()=>import('./Attendance'));
type Member={id:string;username:string;display_name:string;avatar_asset_id?:string|null;role:string;status:string;student_no:string};
type Invite={token:string;enabled:boolean;expires_at:string|null;approval:boolean;uses:number;max_uses:number|null};
const DelegatedClassroom=lazy(()=>import('./DelegatedClassroom'));

type SettingsDraft=Pick<ClassroomInfo,'name'|'description'|'archived'|'attachment_max_mib'>;
type ClassroomInfo={id:string;name:string;description:string;archived:boolean;attachment_max_mib?:number|null;upload_max_mib?:number;owner_id:string;owner_name?:string;owner_username?:string|null;owner_avatar_asset_id?:string|null;my_role?:string;permissions?:string[];organization_id?:string|null;period_id?:string|null};
function MemberClassroom({classroom,userId,admin,onBack,initialTab,initialAssessmentId,initialInsightsTab,initialCollectionId,initialItemId,initialAttemptId,initialReview,onDestinationChange,backLabel='返回教学班',onDirtyChange}:{classroom:ClassroomInfo;userId:string;admin:boolean;onBack:()=>void;initialTab?:string;initialAssessmentId?:string;initialInsightsTab?:'alerts';initialCollectionId?:string;initialItemId?:string;initialAttemptId?:string;initialReview?:boolean;initialDelegated?:boolean;onDestinationChange?:(target:WorkspaceDestination)=>void;backLabel?:string;onDirtyChange?:(dirty:boolean)=>void}){
 const [info,setInfo]=useState(classroom),[requestedTab,setTab]=useState(initialTab??'content'),[assessmentTarget,setAssessmentTarget]=useState(initialAssessmentId??''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[collections,setCollections]=useState<Collection[]>([]),[available,setAvailable]=useState<Collection[]>([]),[selected,setSelected]=useState<Collection|null>(null),[courses,setCourses]=useState<Course[]>([]),[course,setCourse]=useState<Course|null>(null),[members,setMembers]=useState<Member[]>([]),[invites,setInvites]=useState<Invite[]>([]),[memberName,setMemberName]=useState(''),[memberRole,setMemberRole]=useState('student'),[collectionId,setCollectionId]=useState(''),[inviteSettings,setInviteSettings]=useState({approval:false,max_uses:'',expires_at:''});
 const [selectedMembers,setSelectedMembers]=useState<string[]>([]),[memberBusy,setMemberBusy]=useState(false);
 const manage=admin||info.owner_id===userId||info.my_role==='teacher';
 // Previewing a course as its teacher is read-only. An account can still
 // learn normally in another class where it is enrolled as a student.
 const learningAsStudent=info.my_role==='student'&&info.owner_id!==userId;
 const featureQuery=useModuleFeatures(info.id);
 const featureEnabled=(key:string)=>allows(featureQuery.data,key);
 const tabs=[{id:'content',label:'课程与资料'},{id:'knowledge',label:'课程知识库'},{id:'discussion',label:'自由讨论'},{id:'assessments',label:'作业与考试'},{id:'attendance',label:'考勤'},{id:'statistics',label:'学习与成绩统计'},{id:'insights',label:'智慧学情'},{id:'evaluation',label:'多主体评价'},...(manage?[{id:'assistant',label:'AI 助教管理'},{id:'teaching',label:'AI 教师工作台'},{id:'construction',label:'建设指标'},{id:'members',label:'成员与入班'},{id:'settings',label:'教学班设置'}]:[])].filter(item=>['members','settings'].includes(item.id)||featureEnabled(item.id));
 const activeTab=tabs.find(item=>item.id===requestedTab)??(featureQuery.data?tabs[0]:undefined);
 const tab=activeTab?.id??'';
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
 async function load(){const controller=loadRequests.begin();setDirectoryFailure(undefined);try{const [next,content]=await Promise.all([request<ClassroomInfo>(`/classes/${info.id}`,'GET',undefined,controller.signal),featureEnabled('content')?request<{items:Collection[]}>(`/classes/${info.id}/collections`,'GET',undefined,controller.signal):Promise.resolve({items:[] as Collection[]})]);if(loadRequests.isCurrent(controller)){setInfo(next);setCollections(content.items);setCollectionsLoaded(true);}}catch(e){if(loadRequests.isCurrent(controller)){const transient=e instanceof ApiError&&(e.status===0||e.status>=500&&e.status<600);if(!collectionsLoaded||transient)setDirectoryFailure({transient});setError((e as Error).message);}}}
 async function loadMembers(){const controller=memberRequests.begin();try{const [roster,links]=await Promise.all([request<{items:Member[]}>(`/classes/${info.id}/members`,'GET',undefined,controller.signal),request<{items:Invite[]}>(`/classes/${info.id}/invites`,'GET',undefined,controller.signal)]);if(memberRequests.isCurrent(controller)){setMembers(roster.items);setInvites(links.items);}}catch(e){if(memberRequests.isCurrent(controller))setError((e as Error).message);}}
 async function classMutation(operation:()=>Promise<void>){if(classMutationLock.current)return;classMutationLock.current=true;setClassMutationBusy(true);setError('');setNotice('');try{await operation();}catch(e){setError((e as Error).message);}finally{classMutationLock.current=false;setClassMutationBusy(false);}}
 function createInvite(){const max=inviteSettings.max_uses.trim()?Number(inviteSettings.max_uses):null;if(max!==null&&(!Number.isInteger(max)||max<1||max>2147483647)){setError('请输入有效的正整数人数上限。');return;}const expiry=inviteSettings.expires_at?new Date(inviteSettings.expires_at):null;if(expiry&&(!Number.isFinite(expiry.getTime())||expiry.getTime()<=Date.now())){setError('请选择将来的入班链接有效期。');return;}
  void classMutation(async()=>{await request(`/classes/${info.id}/invites`,'POST',{approval:inviteSettings.approval,max_uses:max,expires_at:expiry?.toISOString()??null});await loadMembers();setNotice('入班链接已创建。');});
 }
 const [exclusiveForm,setExclusiveForm]=useState<{name:string;kind:'course'|'resource';description:string}>({name:'',kind:'course',description:''});
 const [availableState,setAvailableState]=useState<'loading'|'ready'|'failed'>('loading');
 const [refreshIndex,setRefreshIndex]=useState(0);
 const linkableCollections=available.filter(c=>!c.deleted&&!c.exclusive_class_id&&!collections.some(link=>link.id===c.id));
 function createExclusive(){const name=exclusiveForm.name.trim();if(!name)return;void classMutation(async()=>{await request(`/classes/${info.id}/collections`,'POST',{create_exclusive:true,name,kind:exclusiveForm.kind,description:exclusiveForm.description});setExclusiveForm({name:'',kind:'course',description:''});await load();setNotice('已创建课程专属集合，可在内容库编辑和发布。');});}
 useEffect(()=>{if(featureQuery.data)void load();},[classroom.id,featureQuery.data]);
 useEffect(()=>{if(tab==='members'&&manage)void loadMembers();},[tab,manage,featureQuery.data]);
 useEffect(()=>{
  if(tab!=='content'||!manage||!featureEnabled('content'))return;
  const controller=new AbortController();
  setAvailableState('loading');
  void request<{items:Collection[]}>('/collections','GET',undefined,controller.signal).then(data=>{
   if(controller.signal.aborted)return;
   setAvailable(data.items);
   setAvailableState('ready');
  }).catch(()=>{if(!controller.signal.aborted)setAvailableState('failed');});
  return ()=>controller.abort();
 },[tab,manage,featureQuery.data,refreshIndex,info.id]);
 const [collectionReadFailure,setCollectionReadFailure]=useState<{collectionId:string;targetItem?:string;retryRoute:boolean}>();
 const collectionRequests=useRef(new LatestRequest()).current;
 const [coursesLoading,setCoursesLoading]=useState(false),[collectionsLoaded,setCollectionsLoaded]=useState(false),[viewPreference,setViewPreference]=useState<{key:string;merged:boolean}>();
 const viewKey='smartcourse:merged:'+userId+':'+info.id;
 const integratedCollections=viewPreference?.key===viewKey?viewPreference.merged:readMergedPreference(viewKey);
 function setIntegratedCollections(merged:boolean){
  setViewPreference({key:viewKey,merged});
  try{localStorage.setItem(viewKey,String(merged));}catch{/* Keep the current view in memory. */}
 }
 const [directoryFailure,setDirectoryFailure]=useState<{transient:boolean}>();
 const defaultCollectionDecided=useRef(false);
 const collectionReturnFocus=useRef<{id:string;origin:HTMLButtonElement}|null>(null);
 const restoreCollectionFocus=useCallback((overview:HTMLDivElement|null)=>{
  if(!overview||!collectionReturnFocus.current)return;
  const {id,origin}=collectionReturnFocus.current;
  collectionReturnFocus.current=null;
  if(document.activeElement!==origin&&document.activeElement!==document.body)return;
  const entry=overview.querySelector<HTMLButtonElement>('button[data-collection-entry="'+CSS.escape(id)+'"]');
  (entry??overview).focus();
 },[]);
 const initialCollectionRestored=useRef(!initialCollectionId),initialContent=useRef({collectionId:initialCollectionId,itemId:initialItemId}).current;
 useEffect(()=>()=>collectionRequests.cancel(),[collectionRequests]);
 function closeCollection(updateRoute=true){defaultCollectionDecided.current=true;if(updateRoute)onDestinationChange?.({tab:'content'});collectionRequests.cancel();setCollectionReadFailure(undefined);setSelected(null);setCourse(null);setCourses([]);setCoursesLoading(false);}
 async function open(c:Collection,targetItem?:string,updateRoute=true,retainReadFailure=false){
  if(!retainReadFailure)setCollectionReadFailure(undefined);
  initialCollectionRestored.current=true;defaultCollectionDecided.current=true;
  const token=collectionRequests.begin();
  setError('');setSelected(c);setCourse(null);setCourses([]);setCoursesLoading(true);if(updateRoute&&!targetItem)onDestinationChange?.({tab:'content',collectionId:c.id});
  try{const value=await request(`/collections/${c.id}/items?class_id=${info.id}`,'GET',undefined,token.signal);if(collectionRequests.isCurrent(token)){setCollectionReadFailure(undefined);setCourses(value.items);if(targetItem){const item=value.items.find((i:Course)=>i.id===targetItem);if(item){setCourse(item);if(updateRoute)onDestinationChange?.({tab:'content',collectionId:c.id,itemId:item.id});}else{setError('该课程内容已不可访问。');if(updateRoute)onDestinationChange?.({tab:'content',collectionId:c.id});}}}}
  catch(e){if(collectionRequests.isCurrent(token)){
   const transient=e instanceof ApiError&&(e.status===0||e.status>=500&&e.status<600);
   // If the collection route was already emitted, retry must not emit it again.
   // Explicit chapter navigation emits only after the requested item is found.
   setCollectionReadFailure(transient?{collectionId:c.id,targetItem,retryRoute:updateRoute&&!!targetItem}:undefined);
   setError((e as Error).message);
  }}
  finally{if(collectionRequests.isCurrent(token))setCoursesLoading(false);}
 }
 useEffect(()=>{if(initialCollectionRestored.current||!initialContent.collectionId||tab!=='content')return;const collection=collections.find(c=>c.id===initialContent.collectionId);if(collection)void open(collection,initialContent.itemId,false);else if(collectionsLoaded){initialCollectionRestored.current=true;setError('指定集合已不可访问。');}},[collections,collectionsLoaded,tab,initialContent]);
 useEffect(()=>{
  if(defaultCollectionDecided.current||initialContent.collectionId||!collectionsLoaded||tab!=='content')return;
  defaultCollectionDecided.current=true;
  if(!learningAsStudent||manage||selected)return;
  // The existing class-scoped response is already visibility-filtered and ordered.
  const visibleCourses=collections.filter(c=>c.kind==='course');
  // A default is not an explicit navigation action; do not add a history entry.
  if(visibleCourses.length===1)void open(visibleCourses[0],undefined,false);
 },[collections,collectionsLoaded,initialContent,tab,learningAsStudent,manage,selected]);
 async function openKnowledgeItem(collectionId:string,itemId:string){
  const collection=collections.find(c=>c.id===collectionId);if(!collection)throw new Error('资料集合已不再开放。');
  const token=collectionRequests.begin();
  try{
   const result=await request<{items:Course[]}>(`/collections/${collectionId}/items?class_id=${info.id}`,'GET',undefined,token.signal);
   if(!collectionRequests.isCurrent(token))return;
   const item=result.items.find(i=>i.id===itemId);if(!item)throw new Error('资料已不再开放。');
   setCollectionReadFailure(undefined);setSelected(collection);setCourses(result.items);setCourse(item);setCoursesLoading(false);setTab('content');onDestinationChange?.({tab:'content',collectionId,itemId});
  }catch(e){if(collectionRequests.isCurrent(token))throw e;}
 }
 async function batchMembers(rows:{username:string;role?:string;status?:string;approve_only?:boolean}[]){if(memberBusy||!rows.length)return;setMemberBusy(true);setError('');try{await request(`/classes/${info.id}/members/bulk`,'POST',{rows});setSelectedMembers([]);setMemberName('');setNotice('成员操作已完成。');await loadMembers();}catch(e){setError((e as Error).message);}finally{setMemberBusy(false);}}
 async function changeMember(member:Member,change:Partial<Member>){await batchMembers([{username:member.username,role:member.role,status:member.status,...change,...(member.status==='pending'&&change.status==='active'?{approve_only:true}:{})}]);}
 return <><PageHeading eyebrow="CLASSROOM" title={info.name} description={info.description}>{info.owner_name&&<UserIdentity className="classroom-owner" name={info.owner_name} username={info.owner_username} assetId={info.owner_avatar_asset_id} prefix="负责人 · "/>}<button className="secondary" onClick={()=>{if(canNavigate())onBack();}}><ArrowLeft size={16}/>{backLabel}</button></PageHeading><Tabs wrap compact value={tab} onChange={value=>{if(value===tab)return;if(!canNavigate())return false;setChildDirty(false);setNotice('');if(coursesLoading)closeCollection(false);else collectionRequests.cancel();setTab(value);if(value!=='assessments')setAssessmentTarget('');onDestinationChange?.({tab:value,...(value==='content'&&!coursesLoading&&selected?{collectionId:selected.id,itemId:course?.id}:{})});setError('');}} tabs={tabs} disabled={settingsBusy||associationBusy||classMutationBusy||memberBusy}/><ErrorMessage message={error||featureQuery.error?.message||''}/>{featureQuery.isLoading&&<Panel><p role="status">正在读取课程功能设置…</p></Panel>}{featureQuery.data&&!tabs.length&&<Panel><Empty>本教学班暂未开放学习功能。</Empty></Panel>}{notice&&<p className="notice" role="status">{notice}</p>}
 {tab==='content'&&selected&&collectionReadFailure&&selected.id===collectionReadFailure.collectionId&&<div className="section-actions">
  <button type="button" className="secondary" disabled={coursesLoading||associationBusy}
   onClick={()=>{if(!coursesLoading&&navigation.check())void open(selected,collectionReadFailure.targetItem,collectionReadFailure.retryRoute,true);}}>重新读取课程章节</button>
 </div>}
 {tab==='content'&&<>
 {!selected&&collectionsLoaded&&directoryFailure?.transient&&<Panel><p>暂时无法刷新课程与资料，保留上次读取的集合。</p><button type="button" className="secondary" onClick={()=>{if(!navigation.check())return;setError('');void load();}}>重新读取课程与资料</button></Panel>}
 {!selected?(directoryFailure&&!collectionsLoaded?<Panel><p>未能读取课程与资料。</p>{directoryFailure.transient&&<button type="button" className="secondary" onClick={()=>{if(!navigation.check())return;setError('');void load();}}>重新读取课程与资料</button>}</Panel>:<ClassroomCollectionOverview classId={info.id} collections={collections} loaded={collectionsLoaded} overviewRef={restoreCollectionFocus}
  integrated={integratedCollections} onIntegratedChange={setIntegratedCollections}
  onOpen={(collection,item)=>{if(navigation.check())void open(collection,item?.id);}}/>):<><div className="section-actions"><button className="text-button" disabled={associationBusy} onClick={e=>{if(!navigation.check())return;if(document.activeElement===e.currentTarget)collectionReturnFocus.current={id:selected.id,origin:e.currentTarget};closeCollection();}}>← 全部集合</button><strong>{selected.name}</strong></div><div>{manage&&<ClassCollectionSettings key={selected.id} classId={info.id} collection={selected} onBusyChange={setAssociationBusy} onSaved={value=>{setSelected(value);setCollections(previous=>previous.map(c=>c.id===value.id?value:c));void load();}} onUnlinked={()=>{setCollections(previous=>previous.filter(c=>c.id!==selected.id));closeCollection();void load();}}/>}</div><div className="learning-layout"><CourseCollectionNavigation key={selected.id} kind={selected.kind} items={courses} selectedId={course?.id} loading={coursesLoading}
 onSelect={c=>{if(c.id!==course?.id&&navigation.check()){setCourse(c);onDestinationChange?.({tab:'content',collectionId:selected.id,itemId:c.id});}}}
 onDirectoryChange={()=>{if(!navigation.check())return false;setCourse(null);onDestinationChange?.({tab:'content',collectionId:selected.id});return true;}}/><div>{course?<><LearningContent key={course.id} course={course} classId={info.id} collectionId={selected.id} allowExternalImages={selected.kind==='course'} allowDownload={selected.allow_download!==false} trackProgress={learningAsStudent}/>{featureEnabled('discussion')&&<Panel><Discussion classId={info.id} itemId={course.id} kind={selected.kind} userId={userId} manage={manage}/></Panel>}</>:<Panel><Empty>{selected.kind==='resource'?'从资料目录选择一项资料。':'从课程章节选择一节课程。'}</Empty></Panel>}</div></div></>}
 {manage&&!selected&&<div className="collection-management">
 <Panel><details><summary>创建课程专属集合</summary><p className="muted">仅属于当前教学班，不会出现在其他教学班的共享关联列表。随教学班回收和恢复，可在内容库编辑和发布。</p><form onSubmit={e=>{e.preventDefault();createExclusive();}}><div className="form-grid"><label>专属集合名称<input required maxLength={200} disabled={classMutationBusy} value={exclusiveForm.name} onChange={e=>setExclusiveForm(v=>({...v,name:e.target.value}))}/></label><label>专属集合类型<select disabled={classMutationBusy} value={exclusiveForm.kind} onChange={e=>setExclusiveForm(v=>({...v,kind:e.target.value as 'course'|'resource'}))}><option value="course">课程集</option><option value="resource">资料集</option></select></label></div><label>专属集合介绍<textarea rows={2} maxLength={4000} style={{resize:'vertical'}} disabled={classMutationBusy} value={exclusiveForm.description} onChange={e=>setExclusiveForm(v=>({...v,description:e.target.value}))}/></label><button type="submit" disabled={classMutationBusy||!exclusiveForm.name.trim()}><Plus size={16}/>{classMutationBusy?'正在创建…':'创建专属集合'}</button></form></details></Panel>
 <Panel><details><summary>关联共享集合</summary>
 <div className="inline-form">
 {availableState==='loading'?<span role="status">正在读取共享集合…</span>:
 availableState==='failed'?<span role="alert">无法读取共享集合，请重试。</span>:
 !linkableCollections.length?<span className="muted" role="status">暂无可关联的共享集合。可在共享内容库创建集合后刷新。</span>:
 <><select aria-label="共享集合" disabled={classMutationBusy} value={collectionId} onChange={e=>setCollectionId(e.target.value)}><option value="">选择共享集合</option>{linkableCollections.map(c=><option key={c.id} value={c.id}>{c.name} · {c.kind==='course'?'课程集':'资料集'}</option>)}</select><button disabled={classMutationBusy||!linkableCollections.some(c=>c.id===collectionId)} onClick={()=>void classMutation(async()=>{await request(`/classes/${info.id}/collections`,'POST',{collection_id:collectionId});setCollectionId('');await load();setNotice('共享集合已关联。');})}><Plus size={16}/>{classMutationBusy?'正在关联…':'关联'}</button></>}
 <button type="button" className="secondary" disabled={availableState==='loading'||classMutationBusy} onClick={()=>setRefreshIndex(i=>i+1)}>刷新共享集合</button>
 </div></details></Panel></div>}
 </>}
 {tab==='attendance'&&<Attendance key={info.id} classId={info.id} manage={manage}/>}
 {tab==='evaluation'&&<Evaluation key={info.id} classId={info.id} manage={manage} onDirtyChange={changeDirty}/>}
 {tab==='knowledge'&&<CourseKnowledge key={info.id} classId={info.id} manage={manage} onOpenItem={openKnowledgeItem}/>}
 {tab==='assistant'&&manage&&<AssistantCenter key={info.id} classId={info.id} onDirtyChange={changeDirty}/>}
 {tab==='teaching'&&manage&&<TeachingWorkspace key={info.id} classId={info.id} onDirtyChange={changeDirty}/>}
  {tab==='construction'&&manage&&<Construction key={info.id} classId={info.id}/>}
  {tab==='statistics'&&<Statistics classId={info.id} manage={manage} onDirtyChange={changeDirty}/>}
 {tab==='insights'&&<LearningInsights key={info.id} classId={info.id} initialTab={initialInsightsTab}/>}
 {tab==='assessments'&&<Assessments classId={info.id} manage={manage} userId={userId} initialAssessmentId={assessmentTarget} initialAttemptId={initialAttemptId} initialReview={initialReview} onRouteAssessment={(assessmentId,attemptId,review)=>onDestinationChange?.({tab:'assessments',assessmentId,attemptId,review})} assistantEnabled={featureEnabled('assistant')}/>}
 {tab==='discussion'&&<Panel><Discussion classId={info.id} userId={userId} manage={manage}/></Panel>}
 {tab==='members'&&manage&&<><Panel title="添加成员或协作教师"><form className="academic-member-form classroom-add-member-form" onSubmit={async e=>{e.preventDefault();const names=Array.from(new Set(memberName.split(/[\s,，;；]+/).filter(Boolean)));await batchMembers(names.map(username=>({username,role:memberRole,status:'active'})));}}><div className="classroom-member-accounts"><PlainTextArea label="账号" aria-label="账号" aria-describedby="classroom-member-account-help" rows={4} disabled={memberBusy} placeholder="输入机构账号" required value={memberName} onChange={e=>setMemberName(e.target.value)}/><p id="classroom-member-account-help" className="muted">可使用换行、空格或逗号分隔多个账号。</p></div><div className="classroom-member-actions"><label>成员角色<select aria-label="成员角色" disabled={memberBusy} value={memberRole} onChange={e=>setMemberRole(e.target.value)}><option value="student">学生</option><option value="teacher">协作教师</option></select></label><button type="submit" disabled={memberBusy}><Users size={16}/>添加</button></div></form></Panel><Panel title="教学班成员"><div className="section-actions"><div className="actions"><label className="checkbox academic-member-select-all"><input type="checkbox" aria-label="选择所有成员" checked={members.some(m=>m.id!==info.owner_id&&m.status!=='removed')&&members.filter(m=>m.id!==info.owner_id&&m.status!=='removed').every(m=>selectedMembers.includes(m.id))} onChange={e=>setSelectedMembers(e.target.checked?members.filter(m=>m.id!==info.owner_id&&m.status!=='removed').map(m=>m.id):[])}/>全选</label><span className="muted" role="status">已选择 {selectedMembers.length} 人</span></div><div className="actions"><button className="secondary" disabled={memberBusy||!members.some(m=>selectedMembers.includes(m.id)&&m.status==='pending')} onClick={()=>void batchMembers(members.filter(m=>selectedMembers.includes(m.id)&&m.status==='pending').map(m=>({username:m.username,status:'active',approve_only:true})))}>批量审批</button><button className="secondary" disabled={memberBusy||!members.some(m=>selectedMembers.includes(m.id)&&m.id!==info.owner_id&&m.status!=='removed')} onClick={()=>{if(window.confirm('移除选中的成员？'))void batchMembers(members.filter(m=>selectedMembers.includes(m.id)&&m.id!==info.owner_id&&m.status!=='removed').map(m=>({username:m.username,status:'removed'})));}}>批量移除</button></div></div><div className="table-scroll admin-records academic-member-records" tabIndex={0} role="region" aria-label="教学班成员表"><table className="member-table responsive-record-table" role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">选择</th><th role="columnheader" scope="col">姓名 / 账号</th><th role="columnheader" scope="col">学号</th><th role="columnheader" scope="col">角色</th><th role="columnheader" scope="col">状态</th><th role="columnheader" scope="col">操作</th></tr></thead><tbody role="rowgroup">{members.map(m=><tr key={m.id} role="row"><td role="cell" className="academic-select-cell" data-label="选择"><input type="checkbox" aria-label={'选择 '+m.display_name} disabled={memberBusy||m.id===info.owner_id||m.status==='removed'} checked={selectedMembers.includes(m.id)} onChange={e=>setSelectedMembers(ids=>e.target.checked?[...ids,m.id]:ids.filter(id=>id!==m.id))}/></td><td role="cell" data-label="姓名 / 账号" aria-label={m.display_name}><UserIdentity name={m.display_name} username={m.username} assetId={m.avatar_asset_id} size={32}/></td><td role="cell" data-label="学号">{m.student_no||'—'}</td><td role="cell" data-label="角色">{m.role==='teacher'?'教师':'学生'}</td><td role="cell" data-label="状态">{({active:'已加入',pending:'待审核',removed:'已移除'} as Record<string,string>)[m.status]}</td><td role="cell" data-label="操作"><div className="row-actions">{m.status==='pending'&&<button className="text-button" disabled={memberBusy} onClick={()=>void changeMember(m,{status:'active'})}>通过申请</button>}{m.id!==info.owner_id&&m.status!=='removed'&&<button className="text-button" disabled={memberBusy} onClick={()=>{if(window.confirm('移除 '+m.display_name+'？'))void changeMember(m,{status:'removed'});}}>移除</button>}</div></td></tr>)}</tbody></table></div></Panel>
 <ClassStaffManagement key={info.id} classId={info.id} rosterRevision={members}/>
 <Panel title="创建入班链接"><form onSubmit={e=>{e.preventDefault();createInvite();}}><div className="form-grid"><label>有效期至<input type="datetime-local" disabled={classMutationBusy} value={inviteSettings.expires_at} onChange={e=>setInviteSettings({...inviteSettings,expires_at:e.target.value})}/></label><label>人数上限（可留空）<input type="number" min={1} max={2147483647} step={1} disabled={classMutationBusy} value={inviteSettings.max_uses} onChange={e=>setInviteSettings({...inviteSettings,max_uses:e.target.value})}/></label></div><label className="checkbox"><input type="checkbox" disabled={classMutationBusy} checked={inviteSettings.approval} onChange={e=>setInviteSettings({...inviteSettings,approval:e.target.checked})}/>学生需要教师审核后加入</label><button type="submit" disabled={classMutationBusy}><Link size={16}/>{classMutationBusy?'正在处理…':'创建链接'}</button></form>{invites.map(invite=><div className="content-row" key={invite.token}><div><a className="link" href={`/join/${invite.token}`} target="_blank" rel="noreferrer">{location.origin}/join/{invite.token}</a><p className="muted">{invite.enabled?'已启用':'已停用'} · 已使用 {invite.uses}{invite.max_uses?` / ${invite.max_uses}`:''} 次 · {invite.approval?'需要审核':'直接加入'} · {invite.expires_at?`有效期至 ${new Date(invite.expires_at).toLocaleString()}`:'长期有效'}</p></div><div className="row-actions"><button type="button" className="secondary" onClick={async()=>{try{await navigator.clipboard.writeText(`${location.origin}/join/${invite.token}`);setNotice('入班链接已复制。');}catch{setError('无法访问剪贴板，请选中链接后手动复制。');}}}>复制链接</button><button type="button" className="secondary" disabled={classMutationBusy} onClick={()=>void classMutation(async()=>{await request(`/classes/${info.id}/invites/${invite.token}`,'PATCH',{enabled:!invite.enabled});await loadMembers();setNotice(invite.enabled?'入班链接已停用。':'入班链接已启用。');})}>{invite.enabled?'停用':'启用'}</button></div></div>)}</Panel></>}
 {tab==='settings'&&manage&&<div className="class-settings-panels"><Panel title="教学班设置"><form className="class-settings-form" onSubmit={saveSettings}><label>名称<input required disabled={settingsBusy} value={settings.name} onChange={e=>setSettingsDraft({...settings,name:e.target.value})}/></label><PlainTextArea label="介绍" rows={5} disabled={settingsBusy} value={settings.description} onChange={e=>setSettingsDraft({...settings,description:e.target.value})}/><div className="class-settings-quick-fields"><div className="class-settings-limit"><label>单个附件大小限制（MiB，留空继承系统设置）<input type="number" min={1} max={8192} step={1} disabled={settingsBusy} value={settings.attachment_max_mib??''} onChange={e=>setSettingsDraft({...settings,attachment_max_mib:e.target.value===''?null:Number(e.target.value)})}/></label>{info.upload_max_mib!==undefined&&<p className="attachment-limit-hint muted">系统上限 {info.upload_max_mib} MiB，实际限制 {Math.min(info.upload_max_mib,settings.attachment_max_mib??Infinity)} MiB。适用于讨论区和本教学班题目附件。</p>}</div><div className="class-settings-state"><span>教学状态</span><label className="checkbox"><input type="checkbox" disabled={settingsBusy} checked={settings.archived} onChange={e=>setSettingsDraft({...settings,archived:e.target.checked})}/>归档教学班</label></div></div><button type="submit" disabled={settingsBusy||!settingsDirty||!settings.name.trim()}><Settings size={16}/>{settingsBusy?'正在保存…':'保存设置'}</button></form></Panel><details className="form-stage"><summary>教务信息与归属<small>仅在调整教学班归属、课程和人员时展开。</small></summary><ClassAcademicSettings key={`academic:${info.id}`} classroom={info} owner={admin||info.owner_id===userId} onChange={()=>void load()} onBack={onBack}/>
 </details><details className="form-stage"><summary>教学模块与功能</summary><ModuleSettings classId={info.id}/>
 </details>{featureEnabled('assistant')&&<details className="form-stage"><summary>课程助教配置</summary>{featureEnabled('assistant')&&<DifySettings key={`dify:${info.id}`} classId={info.id}/>}
 </details>}</div>}
 {featureEnabled('assistant')&&tab!=='assessments'&&<AskAI classId={info.id} itemId={tab==='content'?course?.id:undefined} userId={userId}/>}
 </>;
}


function readMergedPreference(key:string){
 try{return localStorage.getItem(key)==='true';}catch{return false;}
}
export default function Classroom(props:Parameters<typeof MemberClassroom>[0]){
 const [delegated,setDelegated]=useState(props.classroom.my_role==='delegate'||!!props.initialDelegated),[dirty,setDirty]=useState(false);
 const onDirtyChange=props.onDirtyChange,navigation=useContext(NavigationGuardContext);
 const changeDirty=useCallback((value:boolean)=>{setDirty(value);onDirtyChange?.(value);},[onDirtyChange]);
 function switchWorkspace(value:boolean){if(!navigation.check())return;if(dirty&&!window.confirm('当前页面有未保存的修改，是否放弃？'))return;changeDirty(false);setDelegated(value);props.onDestinationChange?.({tab:value?'overview':'content',delegated:value});}
 const only=props.classroom.my_role==='delegate';
 const available=!props.admin&&props.classroom.my_role!=='teacher'&&!!props.classroom.permissions?.length;
 if(only||(available&&delegated))return <>{!only&&<button className="secondary" onClick={()=>switchWorkspace(false)}>返回学习空间</button>}<DelegatedClassroom classroom={props.classroom} userId={props.userId} onBack={props.onBack} onDirtyChange={changeDirty} initialTab={props.initialTab} initialCollectionId={props.initialCollectionId} initialItemId={props.initialItemId} initialAssessmentId={props.initialAssessmentId} initialAttemptId={props.initialAttemptId} initialReview={props.initialReview} onDestinationChange={target=>props.onDestinationChange?.({...target,delegated:true})}/></>;
 return <>{available&&<button className="secondary" onClick={()=>switchWorkspace(true)}>进入授权管理空间</button>}<MemberClassroom {...props} onDirtyChange={changeDirty}/></>;
}
