import {effectiveEffort,ModelProtocolFields,ReasoningEffortControl,ReasoningDisclosure,ThinkingStatus,type ModelProtocol,type ReasoningStyle,type ReasoningEffort} from '../components/AiReasoning';
import ModuleSettings from '../components/ModuleSettings';
import {allows,useModuleFeatures} from '../lib/features';
import AdminReports from './AdminReports';
import AdminScheduler from './AdminScheduler';
import AdminFiles from './AdminFiles';
import AdminMaintenance from './AdminMaintenance';
import {useContext,useEffect,useState,type FormEvent} from 'react';
import {NavigationGuardContext} from '../lib/navigationGuard';
import {request} from '../lib/api';
import AdminOperations,{AdminOverview} from './AdminOperations';
import type {Profile} from '../components/ProfileForm';
import AdminCourses from './AdminCourses';
import {AcademicCatalog} from '../components/AcademicManagement';
import AiManagement from './AiManagement';
import AdminNotifications from './AdminNotifications';
import SecurityCenter from './SecurityCenter';
import type {SecurityTab} from '../lib/workspaceRoute';
import RuntimeSettings from './RuntimeSettings';
import StorageSettings from '../components/StorageSettings';
import {PageHeading,Panel,ErrorMessage} from '../components/ui';
import RoleManagement from './RoleManagement';
import AdminNavigation,{adminGroups} from '../components/AdminNavigation';
import RecycleBin from './RecycleBin';

type AiSettings={
 reasoning_efforts?:ReasoningEffort[];
 protocol?:ModelProtocol;
 reasoning_style?:ReasoningStyle;
 base_url:string;
 model:string;
 api_key_configured:boolean;
 timeout_seconds:number;
 assistant_rate_limit_per_minute:number;
 quality_max_calls_per_job:number;
};

export default function AdminUsers({currentUserId,onOpenClass,onProfileSaved,onDirtyChange,onBusyChange,initialSection,onSectionChange,securityTab,onSecurityTabChange}:{initialSection?:string;onSectionChange?:(section:string)=>void;securityTab?:SecurityTab;onSecurityTabChange?:(tab:SecurityTab)=>void;currentUserId:string;onOpenClass:(id:string,tab?:string)=>void;onProfileSaved:(value:Profile)=>void;onDirtyChange:(dirty:boolean)=>void;onBusyChange:(busy:boolean)=>void}){
 const navigation=useContext(NavigationGuardContext);
 const featureQuery=useModuleFeatures();
 const [localTab,setLocalTab]=useState(initialSection??'overview'),[error,setError]=useState(''),[notice,setNotice]=useState(''),[testing,setTesting]=useState(false);
 const [effort,setEffort]=useState<ReasoningEffort>('off'),[testReasoning,setTestReasoning]=useState('');
 const [runtimeDirty,setRuntimeDirty]=useState(false),[runtimeBusy,setRuntimeBusy]=useState(false);
 const [securityDirty,setSecurityDirty]=useState(false),[securityBusy,setSecurityBusy]=useState(false);
 const [savedAi,setSavedAi]=useState<AiSettings|null>(null);
 const [ai,setAi]=useState<AiSettings|null>(null),[apiKey,setApiKey]=useState(''),[clearApiKey,setClearApiKey]=useState(false),[savingAi,setSavingAi]=useState(false);
 const visibleGroups=adminGroups.map(group=>({...group,items:group.items.filter(item=>item.id==='reports'?allows(featureQuery.data,'reports'):item.id==='courses'?allows(featureQuery.data,'content'):item.id==='recycle'?allows(featureQuery.data,'recycle'):true)})).filter(group=>group.items.length>0);
 const requestedTab=onSectionChange?initialSection??'overview':localTab;
 const tab=featureQuery.data&&!visibleGroups.some(group=>group.items.some(item=>item.id===requestedTab))?'overview':requestedTab;
 const aiDirty=JSON.stringify(ai)!==JSON.stringify(savedAi)||!!apiKey||clearApiKey;
 const [advancedDirty,setAdvancedDirty]=useState(false),[advancedBusy,setAdvancedBusy]=useState(false);
 const dirty=runtimeDirty||securityDirty||advancedDirty||(tab==='ai'&&aiDirty),busy=runtimeBusy||securityBusy||advancedBusy||savingAi||testing;
 useEffect(()=>{onDirtyChange(dirty);return()=>onDirtyChange(false);},[dirty,onDirtyChange]);
 useEffect(()=>{onBusyChange(busy);return()=>onBusyChange(false);},[busy,onBusyChange]);
 useEffect(()=>{if(tab!=='ai')return;const controller=new AbortController();setAi(null);setSavedAi(null);setTestReasoning('');setApiKey('');setClearApiKey(false);void request<AiSettings>('/admin/ai-settings','GET',undefined,controller.signal).then(value=>{if(!controller.signal.aborted){setAi(value);setSavedAi(value);}}).catch(e=>{if(!controller.signal.aborted)setError(e.message);});return()=>controller.abort();},[tab]);
 async function testAi(){setTesting(true);setError('');setNotice('');setTestReasoning('');try{const value=await request<{elapsed_ms:number;reasoning?:string}>('/admin/ai-test','POST',{reasoning_effort:effectiveEffort(effort,savedAi?.reasoning_efforts)});setNotice('模型连接成功，耗时 '+value.elapsed_ms+' 毫秒。');setTestReasoning(value.reasoning||'');}catch(e){setError((e as Error).message);}finally{setTesting(false);}}
 async function saveAi(e:FormEvent){
  e.preventDefault();if(!ai||!savedAi||!aiDirty||busy)return;
  setSavingAi(true);setError('');setNotice('');setTestReasoning('');
  try{
   const value=await request<AiSettings>('/admin/ai-settings','PATCH',{
    ...(ai.protocol!==savedAi.protocol?{protocol:ai.protocol}:{}),
    ...(ai.reasoning_style!==savedAi.reasoning_style?{reasoning_style:ai.reasoning_style}:{}),
    ...(ai.base_url!==savedAi.base_url?{base_url:ai.base_url}:{}),
    ...(ai.model!==savedAi.model?{model:ai.model}:{}),
    ...(apiKey?{api_key:apiKey}:{}),
    ...(clearApiKey?{clear_api_key:true}:{}),
    ...(ai.timeout_seconds!==savedAi.timeout_seconds?{timeout_seconds:ai.timeout_seconds}:{}),
    ...(ai.assistant_rate_limit_per_minute!==savedAi.assistant_rate_limit_per_minute?{assistant_rate_limit_per_minute:ai.assistant_rate_limit_per_minute}:{}),
    ...(ai.quality_max_calls_per_job!==savedAi.quality_max_calls_per_job?{quality_max_calls_per_job:ai.quality_max_calls_per_job}:{})
   });
   setAi(value);setSavedAi(value);setApiKey('');setClearApiKey(false);setNotice('AI 服务配置已保存。');
  }catch(e){setError((e as Error).message);}finally{setSavingAi(false);}
 }
 async function resetAi(){
  if(!window.confirm('恢复 AI 服务的部署配置？已保存的模型参数和密钥将被移除。'))return;
  setSavingAi(true);setError('');setNotice('');
  try{const value=await request<AiSettings>('/admin/ai-settings','PATCH',{reset_to_environment:true});setAi(value);setSavedAi(value);setApiKey('');setClearApiKey(false);setNotice('已恢复 AI 服务的部署配置。');}catch(e){setError((e as Error).message);}finally{setSavingAi(false);}
 }
 function navigate(v:string){if(v===tab)return true;if(busy||!navigation.check())return false;if(dirty&&!window.confirm('当前页面有未保存的修改，是否放弃？'))return false;if(onSectionChange)onSectionChange(v);else setLocalTab(v);setError('');setNotice('');}
 return <div className="admin-settings-shell"><PageHeading eyebrow="ADMINISTRATION" title="系统管理" description="管理账号、教学班、服务配置、文件存储、后台任务与操作日志。"/><div className="admin-workspace"><AdminNavigation value={tab} onChange={navigate} disabled={busy} groups={visibleGroups}/><div className="admin-workspace-content"><p className="muted" aria-label="当前管理页面">{visibleGroups.find(g=>g.items.some(i=>i.id===tab))?.label} / {visibleGroups.flatMap(g=>g.items).find(i=>i.id===tab)?.label}</p><ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}
 {tab==='features'&&<ModuleSettings onBusyChange={setAdvancedBusy}/>}
 {tab==='roles'&&<RoleManagement onBusyChange={setAdvancedBusy} onDirtyChange={setAdvancedDirty}/>}
 {tab==='ai-management'&&<AiManagement onDirtyChange={setAdvancedDirty} onBusyChange={setAdvancedBusy}/>} {tab==='announcements'&&<AdminNotifications onDirtyChange={setAdvancedDirty} onBusyChange={setAdvancedBusy}/>}
 {tab==='overview'&&<><AdminOverview onNavigate={navigate}/><Panel title="管理工作台"><div className="admin-workbench">{visibleGroups.filter(g=>g.items.some(i=>i.id!=='overview')).map(g=><section key={g.label}><h3>{g.label}</h3>{g.items.filter(i=>i.id!=='overview').map(i=><button key={i.id} type="button" className="secondary" disabled={busy} onClick={()=>navigate(i.id)}>{i.label}</button>)}</section>)}</div></Panel></>}{tab==='recycle'&&allows(featureQuery.data,'recycle')&&<RecycleBin isAdmin embedded/>}{tab==='academic'&&<AcademicCatalog/>}{tab==='security'&&<SecurityCenter key={securityTab??'policy'} initialTab={securityTab??'policy'} onTabChange={onSecurityTabChange} onDirtyChange={setSecurityDirty} onBusyChange={setSecurityBusy}/>}{tab==='storage'&&<StorageSettings/>}{tab==='files'&&<AdminFiles/>}{tab==='maintenance'&&<AdminMaintenance onDirtyChange={setAdvancedDirty} onBusyChange={setAdvancedBusy}/>}{tab==='runtime'&&<RuntimeSettings onDirtyChange={setRuntimeDirty} onBusyChange={setRuntimeBusy}/>}{['directory','classrooms','jobs','audit'].includes(tab)&&<AdminOperations key={tab} mode={tab as 'directory'|'classrooms'|'jobs'|'audit'} currentUserId={currentUserId} onOpenClass={onOpenClass} onProfileSaved={onProfileSaved}/>}{tab==='courses'&&allows(featureQuery.data,'content')&&<AdminCourses/>}{tab==='reports'&&allows(featureQuery.data,'reports')&&<AdminReports/>}{tab==='scheduler'&&<AdminScheduler showReports={allows(featureQuery.data,'reports')} onBusyChange={setAdvancedBusy} onOpenBackups={()=>navigate('maintenance')}/>}{tab==='ai'&&ai&&<Panel title="AI 服务"><form onSubmit={saveAi}>
  <fieldset disabled={busy} className="settings-fields"><div className="form-grid">
   <ModelProtocolFields protocol={ai.protocol||'chat_completions'} style={ai.reasoning_style||'auto'} onProtocolChange={protocol=>setAi({...ai,protocol})} onStyleChange={reasoning_style=>setAi({...ai,reasoning_style})}/>
   <label>兼容接口地址<input type="url" placeholder="https://provider.example/v1" value={ai.base_url} onChange={e=>setAi({...ai,base_url:e.target.value})}/></label>
   <label>模型名称<input maxLength={200} placeholder="model-name" value={ai.model} onChange={e=>setAi({...ai,model:e.target.value})}/></label>
   <label>API 密钥<input type="password" autoComplete="new-password" placeholder={ai.api_key_configured?'已配置，留空保持不变':'尚未配置'} value={apiKey} onChange={e=>{setApiKey(e.target.value);if(e.target.value)setClearApiKey(false);}}/></label>
   <label>请求超时（秒）<input type="number" min={1} max={600} value={ai.timeout_seconds} onChange={e=>setAi({...ai,timeout_seconds:Number(e.target.value)})}/></label>
   <label>每名学生每分钟助教问题数<input type="number" min={1} max={120} value={ai.assistant_rate_limit_per_minute} onChange={e=>setAi({...ai,assistant_rate_limit_per_minute:Number(e.target.value)})}/></label>
   <label>单次代码审阅模型调用上限<input type="number" min={1} max={40} value={ai.quality_max_calls_per_job} onChange={e=>setAi({...ai,quality_max_calls_per_job:Number(e.target.value)})}/></label>
  </div>
  <label className="checkbox"><input type="checkbox" checked={clearApiKey} onChange={e=>{setClearApiKey(e.target.checked);if(e.target.checked)setApiKey('');}}/>清除当前 API 密钥</label></fieldset>
  <p className="muted">密钥只保存在服务器端，页面不会读取或显示密钥内容。留空时保留现有密钥。清空服务地址或模型名称可停用模型服务；恢复部署配置后使用环境变量。</p>
  <ReasoningEffortControl value={effort} options={savedAi?.reasoning_efforts} onChange={setEffort} disabled={busy}/><ThinkingStatus active={testing}/><ReasoningDisclosure reasoning={testReasoning}/>
  <div className="actions workspace-actions"><button type="button" className="secondary" disabled={savingAi||testing} onClick={()=>void resetAi()}>恢复部署配置</button><button type="button" className="secondary" disabled={savingAi||testing||!aiDirty} onClick={()=>{setAi(savedAi);setApiKey('');setClearApiKey(false);}}>取消修改</button><button type="submit" disabled={busy||!aiDirty}>{savingAi?'正在保存…':'保存 AI 配置'}</button><button type="button" className="secondary" disabled={savingAi||testing||aiDirty} onClick={()=>void testAi()}>{testing?'正在测试…':'测试已保存的 AI 配置'}</button></div>
 </form></Panel>}
</div></div></div>;
}
