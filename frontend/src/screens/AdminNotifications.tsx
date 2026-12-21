import './admin-settings-layouts.css';
import {usePersistentPageSize} from '../lib/usePersistentPageSize';
import ManagedTemplates from './ManagedTemplates';
import {AdminSort,AdminSortHeader,AdminPagination,useAdminColumns} from '../components/AdminTableTools';
import AdminDateRange,{appendDateRange,invalidDateRange} from '../components/AdminDateRange';
import EmailPreferences from '../components/EmailPreferences';
import {UserIdentity} from '../components/UserAvatar';
import {useEffect,useRef,useState} from 'react';
import {request} from '../lib/api';
import {Panel,Empty,ErrorMessage,Tabs} from '../components/ui';

type Smtp={enabled:boolean;url:string;username:string;from:string;password_configured:boolean};
type Audience={roles:string[];departments:string[];classes:string[]};
type Announcement={id:string;title:string;body:string;author:string;author_username?:string|null;author_avatar_asset_id?:string|null;audience:Audience;created_at:string;recipients:number;read:number;emails_sent:number;emails_pending:number;emails_failed:number;emails_disabled:number;send_email:boolean};
const roleNames:Record<string,string>={admin:'管理员',teacher:'教师',student:'学生'};
const initialAudience=():Audience=>({roles:[],departments:[],classes:[]});
export default function AdminNotifications({onDirtyChange,onBusyChange}:{onDirtyChange:(v:boolean)=>void;onBusyChange:(v:boolean)=>void}){
 const [tab,setTab]=useState('announcements'),[announcementRevision,setAnnouncementRevision]=useState(0),[options,setOptions]=useState<{departments:string[];classes:{id:string;name:string}[]}>({departments:[],classes:[]}),[smtp,setSmtp]=useState<Smtp|null>(null),[saved,setSaved]=useState<Smtp|null>(null),[password,setPassword]=useState(''),[clearPassword,setClearPassword]=useState(false),[to,setTo]=useState(''),[title,setTitle]=useState(''),[body,setBody]=useState(''),[audience,setAudience]=useState(initialAudience),[all,setAll]=useState(false),[email,setEmail]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[departmentSearch,setDepartmentSearch]=useState(''),[classSearch,setClassSearch]=useState('');
 const [templateDirty,setTemplateDirty]=useState(false),[templateBusy,setTemplateBusy]=useState(false),[preferenceBusy,setPreferenceBusy]=useState(false);
 const [audienceLoading,setAudienceLoading]=useState(true),[audienceError,setAudienceError]=useState(''),[audienceReload,setAudienceReload]=useState(0),[smtpLoading,setSmtpLoading]=useState(true),[smtpError,setSmtpError]=useState(''),[smtpReload,setSmtpReload]=useState(0);
 const actLock=useRef(false);
 const smtpDirty=JSON.stringify(smtp)!==JSON.stringify(saved)||!!password||clearPassword;
 const dirty=templateDirty||smtpDirty||!!title||!!body||all||email||Object.values(audience).some(v=>v.length>0);
 useEffect(()=>{onDirtyChange(dirty);return()=>onDirtyChange(false);},[dirty,onDirtyChange]);
 useEffect(()=>{onBusyChange(busy||templateBusy||preferenceBusy);return()=>onBusyChange(false);},[busy,templateBusy,preferenceBusy,onBusyChange]);
 useEffect(()=>{
  const c=new AbortController();setAudienceLoading(true);setAudienceError('');
  void request<typeof options>('/admin/announcement-audiences','GET',undefined,c.signal).then(value=>{if(!c.signal.aborted)setOptions(value);}).catch(e=>{if(!c.signal.aborted)setAudienceError((e as Error).message);}).finally(()=>{if(!c.signal.aborted)setAudienceLoading(false);});
  return()=>c.abort();
 },[audienceReload]);
 useEffect(()=>{
  const c=new AbortController();setSmtpLoading(true);setSmtpError('');
  void request<Smtp>('/admin/smtp','GET',undefined,c.signal).then(value=>{if(!c.signal.aborted){setSmtp(value);setSaved(value);}}).catch(e=>{if(!c.signal.aborted)setSmtpError((e as Error).message);}).finally(()=>{if(!c.signal.aborted)setSmtpLoading(false);});
  return()=>c.abort();
 },[smtpReload]);
 async function act(fn:()=>Promise<void>){if(actLock.current)return;actLock.current=true;setError('');setNotice('');setBusy(true);try{await fn();}catch(e){setError((e as Error).message);}finally{actLock.current=false;setBusy(false);}}
 function select(key:keyof Audience,id:string,checked:boolean){setAudience(a=>({...a,[key]:checked?[...a[key],id]:a[key].filter(v=>v!==id)}));}
 const selected=Object.values(audience).some(v=>v.length>0);
 const canPublish=!busy&&!!title.trim()&&!!body.trim()&&(all||(!audienceLoading&&!audienceError&&selected))&&(!email||(!smtpLoading&&!smtpError&&!!saved?.enabled));
 const canTestSmtp=!busy&&!smtpDirty&&!!saved?.enabled&&!!to;
 const smtpPanel=<Panel title="SMTP 邮件服务">{smtp?
  <div className="smtp-settings-layout"><div className="smtp-settings-grid">
   <form aria-labelledby="smtp-config-heading" onSubmit={e=>{e.preventDefault();void act(async()=>{const value=await request<Smtp>('/admin/smtp','PATCH',{...smtp,password,clear_password:clearPassword});setSmtp(value);setSaved(value);setPassword('');setClearPassword(false);setNotice('SMTP 配置已保存。');});}}>
    <h3 id="smtp-config-heading">邮件配置</h3>
    <fieldset className="settings-fields" disabled={busy}>
     <label className="checkbox"><input type="checkbox" checked={smtp.enabled} onChange={e=>setSmtp({...smtp,enabled:e.target.checked})}/>启用邮件通知</label>
     <div className="smtp-settings-fields">
      <label>SMTP 服务地址<input placeholder="smtps://smtp.example.org:465" value={smtp.url} onChange={e=>setSmtp({...smtp,url:e.target.value})}/></label>
      <label>发件人地址<input type="email" value={smtp.from} onChange={e=>setSmtp({...smtp,from:e.target.value})}/></label>
      <label>SMTP 用户名<input value={smtp.username} autoComplete="off" onChange={e=>setSmtp({...smtp,username:e.target.value})}/></label>
      <label>SMTP 密码<input type="password" autoComplete="new-password" value={password} placeholder={smtp.password_configured?'已配置，留空保持不变':'尚未配置'} onChange={e=>{setPassword(e.target.value);setClearPassword(false);}}/></label>
     </div>
     <label className="checkbox"><input type="checkbox" checked={clearPassword} onChange={e=>{setClearPassword(e.target.checked);if(e.target.checked)setPassword('');}}/>清除已保存的密码</label>
     <p className="muted">支持 smtps（隐式 TLS）和 smtp（STARTTLS）；必须验证服务器证书。默认邮件服务未启用。</p>
    </fieldset>
    <div className="actions">
     <button type="button" className="secondary" disabled={busy||!smtpDirty} onClick={()=>{setSmtp(saved);setPassword('');setClearPassword(false);}}>取消修改</button>
     <button type="submit" disabled={busy||!smtpDirty}>保存 SMTP 配置</button>
    </div>
   </form>
   <form className="smtp-test-form" aria-labelledby="smtp-test-heading" aria-describedby="smtp-test-note" onSubmit={e=>{e.preventDefault();if(!canTestSmtp)return;void act(async()=>{await request('/admin/smtp/test','POST',{to});setNotice('测试邮件已发送。');});}}>
    <h3 id="smtp-test-heading">发送测试邮件</h3>
    <p className="muted" id="smtp-test-note">使用已保存且启用的 SMTP 配置。请先保存修改再测试。</p>
    <label>测试收件人<input required type="email" value={to} onChange={e=>setTo(e.target.value)}/></label>
    <button type="submit" disabled={!canTestSmtp}>发送测试邮件</button>
   </form>
  </div></div>:<>{smtpLoading?<p role="status" className="muted">正在加载邮件配置…</p>:<><ErrorMessage message={smtpError||'未能读取邮件配置。'}/><button type="button" className="secondary" disabled={busy} onClick={()=>setSmtpReload(n=>n+1)}>重新读取邮件配置</button></>}</>}</Panel>;
 return <><Tabs value={tab} onChange={v=>{if(v===tab)return true;if(templateDirty&&!window.confirm('放弃当前未保存的模板？'))return false;setNotice('');setError('');setTab(v);}} disabled={busy||templateBusy||preferenceBusy} tabs={[{id:'announcements',label:'公告管理'},{id:'smtp',label:'SMTP 邮件服务'},{id:'preferences',label:'邮件通知类型'},{id:'templates',label:'通知模板'}]}/><ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}{tab==='templates'?<ManagedTemplates family="mail" onDirtyChange={setTemplateDirty} onBusyChange={setTemplateBusy} smtpEnabled={saved?.enabled}/>:tab==='announcements'?<><Panel title="发布公告">{audienceLoading&&<p role="status" className="muted">正在读取公告发布范围…</p>}{audienceError&&<><ErrorMessage message={audienceError}/><button type="button" className="secondary" disabled={busy} onClick={()=>setAudienceReload(n=>n+1)}>重新读取发布范围</button></>}<form onSubmit={e=>{e.preventDefault();if(!canPublish||actLock.current)return;if(!window.confirm('确认发布公告并向符合条件的用户发送通知？'))return;void act(async()=>{const result=await request('/admin/announcements','POST',{title,body,audience:all?initialAudience():audience,all_users:all,send_email:email});setTitle('');setBody('');setAudience(initialAudience());setAll(false);setEmail(false);setAnnouncementRevision(v=>v+1);setNotice('公告已发布，接收人数 '+result.recipients+'。');});}}><fieldset disabled={busy} className="settings-fields"><label>公告标题<input value={title} required maxLength={200} onChange={e=>setTitle(e.target.value)}/></label><label>公告正文<textarea rows={5} required maxLength={10000} value={body} onChange={e=>setBody(e.target.value)}/></label><label className="checkbox"><input type="checkbox" checked={all} onChange={e=>setAll(e.target.checked)}/>向全站用户发布</label>{!all&&<div className="form-grid announcement-audience"><fieldset disabled={audienceLoading||!!audienceError}><legend>角色（{audience.roles.length}）</legend>{Object.entries(roleNames).map(([id,name])=><label key={id} className="checkbox"><input type="checkbox" checked={audience.roles.includes(id)} onChange={e=>select('roles',id,e.target.checked)}/>{name}</label>)}</fieldset><fieldset disabled={audienceLoading||!!audienceError}><legend>院系（{audience.departments.length}）</legend><input aria-label="搜索院系" placeholder="搜索院系" value={departmentSearch} onChange={e=>setDepartmentSearch(e.target.value)}/><div className="management-options">{options.departments.length?options.departments.filter(v=>v.toLowerCase().includes(departmentSearch.trim().toLowerCase())).map(v=><label key={v} className="checkbox"><input type="checkbox" checked={audience.departments.includes(v)} onChange={e=>select('departments',v,e.target.checked)}/>{v}</label>):<small className="muted">暂无院系资料</small>}</div></fieldset><fieldset disabled={audienceLoading||!!audienceError}><legend>教学班（{audience.classes.length}）</legend><input aria-label="搜索教学班" placeholder="搜索教学班" value={classSearch} onChange={e=>setClassSearch(e.target.value)}/><div className="management-options">{options.classes.length?options.classes.filter(v=>v.name.toLowerCase().includes(classSearch.trim().toLowerCase())).map(v=><label key={v.id} className="checkbox"><input type="checkbox" checked={audience.classes.includes(v.id)} onChange={e=>select('classes',v.id,e.target.checked)}/>{v.name}</label>):<small className="muted">暂无教学班</small>}</div></fieldset></div>}<p className="muted">每组内可选择多个对象；选择多组条件时，仅向同时符合各组条件的用户发布。</p><label className="checkbox"><input type="checkbox" checked={email} disabled={smtpLoading||!!smtpError||!saved?.enabled} onChange={e=>setEmail(e.target.checked)}/>同时发送邮件通知{smtpLoading?'（正在读取邮件配置）':smtpError?'（邮件配置读取失败）':!saved?.enabled?'（请先启用 SMTP）':''}</label></fieldset><div className="actions"><button disabled={!canPublish}>发布公告</button></div></form></Panel><AnnouncementHistory classes={options.classes} revision={announcementRevision} busy={busy}/></>:tab==='preferences'?<EmailPreferences admin onBusyChange={setPreferenceBusy}/>:smtpPanel}</>;
}

function AnnouncementHistory({classes,revision,busy}:{classes:{id:string;name:string}[];revision:number;busy:boolean}){
 const [items,setItems]=useState<Announcement[]>([]),[total,setTotal]=useState(0),[search,setSearch]=useState(''),[email,setEmail]=useState(''),[sort,setSort]=useState(''),[direction,setDirection]=useState('desc'),[page,setPage]=useState(1),[pageSize,setPageSize]=usePersistentPageSize('admin-announcements',50),[refresh,setRefresh]=useState(0),[loading,setLoading]=useState(true),[error,setError]=useState('');
 const [dateFrom,setDateFrom]=useState(''),[dateTo,setDateTo]=useState('');const invalidDates=invalidDateRange(dateFrom,dateTo);
 const cols=useAdminColumns('announcement-history',['','发布范围','已读 / 接收','邮件投递','时间']);
 useEffect(()=>{if(invalidDates){setItems([]);setTotal(0);setLoading(false);setError('发布开始日期不能晚于结束日期');return;}const controller=new AbortController();setLoading(true);setError('');const params=appendDateRange(new URLSearchParams({search,sort,direction,page:String(page),page_size:String(pageSize)}),dateFrom,dateTo);if(email)params.set('email',email);void request<{items:Announcement[];total:number}>(`/admin/announcements?${params}`,'GET',undefined,controller.signal).then(v=>{if(!controller.signal.aborted){setItems(v.items);setTotal(v.total);const last=Math.max(1,Math.ceil(v.total/pageSize));if(page>last)setPage(last);}}).catch(e=>{if(!controller.signal.aborted)setError(e.message);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});return()=>controller.abort();},[search,email,sort,direction,page,pageSize,refresh,revision,dateFrom,dateTo,invalidDates]);
 const disabled=busy||loading;
 const changeSort=(s:string,d:string)=>{setSort(s);setDirection(d);setPage(1);};
 const header=(label:string,field:string)=><AdminSortHeader label={label} field={field} sort={sort} direction={direction} onChange={changeSort} disabled={disabled}/>;
 return <Panel title="公告记录"><ErrorMessage message={error}/><p className="muted">按 UTC 发布时间筛选，列表时间按本机时区显示。</p><div className="admin-filter-form"><div className="admin-filter-fields"><label>搜索<input value={search} placeholder="标题、正文或发布者" onChange={e=>{setSearch(e.target.value);setPage(1);}}/></label><label>邮件通知<select value={email} onChange={e=>{setEmail(e.target.value);setPage(1);}}><option value="">全部</option><option value="true">发送邮件</option><option value="false">未发送邮件</option></select></label><AdminDateRange from={dateFrom} to={dateTo} disabled={busy} onFrom={v=>{setDateFrom(v);setPage(1);}} onTo={v=>{setDateTo(v);setPage(1);}}/><AdminSort options={{title:'公告标题',author:'发布者',recipients:'接收人数',read:'已读人数',sent:'邮件成功数',created:'发布时间'}} sort={sort} direction={direction} disabled={disabled} onSort={s=>changeSort(s,direction)} onDirection={d=>changeSort(sort,d)}/></div><div className="admin-filter-actions">{cols.control}<button className="secondary" type="button" disabled={disabled} onClick={()=>{setSearch('');setEmail('');setDateFrom('');setDateTo('');changeSort('','desc');}}>重置筛选</button><button className="secondary" type="button" disabled={disabled||invalidDates} onClick={()=>setRefresh(r=>r+1)}>刷新</button></div></div><p className="muted">邮件投递统计依次显示成功、待发、失败或跳过、停用的数量。</p>{loading?<p role="status">正在读取公告…</p>:invalidDates?<Empty>请选择有效的发布日期范围。</Empty>:error?<Empty>公告读取失败，请点击刷新重试。</Empty>:!items.length?<Empty>暂无符合筛选条件的公告。</Empty>:<div className="table-scroll admin-records" role="region" aria-label="公告记录" tabIndex={0}><table className="responsive-record-table admin-configurable-table" data-hidden={cols.hidden}><thead><tr>{header('公告','title')}<th>发布范围</th>{header('已读 / 接收','read')}{header('邮件投递','sent')}{header('时间','created')}</tr></thead><tbody>{items.map(a=><tr key={a.id}><td data-label="公告"><strong>{a.title}</strong><details><summary>查看正文</summary><p className="notification-body">{a.body}</p></details><small><UserIdentity name={a.author} username={a.author_username} assetId={a.author_avatar_asset_id} size={24}/></small></td><td data-label="发布范围">{[...a.audience.roles.map(v=>roleNames[v]||v),...a.audience.departments,...a.audience.classes.map(id=>classes.find(c=>c.id===id)?.name||id)].join('、')||'全站'}</td><td data-label="已读 / 接收">{a.read} / {a.recipients}</td><td data-label="邮件投递">{a.send_email?[a.emails_sent,a.emails_pending,a.emails_failed,a.emails_disabled].join(' / '):'未发送'}</td><td data-label="时间">{new Date(a.created_at).toLocaleString()}</td></tr>)}</tbody></table></div>}<AdminPagination page={page} total={total} pageSize={pageSize} disabled={disabled||!!error} onPage={setPage} onPageSize={n=>{setPageSize(n);setPage(1);}}/></Panel>;
}
