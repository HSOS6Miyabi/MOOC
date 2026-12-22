import {usePersistentPageSize} from '../lib/usePersistentPageSize';
import AdminDateRange,{invalidDateRange,appendDateRange} from '../components/AdminDateRange';
import {PageSizeSelect} from '../components/AdminTableTools';
import {UserIdentity} from '../components/UserAvatar';
import {useContext,useEffect,useRef,useState} from 'react';
import {NavigationGuardContext} from '../lib/navigationGuard';
import {request,type User,type ApiRequestPath} from '../lib/api';
import {PageHeading,Panel,ErrorMessage,Empty} from '../components/ui';
import SettingsNavigation from '../components/SettingsNavigation';
import ReadOnlyAdministration from './ReadOnlyAdministration';
import AdminOperations,{AdminOverview} from './AdminOperations';
import AdminScheduler from './AdminScheduler';
import AdminReports from './AdminReports';
import AiManagement from './AiManagement';
import AiCallRecords from './AiCallRecords';
import ManagedTemplates from './ManagedTemplates';
import KnowledgeManagement from './KnowledgeManagement';
import StorageSettings from '../components/StorageSettings';
import {allows,useModuleFeatures} from '../lib/features';
import {UserImportDialog,UserBulkDialog,BulkClassDialog,type SelectedAccount} from '../components/AcademicManagement';
const sections=[
 {id:'directory',label:'用户管理',code:'directory.read',path:'/admin/directory'},
 {id:'classrooms',label:'教学班管理',code:'class.directory',path:'/admin/classrooms'},
 {id:'overview',label:'运行概览',code:'system.overview',path:'/admin/overview'},
 {id:'collections',label:'共享内容',code:'system.collections.read',path:'/admin/collections'},
 {id:'jobs',label:'后台任务',code:'system.jobs.read',path:'/admin/jobs'},
 {id:'scheduler',label:'定时任务管理',code:'system.jobs.read',path:'/admin/scheduled-tasks'},
 {id:'audit',label:'操作日志',code:'system.audit.read',path:'/admin/audit'},
 {id:'reports',label:'教学报表',code:'system.reports.read',path:'/admin/reports'},
 {id:'announcements',label:'公告',code:'system.announcements.read',path:'/admin/announcements'},
 {id:'security',label:'安全配置',code:'system.security.read',path:'/admin/security/policy'},
 {id:'storage',label:'存储配置',code:'system.storage.read',path:'/admin/storage'},
 {id:'runtime',label:'运行配置',code:'system.runtime.read',path:'/admin/runtime-settings'},
 {id:'ai',label:'AI 服务',code:'system.ai.settings.read',path:'/admin/ai-settings'},
 {id:'ai-management',label:'AI 模型与用量',code:'system.ai.read',path:'/admin/ai-management'},
 {id:'ai-calls',label:'AI 调用记录',code:'system.ai.read',path:'/admin/ai-calls'},
 {id:'prompt-templates',label:'提示词模板',code:'system.ai.read',path:'/admin/templates?family=prompt'},
 {id:'knowledge',label:'知识库管理',code:'system.ai.read',path:'/admin/knowledge'},
 {id:'smtp',label:'邮件服务',code:'system.smtp.read',path:'/admin/smtp'},
 {id:'mail-templates',label:'通知模板',code:'system.smtp.read',path:'/admin/templates?family=mail'}
] as const;
const columns:Record<string,[string,string][]>={
 directory:[['display_name','姓名 / 账号'],['department','院系'],['student_no','学号'],['enabled','启用状态']],
 classrooms:[['name','教学班'],['owner','负责人'],['organization_name','所属机构'],['period_name','教学周期'],['students','学生人数']],
 collections:[['name','名称'],['kind','类型'],['owner','负责人']],
 audit:[['action','操作'],['actor','操作者'],['created_at','时间']],
 reports:[['name','名称'],['status','状态'],['created_at','时间']],
 announcements:[['title','标题'],['created_at','发布时间']]
};
export default function ScopedAdministration({user,onOpenClass,onDirtyChange,onBusyChange,initialSection,onSectionChange}:{user:User;initialSection?:string;onSectionChange?:(section:string)=>void;onOpenClass:(id:string)=>void;onDirtyChange:(dirty:boolean)=>void;onBusyChange:(busy:boolean)=>void}){
 const navigation=useContext(NavigationGuardContext);
 const auditSearchInput=useRef<HTMLInputElement>(null);
 const codes=user.permission_codes??[],has=(code:string)=>codes.includes(code);
 const features=useModuleFeatures();
 const available=sections.filter(s=>has(s.code)&&(!['ai-calls','prompt-templates','knowledge'].includes(s.id)||!has('system.ai.write'))&&(!['collections','reports'].includes(s.id)||allows(features.data,s.id==='collections'?'content':'reports')));
 const [busy,setBusy]=useState(false),[dirty,setDirty]=useState(false);
 useEffect(()=>{onDirtyChange(dirty);return()=>onDirtyChange(false);},[dirty,onDirtyChange]);
 useEffect(()=>{onBusyChange(busy);return()=>onBusyChange(false);},[busy,onBusyChange]);
 const [tab,setTab]=useState<string>(initialSection??available[0]?.id??'operations'),[query,setQuery]=useState(''),[page,setPage]=useState(1),[response,setResponse]=useState<{key:string;value:any}|null>(null),[error,setError]=useState(''),[refresh,setRefresh]=useState(0),[selected,setSelected]=useState<SelectedAccount[]>([]),[dialog,setDialog]=useState('');
 const [pageSize,setPageSize]=usePersistentPageSize('scoped-administration-'+tab,50);
 const [auditAction,setAuditAction]=useState(''),[auditFrom,setAuditFrom]=useState(''),[auditTo,setAuditTo]=useState('');
 const audit=tab==='audit',dateInvalid=audit&&invalidDateRange(auditFrom,auditTo);
 const clearAudit=()=>{setAuditAction('');setAuditFrom('');setAuditTo('');};
 const current=available.find(s=>s.id===tab);
 const dedicated=['jobs','scheduler','ai-calls','prompt-templates','knowledge','mail-templates'].includes(tab)||tab==='overview'||['reports','storage','ai-management'].includes(tab);
 useEffect(()=>{if(!current&&available.length){setTab(available[0].id);setPage(1);setQuery('');setSelected([]);clearAudit();}},[current,available.map(s=>s.id).join(',')]);
 const requestKey=JSON.stringify([current?.path,page,pageSize,query,refresh,audit?auditAction:'',audit?auditFrom:'',audit?auditTo:'']);
 const data=response?.key===requestKey?response.value:null;
 useEffect(()=>{if(!current||dedicated){setResponse(null);setError('');return;}const controller=new AbortController();setResponse(null);setError('');if(dateInvalid){setError('开始日期不能晚于结束日期');return;}const params=new URLSearchParams({page:String(page),page_size:String(pageSize),search:query});if(audit){params.set('secondary_filter',auditAction);appendDateRange(params,auditFrom,auditTo);}const path=columns[tab]?current.path+'?'+params:current.path;void request(path as ApiRequestPath,'GET',undefined,controller.signal).then(value=>{if(!controller.signal.aborted){if(columns[tab]&&typeof value?.total==='number'&&page>Math.max(1,Math.ceil(value.total/pageSize))){setPage(Math.max(1,Math.ceil(value.total/pageSize)));return;}setResponse({key:requestKey,value});}}).catch(e=>{if(!controller.signal.aborted)setError(e.message);});return()=>controller.abort();},[requestKey,dedicated]);
 const done=()=>{setDialog('');setSelected([]);setRefresh(x=>x+1);};
 const rows=Array.isArray(data)?data:Array.isArray(data?.items)?data.items:null;
 const fields=columns[tab]??[['name','名称'],['status','状态'],['created_at','时间']];
 return <><PageHeading eyebrow="ADMINISTRATION" title="授权管理" description="按已分配角色及管理范围办理业务。"/><ErrorMessage message={error}/><Panel>{(has('directory.import')||has('directory.write')&&selected.length>0||has('class.create'))&&<div className="actions">{has('directory.import')&&<button onClick={()=>setDialog('import')}>导入用户</button>}{has('directory.write')&&selected.length>0&&<button onClick={()=>setDialog('bulk')}>修改选中的 {selected.length} 个用户</button>}{has('class.create')&&<button onClick={()=>setDialog('class')}>创建教学班</button>}</div>}{available.length>0&&<SettingsNavigation label="授权管理页面" disabled={busy} value={tab} onChange={v=>{if(v===tab)return true;if(busy||!navigation.check()||dirty&&!window.confirm('当前页面有未保存的修改，是否离开？'))return false;setDirty(false);setTab(v);onSectionChange?.(v);setPage(1);setQuery('');setSelected([]);clearAudit();}} items={available.map(s=>({id:s.id,label:s.label}))}/>} {current&&!dedicated&&<><div className="admin-filter-form"><div className="admin-filter-fields">{columns[tab]&&<label>搜索<input ref={auditSearchInput} value={query} onChange={e=>{setQuery(e.target.value);setPage(1);}}/></label>}{audit&&<><label>操作标识<input value={auditAction} onChange={e=>{setAuditAction(e.target.value);setPage(1);}}/></label><AdminDateRange from={auditFrom} to={auditTo} disabled={busy} onFrom={v=>{setAuditFrom(v);setPage(1);}} onTo={v=>{setAuditTo(v);setPage(1);}}/></>}</div><div className="admin-filter-actions"><button type="button" className="secondary" disabled={dateInvalid} onClick={()=>setRefresh(x=>x+1)}>刷新</button>{(query||audit&&(auditAction||auditFrom||auditTo))&&<button type="button" className="secondary" onClick={event=>{if(audit&&event.detail===0)auditSearchInput.current?.focus();setQuery('');clearAudit();setPage(1);}}>{audit?'清除筛选':'清除搜索'}</button>}</div></div>{rows?<><div className="table-scroll admin-records" role="region" aria-label={current.label+'记录'} tabIndex={0}><table role="table" className="responsive-record-table"><thead role="rowgroup"><tr role="row">{tab==='directory'&&has('directory.write')&&<th scope="col" role="columnheader">选择</th>}{fields.map(([key,label])=><th key={key} scope="col" role="columnheader">{label}</th>)}{tab==='classrooms'&&<th scope="col" role="columnheader">操作</th>}</tr></thead><tbody role="rowgroup">{rows.map((r:any,i:number)=><tr role="row" key={r.id??i}>{tab==='directory'&&has('directory.write')&&<td role="cell" data-label="选择"><input type="checkbox" aria-label={'选择 '+r.username} disabled={r.id===user.id||r.platform_role==='admin'} checked={selected.some(s=>s.id===r.id)} onChange={e=>setSelected(old=>e.target.checked?[...old,{id:r.id,username:r.username,display_name:r.display_name,avatar_asset_id:r.avatar_asset_id,expected_role:r.platform_role,expected_enabled:r.enabled}]:old.filter(s=>s.id!==r.id))}/></td>}{fields.map(([key,label])=><td key={key} role="cell" data-label={label}>{key==='display_name'?<UserIdentity name={r.display_name} username={r.username} assetId={r.avatar_asset_id}/>:key==='owner'?<UserIdentity name={r.owner} username={r.owner_username} assetId={r.owner_avatar_asset_id}/>:typeof r[key]==='boolean'?(r[key]?'是':'否'):String(r[key]??'—')}</td>)}{tab==='classrooms'&&<td role="cell" data-label="操作"><button className="text-button" onClick={()=>onOpenClass(r.id)}>进入教学班</button></td>}</tr>)}</tbody></table></div>{rows.length===0&&<Empty>没有符合条件的记录。</Empty>}{columns[tab]&&typeof data?.total==='number'&&<div className="workspace-pagination" role="navigation" aria-label="列表分页"><PageSizeSelect pageSize={pageSize} onPageSize={size=>{setPageSize(size);setPage(1);}} disabled={busy}/><button className="secondary" disabled={page<=1} onClick={()=>setPage(p=>p-1)}>上一页</button><span aria-live="polite">第 {page} 页 · 共 {data.total} 条</span><button className="secondary" disabled={page*pageSize>=data.total} onClick={()=>setPage(p=>p+1)}>下一页</button></div>}</>:data?<ReadOnlyAdministration key={tab} section={tab} value={data}/>:!error&&<p role="status">正在加载…</p>}</>}</Panel>{current&&dedicated&&tab==='overview'&&<AdminOverview/>}{current&&dedicated&&tab==='reports'&&<AdminReports canManage={has('system.reports.write')&&has('class.directory')}/>}{current&&dedicated&&tab==='storage'&&<StorageSettings canWrite={has('system.storage.write')}/>}{current&&dedicated&&tab==='ai-management'&&<AiManagement canWrite={has('system.ai.write')} onDirtyChange={setDirty} onBusyChange={setBusy}/>}{current&&tab==='jobs'&&<AdminOperations mode="jobs" currentUserId={user.id} onOpenClass={onOpenClass} canManageJobs={has('system.jobs.write')}/>}
 {current&&tab==='scheduler'&&<AdminScheduler showReports={false} onBusyChange={setBusy} canManage={has('system.jobs.write')}/>}
 {current&&tab==='ai-calls'&&<AiCallRecords/>}{current&&tab==='knowledge'&&<KnowledgeManagement canWrite={has('system.ai.write')} onBusyChange={setBusy}/>}{current&&tab==='prompt-templates'&&<ManagedTemplates family="prompt" canWrite={has('system.ai.write')} onDirtyChange={setDirty} onBusyChange={setBusy}/>}{current&&tab==='mail-templates'&&<ManagedTemplates family="mail" canWrite={has('system.smtp.write')} onDirtyChange={setDirty} onBusyChange={setBusy}/>}{dialog==='import'&&<UserImportDialog onClose={()=>setDialog('')} onDone={done}/>}{dialog==='bulk'&&<UserBulkDialog delegated accounts={selected} onClose={()=>setDialog('')} onDone={done}/>}{dialog==='class'&&<BulkClassDialog delegated admin onClose={()=>setDialog('')} onDone={done}/>}</>;
}
