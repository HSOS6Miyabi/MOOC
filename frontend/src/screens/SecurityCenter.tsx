import {usePersistentPageSize} from '../lib/usePersistentPageSize';
import {AdminSort,AdminSortHeader,AdminPagination,useAdminColumns} from '../components/AdminTableTools';
import {UserIdentity} from '../components/UserAvatar';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {Bell,Clock,FileUp,KeyRound,RefreshCw,ShieldCheck,Trash2,Wrench} from 'lucide-react';
import {request} from '../lib/api';
import {Panel,ErrorMessage,Empty} from '../components/ui';
import SettingsNavigation from '../components/SettingsNavigation';
import Modal from '../components/Modal';
import './security-center.css';

type Policy={
 login_ip_limit:number;login_account_limit:number;login_window_seconds:number;trusted_proxies:string[];
 session_hours:number;confirm_all_roles:boolean;tokens_enabled:boolean;token_max_days:number;token_max_per_user:number;
 maintenance_mode:'off'|'read_only'|'blocked';maintenance_roles:string[];maintenance_message:string;maintenance_allow_active_exams:boolean;
 upload_max_mib:number;upload_extensions:string[];upload_roles:string[];
 alerts_enabled:boolean;alert_login_blocked:boolean;alert_server_errors:boolean;alert_failed_jobs:boolean;
 audit_retention_days:number;login_retention_days:number;alert_retention_days:number;job_log_retention_days:number;cleanup_interval_hours:number;
};
type RecordKind='sessions'|'tokens'|'logins'|'alerts';
type SecurityRecord={
 id:string;user_id?:string|null;username?:string;display_name?:string;avatar_asset_id?:string|null;name?:string;ip?:string;user_agent?:string;login_method?:string;
 created_at:string;expires_at?:string;revoked_at?:string|null;read_only?:boolean;active?:boolean;method?:string;outcome?:string;status?:number;
 kind?:string;message?:string;occurrences?:number;last_seen?:string;acknowledged_at?:string|null;current?:boolean;
};
type Page={items:SecurityRecord[];total:number;page:number;unread:number;token_max_days?:number|null};
const roles:Record<string,string>={admin:'管理员',teacher:'教师',student:'学生'};
const fileTypes=['avif','pdf','docx','pptx','xlsx','mp4','webm','mov','vtt','java','txt','zip'];
const sessionMethods:Record<string,string>={admin:'管理员密钥',ldap:'LDAP',cas:'CAS',cas_start:'CAS 登录入口',local:'本地账号',passkey:'通行密钥登录',passkey_start:'通行密钥登录入口',oidc:'OIDC / SAML',oidc_start:'OIDC / SAML 登录入口',oauth2:'OAuth 2.0',oauth2_start:'OAuth 2.0 登录入口'};
const methods:Record<string,string>={...sessionMethods,mfa_passkey:'通行密钥认证',mfa_totp:'动态验证码认证',mfa_recovery:'恢复码认证'};
const outcomes:Record<string,string>={success:'成功',failure:'失败',blocked:'已拦截',error:'服务异常'};
const alertKinds:Record<string,string>={login_blocked:'登录频率异常',server_error:'服务异常',job_failed:'后台任务失败'};
const date=(value?:string|null)=>value?new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'medium'}).format(new Date(value)):'—';
const labels:Record<RecordKind,string>={sessions:'设备会话',tokens:'API 令牌',logins:'登录日志',alerts:'异常告警'};
const filters:Record<RecordKind,Record<string,string>>={sessions:sessionMethods,tokens:{valid:'有效',expired:'不可用或已过期',revoked:'已撤销'},logins:outcomes,alerts:{unread:'待处理',read:'已确认'}};
const emptyPage:Page={items:[],total:0,page:1,unread:0};
type NumberKey={ [K in keyof Policy]:Policy[K] extends number?K:never }[keyof Policy];
type BooleanKey={ [K in keyof Policy]:Policy[K] extends boolean?K:never }[keyof Policy];
type ListKey={ [K in keyof Policy]:Policy[K] extends string[]?K:never }[keyof Policy];

export default function SecurityCenter({onDirtyChange,onBusyChange,initialTab='policy',onTabChange}:{onDirtyChange:(value:boolean)=>void;onBusyChange:(value:boolean)=>void;initialTab?:'policy'|RecordKind;onTabChange?:(tab:'policy'|RecordKind)=>void}){
 const [tab,setTab]=useState<'policy'|RecordKind>(initialTab);
 const [saved,setSaved]=useState<Policy|null>(null),[policy,setPolicy]=useState<Policy|null>(null),[proxyText,setProxyText]=useState('');
 const [saving,setSaving]=useState(false),[loading,setLoading]=useState(false),[policyRevision,setPolicyRevision]=useState(0);
 const [error,setError]=useState(''),[notice,setNotice]=useState('');
 const busy=loading||saving;
 const dirty=!!policy&&!!saved&&(JSON.stringify(policy)!==JSON.stringify(saved)||proxyText!==saved.trusted_proxies.join('\n'));
 useEffect(()=>{onDirtyChange(dirty);return()=>onDirtyChange(false);},[dirty,onDirtyChange]);
 useEffect(()=>{onBusyChange(saving);return()=>onBusyChange(false);},[saving,onBusyChange]);
 useEffect(()=>{
  if(tab!=='policy')return;
  const controller=new AbortController(),{signal}=controller;
  setLoading(true);setError('');setNotice('');
  void request<Policy>('/admin/security/policy','GET',undefined,signal).then(data=>{
   if(!signal.aborted){setPolicy(data);setSaved(data);setProxyText(data.trusted_proxies.join('\n'));}
  }).catch(e=>{if(!signal.aborted)setError(e.message);}).finally(()=>{if(!signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[tab,policyRevision]);
 function change<K extends keyof Policy>(key:K,value:Policy[K]){setPolicy(p=>p?{...p,[key]:value}:p);}
 async function save(e:FormEvent){
  e.preventDefault();if(!policy||!saved||busy||!dirty)return;
  const next={...policy,trusted_proxies:proxyText.split(/[\s,，]+/).map(s=>s.trim()).filter(Boolean)};
  if(!window.confirm('保存安全策略？新策略将立即影响相应的系统访问和文件上传。'))return;
  setSaving(true);setError('');setNotice('');
  try{const result=await request<Policy>('/admin/security/policy','PATCH',{previous:saved,policy:next});setPolicy(result);setSaved(result);setProxyText(result.trusted_proxies.join('\n'));setNotice('安全策略已保存。');}
  catch(e){setError((e as Error).message);}finally{setSaving(false);}
 }
 async function cleanup(){
  if(dirty||busy||!window.confirm('按已保存的保留期限立即清理过期日志及会话？此操作无法撤销。'))return;
  setSaving(true);setError('');setNotice('');
  try{const result=await request<Record<string,number>>('/admin/security/cleanup','POST',{});setNotice('清理完成：操作日志 '+result.audit+' 条，登录日志 '+result.logins+' 条，告警 '+result.alerts+' 条，任务日志 '+result.job_logs+' 条，过期会话 '+result.expired_sessions+' 个。');}
  catch(e){setError((e as Error).message);}finally{setSaving(false);}
 }
 const number=(key:NumberKey,label:string,min:number,max:number)=><label key={key}>{label}<input type="number" required min={min} max={max} step={1} value={Number.isFinite(policy?.[key])?policy![key]:''} onChange={e=>change(key,e.target.valueAsNumber)}/></label>;
 const toggle=(key:BooleanKey,label:string)=><label className="security-check" key={key}><input type="checkbox" checked={!!policy?.[key]} onChange={e=>change(key,e.target.checked)}/><span>{label}</span></label>;
 const checks=(key:ListKey,items:string[],names:Record<string,string>={})=><div className="security-check-grid">{items.map(item=><label className="security-check" key={item}><input type="checkbox" checked={!!policy?.[key].includes(item)} onChange={e=>change(key,e.target.checked?[...(policy?.[key]||[]),item]:(policy?.[key]||[]).filter(x=>x!==item))}/><span>{names[item]||item.toUpperCase()}</span></label>)}</div>;
 return <div className="security-center">
  <SettingsNavigation label="安全管理分类" value={tab} disabled={saving} onChange={v=>{if(v===tab)return true;if(saving)return false;if(dirty&&!window.confirm('放弃尚未保存的安全策略？'))return false;if(dirty&&saved){setPolicy(saved);setProxyText(saved.trusted_proxies.join('\n'));}setError('');setNotice('');if(onTabChange)onTabChange(v as 'policy'|RecordKind);else setTab(v as 'policy'|RecordKind);}} items={[{id:'policy',label:'安全策略'},{id:'sessions',label:labels.sessions},{id:'tokens',label:labels.tokens},{id:'logins',label:labels.logins},{id:'alerts',label:labels.alerts}]}/>
  <ErrorMessage message={error}/>{notice&&<p role="status" className="notice">{notice}</p>}
  {tab==='policy'&&!policy&&<Panel title="安全策略"><p role="status">{busy?'正在读取安全策略…':'无法读取安全策略。'}</p><button className="secondary" disabled={busy} onClick={()=>setPolicyRevision(n=>n+1)}>重新加载</button></Panel>}
  {tab==='policy'&&policy&&<form onSubmit={save}>
   <div className="security-toolbar"><button className="secondary" type="button" disabled={busy} onClick={()=>{if(!dirty||window.confirm('放弃尚未保存的修改并重新读取安全策略？'))setPolicyRevision(n=>n+1);}}><RefreshCw size={16}/>刷新安全策略</button></div>
   <fieldset className="security-fields" disabled={busy}>
    <Panel title="登录安全与账号权限"><div className="security-section-heading"><ShieldCheck size={22}/><p>限制来自同一网络地址及同一账号的登录尝试次数，管理员授权须明确确认目标账号。</p></div><div className="form-grid">
     {number('login_window_seconds','登录频率统计周期（秒）',10,3600)}{number('login_ip_limit','每个来源地址的尝试次数',1,100000)}{number('login_account_limit','每个账号的尝试次数',1,10000)}{number('session_hours','新登录会话有效期（小时，默认 30 天）',1,2160)}
     </div>{toggle('confirm_all_roles','服务端要求确认所有角色变更（授予管理员权限始终需要确认）')}
     <label>可信反向代理地址（每行一个 IPv4 或 IPv6 地址）<textarea rows={3} value={proxyText} onChange={e=>setProxyText(e.target.value)} placeholder="仅填写由管理员控制的代理服务器地址"/></label><p className="muted">仅在直接连接来自此列表中的代理服务器时，才采用 X-Forwarded-For 的最后一个地址。未配置时使用实际连接地址。CAS 的密码校验由身份认证服务负责。</p>
    </Panel>
    <Panel title="API 令牌策略"><div className="security-section-heading"><KeyRound size={22}/><p>统一限制外部接入令牌的签发、使用和有效期。</p></div>{toggle('tokens_enabled','允许使用和创建 API 令牌')}<div className="form-grid">{number('token_max_days','最长有效期（天）',1,90)}{number('token_max_per_user','每个账号最多有效令牌',1,100)}</div><p className="muted">禁用令牌或缩短最长有效期将立即影响现有令牌的访问权限。数量限制适用于新令牌的签发。</p></Panel>
    <Panel title="维护模式"><div className="security-section-heading"><Wrench size={22}/><p>选择受影响的用户角色和访问范围，管理员仍可进入后台恢复服务。</p></div><div className="form-grid"><label>维护方式<select value={policy.maintenance_mode} onChange={e=>change('maintenance_mode',e.target.value as Policy['maintenance_mode'])}><option value="off">正常运行</option><option value="read_only">只读维护（限制写入）</option><option value="blocked">暂停业务访问</option></select></label></div><p className="security-field-title">受影响的角色</p>{checks('maintenance_roles',['teacher','student'],roles)}{toggle('maintenance_allow_active_exams','保持已开始的安全考试正常进行')}<label>维护公告<textarea required maxLength={500} rows={3} value={policy.maintenance_message} onChange={e=>change('maintenance_message',e.target.value)}/></label></Panel>
    <Panel title="文件上传策略"><div className="security-section-heading"><FileUp size={22}/><p>对普通上传、分片上传、对象存储直传及编程题文件导入实施限制。</p></div><div className="form-grid">{number('upload_max_mib','单个文件最大大小（MiB）',1,8192)}</div><p className="security-field-title">允许上传的角色</p>{checks('upload_roles',Object.keys(roles),roles)}<p className="security-field-title">允许上传的文件扩展名</p>{checks('upload_extensions',fileTypes)}<p className="muted">现有文件格式验证、角色权限及各上传接口的大小上限继续有效。</p></Panel>
    <Panel title="异常告警"><div className="security-section-heading"><Bell size={22}/><p>异常事件将显示在管理员工作台，并在确认处理前保留待处理标记。</p></div>{toggle('alerts_enabled','启用异常告警')}<div className="security-check-grid">{toggle('alert_login_blocked','登录频率异常')}{toggle('alert_server_errors','接口服务异常')}{toggle('alert_failed_jobs','后台任务失败')}</div></Panel>
    <Panel title="日志保留与自动清理"><div className="security-section-heading"><Clock size={22}/><p>按各类日志的保留期限自动清理记录。任务记录仍会保留，仅清除过期任务的执行日志。</p></div><div className="form-grid">{number('audit_retention_days','操作日志保留（天）',1,3650)}{number('login_retention_days','登录日志保留（天）',1,3650)}{number('alert_retention_days','异常告警保留（天）',1,3650)}{number('job_log_retention_days','任务执行日志保留（天）',1,3650)}{number('cleanup_interval_hours','自动清理间隔（小时）',1,8760)}</div><button className="secondary" type="button" disabled={dirty||busy} onClick={()=>void cleanup()}><Trash2 size={16}/>立即清理过期记录</button>{dirty&&<small className="muted">请先保存策略，再执行清理。</small>}</Panel>
   </fieldset>
   <div className={'security-save-bar'+(dirty?' dirty':'')}><span role="status">{dirty?'有未保存的修改':'安全策略已同步'}</span><div className="row-actions"><button type="button" className="secondary" disabled={!dirty||busy} onClick={()=>{if(saved){setPolicy(saved);setProxyText(saved.trusted_proxies.join('\n'));}}}>放弃修改</button><button type="submit" disabled={!dirty||busy}>{busy?'正在保存…':'保存安全策略'}</button></div></div>
  </form>}
  {tab!=='policy'&&<SecurityRecords key={tab} kind={tab} onBusyChange={setSaving}/>}
 </div>;
}

function SecurityRecords({kind,onBusyChange}:{kind:RecordKind;onBusyChange:(v:boolean)=>void}){
 const logSearchInput=useRef<HTMLInputElement>(null);
 const isLog=kind==='logins'||kind==='alerts';
 const [data,setData]=useState<Page>(emptyPage),[search,setSearch]=useState(''),[query,setQuery]=useState(''),[filter,setFilter]=useState(''),[page,setPage]=useState(1),[pageSize,setPageSize]=usePersistentPageSize('security-records:'+kind,50),[sort,setSort]=useState(''),[direction,setDirection]=useState('desc'),[dateFrom,setDateFrom]=useState(''),[dateTo,setDateTo]=useState('');
 const [error,setError]=useState(''),[notice,setNotice]=useState(''),[refresh,setRefresh]=useState(0),[shorten,setShorten]=useState<SecurityRecord|null>(null),[days,setDays]=useState(1);
 const [loading,setLoading]=useState(false),[saving,setSaving]=useState(false);
 const busy=loading||saving;
 useEffect(()=>{onBusyChange(saving);return()=>onBusyChange(false);},[saving,onBusyChange]);
 useEffect(()=>{
  const controller=new AbortController();setLoading(true);setError('');
  const params=new URLSearchParams({search:query,filter,page:String(page),page_size:String(pageSize),sort,direction});if(dateFrom)params.set('date_from',dateFrom);if(dateTo)params.set('date_to',dateTo);
  void request<Page>(`/admin/security/records/${kind}?${params}`,'GET',undefined,controller.signal).then(result=>{if(!controller.signal.aborted){const last=Math.max(1,Math.ceil(result.total/pageSize));if(page>last)setPage(last);else setData(result);}}).catch(e=>{if(!controller.signal.aborted)setError(e.message);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[kind,query,filter,page,refresh,pageSize,sort,direction,dateFrom,dateTo]);
 async function mutate(action:()=>Promise<unknown>,message:string){
  setSaving(true);setError('');setNotice('');
  try{await action();setNotice(message);setRefresh(r=>r+1);if(kind==='alerts')window.dispatchEvent(new Event('security-alerts-updated'));return true;}catch(e){setError((e as Error).message);return false;}finally{setSaving(false);}
 }
 const tokenAction=(r:SecurityRecord,body:object,message:string)=>mutate(()=>request(`/admin/security/tokens/${r.id}`,'PATCH',body),message);
 const columns=kind==='sessions'?['账号 / 设备','来源地址','登录时间 / 到期时间','操作']:kind==='tokens'?['账号 / 令牌','状态','创建时间 / 到期时间','操作']:kind==='logins'?['账号 / 登录方式','结果','来源地址 / 设备','时间']:['告警 / 详情','次数','时间 / 状态','操作'];
 const sortOptions:Record<string,string>=kind==='sessions'?{name:'账号',ip:'来源地址',created:'登录时间',expires:'到期时间'}:kind==='tokens'?{name:'账号',token:'令牌名称',read_only:'只读限制',created:'创建时间',expires:'到期时间'}:kind==='logins'?{name:'账号',outcome:'结果',ip:'来源地址',created:'时间'}:{name:'告警类型',occurrences:'次数',created:'最后出现时间'};
 const fields=kind==='sessions'?['name','ip','created','']:kind==='tokens'?['token','read_only','created','']:kind==='logins'?['name','outcome','ip','created']:['name','occurrences','created',''];
 const cols=useAdminColumns('security-'+kind,columns.map((c,i)=>i===0||c==='操作'?'':c));
 const changeSort=(s:string,d:string)=>{setSort(s);setDirection(d);setPage(1);};
 return <Panel title={labels[kind]}>
  <p className="muted">{kind==='sessions'?'查看各设备的登录会话。撤销后，相应设备的后续请求将被拒绝。':kind==='tokens'?'查看所有接入令牌，限制为只读、缩短有效期或撤销。令牌明文不予显示。':kind==='logins'?'查询成功、失败、已拦截及异常的登录记录。':'待处理告警 '+data.unread+' 条。确认表示管理员已知悉该事件。'}</p>
  <ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}
  <form className="admin-filter-form" onSubmit={e=>{e.preventDefault();setQuery(search);setPage(1);setRefresh(r=>r+1);}}><div className="admin-filter-fields"><label>搜索<input ref={logSearchInput} value={search} onChange={e=>setSearch(e.target.value)} placeholder={kind==='alerts'?'告警内容':'账号、名称或来源地址'}/></label><label>筛选<select value={filter} onChange={e=>{setFilter(e.target.value);setPage(1);}}><option value="">全部</option>{Object.entries(filters[kind]).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label><label>开始日期（UTC）<input type="date" value={dateFrom} max={dateTo||undefined} disabled={busy} onChange={e=>{setDateFrom(e.target.value);setPage(1);}}/></label><label>结束日期（UTC）<input type="date" value={dateTo} min={dateFrom||undefined} disabled={busy} onChange={e=>{setDateTo(e.target.value);setPage(1);}}/></label><AdminSort options={sortOptions} sort={sort} direction={direction} disabled={busy} onSort={s=>changeSort(s,direction)} onDirection={d=>changeSort(sort,d)}/></div><div className="admin-filter-actions">{cols.control}<button disabled={busy}>查询</button><button type="button" className="secondary" disabled={busy} onClick={event=>{if(isLog&&event.detail===0)logSearchInput.current?.focus();setSearch('');setQuery('');setFilter('');setDateFrom('');setDateTo('');setSort('');setDirection('desc');setPage(1);}}>重置筛选</button><button type="button" className="secondary" disabled={busy} onClick={()=>setRefresh(r=>r+1)}><RefreshCw size={16}/>刷新</button></div></form>
  {busy&&!data.items.length?<p role="status">正在读取记录…</p>:!data.items.length?(isLog&&error?null:<Empty>暂无符合条件的记录。</Empty>):<div className="table-scroll admin-records" tabIndex={0} role="region" aria-label={labels[kind]+'表'}><table className="responsive-record-table admin-configurable-table" data-hidden={cols.hidden} role="table"><thead role="rowgroup"><tr role="row">{columns.map((c,i)=>fields[i]?<AdminSortHeader key={c} label={c} field={fields[i]} sort={sort} direction={direction} onChange={changeSort} disabled={busy}/>:<th key={c} role="columnheader">{c}</th>)}</tr></thead><tbody role="rowgroup">{data.items.map(r=><tr key={r.id} role="row">
   {kind==='sessions'?<><td role="cell" data-label={columns[0]}><UserIdentity name={r.display_name} username={r.username} assetId={r.avatar_asset_id} size={32} detail={methods[r.login_method||'']||'历史会话'}/><small className="security-device identity-extra">{r.user_agent||'未知设备'}</small></td><td role="cell" data-label={columns[1]}>{r.ip||'未知'}</td><td role="cell" data-label={columns[2]}>{date(r.created_at)}<small>到期：{date(r.expires_at)}</small></td><td role="cell" data-label={columns[3]}><button type="button" className="text-button" disabled={busy||r.current} onClick={()=>{if(window.confirm('撤销 '+r.username+' 的此设备会话？'))void mutate(()=>request(`/admin/security/sessions/${r.id}`,'DELETE'),'已撤销设备会话。');}}>{r.current?'当前设备':'撤销会话'}</button></td></>:
   kind==='tokens'?<><td role="cell" data-label={columns[0]}><UserIdentity name={r.display_name} username={r.username} assetId={r.avatar_asset_id} size={32}/><small className="identity-extra" title={r.name}>令牌：{r.name}</small></td><td role="cell" data-label={columns[1]}><span className={'security-state '+(r.active?'active':'inactive')}>{r.revoked_at?'已撤销':r.active?'有效':'不可用'}</span><small>{r.read_only?'仅允许读取':'按账号权限访问'}</small></td><td role="cell" data-label={columns[2]}>{date(r.created_at)}<small>到期：{date(r.expires_at)}</small></td><td role="cell" data-label={columns[3]}><div className="row-actions"><button type="button" className="text-button" disabled={busy||!!r.revoked_at||r.read_only} onClick={()=>{if(window.confirm('将令牌“'+r.name+'”限制为只读？'))void tokenAction(r,{read_only:true},'已限制令牌为只读。');}}>限制只读</button><button type="button" className="text-button" disabled={busy||!!r.revoked_at} onClick={()=>{setError('');setShorten(r);setDays(1);}}>缩短有效期</button><button type="button" className="text-button" disabled={busy||!!r.revoked_at} onClick={()=>{if(window.confirm('撤销令牌“'+r.name+'”？'))void tokenAction(r,{revoke:true},'已撤销令牌。');}}>撤销</button></div></td></>:
   kind==='logins'?<><td role="cell" data-label={columns[0]}>{r.user_id?<UserIdentity name={r.display_name} username={r.username} assetId={r.avatar_asset_id} size={32} detail={methods[r.method||'']||r.method}/>:<><strong>{r.username||'未知账号'}</strong><small>{methods[r.method||'']||r.method}</small></>}</td><td role="cell" data-label={columns[1]}><span className={'security-state '+(r.outcome==='success'?'active':'inactive')}>{outcomes[r.outcome||'']||r.outcome}</span><small>HTTP {r.status}</small></td><td role="cell" data-label={columns[2]}>{r.ip||'未知'}<small className="security-device">{r.user_agent||'未知设备'}</small></td><td role="cell" data-label={columns[3]}>{date(r.created_at)}</td></>:
   <><td role="cell" data-label={columns[0]}><strong>{alertKinds[r.kind||'']||r.kind}</strong><small>{r.message}</small></td><td role="cell" data-label={columns[1]}>{r.occurrences}</td><td role="cell" data-label={columns[2]}>{date(r.last_seen)}<small>{r.acknowledged_at?'已确认：'+date(r.acknowledged_at):'待处理'}</small></td><td role="cell" data-label={columns[3]}><button type="button" className="text-button" disabled={busy||!!r.acknowledged_at} onClick={()=>void mutate(()=>request(`/admin/security/alerts/${r.id}`,'POST',{}),'已确认告警。')}>确认处理</button></td></>}
   </tr>)}</tbody></table></div>}
   <AdminPagination page={page} total={data.total} pageSize={pageSize} disabled={busy} onPage={setPage} onPageSize={n=>{setPageSize(n);setPage(1);}}/>
   {shorten&&<Modal title="缩短令牌有效期" onDismiss={()=>{if(!busy)setShorten(null);}}><div className="dialog profile-editor"><h2>缩短令牌有效期</h2><p className="security-device">{shorten.name}</p><p className="muted">当前到期时间：{date(shorten.expires_at)}。此操作仅会缩短有效期。</p><ErrorMessage message={error}/><form onSubmit={async e=>{e.preventDefault();if(busy)return;if(await tokenAction(shorten,{shorten_days:days},'已缩短令牌有效期。'))setShorten(null);}}><label>从现在起最多有效（天）<input type="number" required min={1} max={data.token_max_days??90} value={Number.isFinite(days)?days:''} onChange={e=>setDays(e.target.valueAsNumber)}/></label><div className="row-actions"><button className="secondary" type="button" disabled={busy} onClick={()=>setShorten(null)}>取消</button><button disabled={busy} type="submit">确认缩短</button></div></form></div></Modal>}
 </Panel>;
}
