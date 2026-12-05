import {useState,type FormEvent} from 'react';
import {Plus} from 'lucide-react';
import {ErrorMessage,Empty} from './ui';
import Modal from './Modal';

type Attributes=Record<string,string>;
type CasSource={id:string;label:string;url:string;enabled:boolean;validation_path:string;attributes:Attributes};
const attributeFields=[
 ['displayName','姓名','displayName'],
 ['mail','电子邮箱','mail'],
 ['employeeNumber','学号或工号','employeeNumber'],
 ['departmentNumber','院系或部门','departmentNumber'],
 ['phone','联系电话','telephoneNumber'],
] as const;
const defaultCas=():CasSource=>({id:'',label:'',url:'',enabled:true,validation_path:'p3/serviceValidate',attributes:{}});
const protocols:Record<string,string>={'p3/serviceValidate':'CAS 3.0','serviceValidate':'CAS 2.0','validate':'CAS 1.0'};
const strategies:Record<SyncMode,string>={refresh:'更新机构资料',fill_missing:'仅补充空白字段',preserve:'保留本地资料'};
const callback=(base:string,id:string)=>base.replace(/\/$/,'')+'/api/v1/auth/cas/callback'+(id==='default'?'':'/'+(id||'<认证源标识>'));

function AttributeFields({value,onChange,cas}:{value:Attributes;onChange:(next:Attributes)=>void;cas:boolean}){
 return <details className="identity-advanced" open={!cas}>
  <summary>个人资料属性映射</summary>
  <p className="muted">{cas?'留空时自动识别常见 CAS 和 Casdoor 属性。':'指定 LDAP 目录中与本站个人资料对应的属性。'}</p>
  <div className="form-grid">{attributeFields.map(([key,label,example])=><label key={key}>{label}属性<input value={value[key]??''} placeholder={example} maxLength={200} required={!cas} onChange={e=>{const next={...value};if(e.target.value.trim())next[key]=e.target.value;else delete next[key];onChange(next);}}/></label>)}</div>
 </details>;
}

export default function IdentitySettings(){
 const queryClient=useQueryClient();
 const [settings,setSettings]=useState<Settings|null>(null);
 const [cas,setCas]=useState<CasSource|null>(null),[editing,setEditing]=useState(false);
 const [ldap,setLdap]=useState<LdapDraft|null>(null),[sync,setSync]=useState<SyncMode>('refresh');
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const load=async()=>{const value=await request<Settings>('/admin/identity-settings');setSettings(value);setSync(value.sync_mode);};
 useEffect(()=>{void load().catch(e=>setError(e.message));},[]);
 const action=async(fn:()=>Promise<void>)=>{if(busy)return;setBusy(true);setError('');setNotice('');try{await fn();}catch(e){setError((e as Error).message);}finally{setBusy(false);}};
 async function persist(next:Settings,password?:string,clear=false){
  const {bind_password_configured,...ldapConfig}=next.ldap;
  const value=await request<Settings>('/admin/identity-settings','PUT',{
   revision:next.revision,cas_sources:next.cas_sources,sync_mode:next.sync_mode,
   ldap:{...ldapConfig,...(password?{bind_password:password}:{})},clear_ldap_password:clear
  });
  setSettings(value);setSync(value.sync_mode);
  void queryClient.invalidateQueries({queryKey:['auth-options']});
 }
 function editCas(source?:CasSource){setError('');setNotice('');setEditing(!!source);setCas(source?{...source,attributes:{...source.attributes}}:defaultCas());}
 function editLdap(){if(!settings)return;setError('');setNotice('');setLdap({...settings.ldap,attributes:{...settings.ldap.attributes},bind_password:'',clear_ldap_password:false});}
 function dismiss(){if(busy)return;setCas(null);setLdap(null);setError('');}
 async function saveCas(event:FormEvent){
  event.preventDefault();if(!settings||!cas)return;
  await action(async()=>{const value={...cas,id:cas.id.trim(),label:cas.label.trim(),url:cas.url.trim()};const items=editing?settings.cas_sources.map(source=>source.id===value.id?value:source):[...settings.cas_sources,value];await persist({...settings,cas_sources:items});setCas(null);setNotice('CAS 认证源已保存。');});
 }
 async function saveLdap(event:FormEvent){
  event.preventDefault();if(!settings||!ldap)return;
  await action(async()=>{const {bind_password,clear_ldap_password,...fields}=ldap;await persist({...settings,ldap:fields},bind_password,clear_ldap_password);setLdap(null);setNotice('LDAP 配置已保存。');});
 }
 function toggleCas(source:CasSource){
  if(!settings||!window.confirm((source.enabled?'停用':'启用')+'认证源“'+source.label+'”？'))return;
  void action(async()=>{await persist({...settings,cas_sources:settings.cas_sources.map(item=>item.id===source.id?{...item,enabled:!item.enabled}:item)});setNotice('认证源状态已更新。');});
 }
 function testLdap(){void action(async()=>{const value=await request<{elapsed_ms:number}>('/admin/identity-settings/ldap-test','POST',{});setNotice('LDAP 连接及查询成功，耗时 '+value.elapsed_ms+' 毫秒。');});}
 if(!settings)return <Panel title="身份认证"><ErrorMessage message={error}/>{error?<button className="secondary" onClick={()=>void action(load)} disabled={busy}>重新加载</button>:<p role="status">正在加载认证配置…</p>}</Panel>;
 return <>
  {!cas&&!ldap&&<ErrorMessage message={error}/>}
  {notice&&<p className="notice" role="status">{notice}</p>}
  <Panel title="CAS 统一身份认证">
   <div className="section-actions"><p className="muted">每个认证源具有独立的登录入口和回调地址。认证源标识用于区分机构账号，保存后保持不变。</p><div className="row-actions"><button type="button" className="secondary" disabled={busy} onClick={()=>void action(load)}><RefreshCw size={15}/>刷新</button><button type="button" disabled={busy||settings.cas_sources.length>=21} onClick={()=>editCas()}><Plus size={16}/>添加 CAS 认证源</button></div></div>
   {settings.cas_sources.length===0?<Empty>尚未配置 CAS 认证源。</Empty>:<div className="table-scroll admin-records identity-source-table" role="region" aria-label="CAS 认证源列表" tabIndex={0}><table className="responsive-record-table" role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader">认证源</th><th role="columnheader">服务地址</th><th role="columnheader">协议</th><th role="columnheader">状态</th><th role="columnheader">操作</th></tr></thead><tbody role="rowgroup">{settings.cas_sources.map(source=><tr role="row" key={source.id}><td role="cell" data-label="认证源"><strong>{source.label}</strong><small>{source.id}</small></td><td role="cell" data-label="服务地址"><span className="identity-url">{source.url}</span></td><td role="cell" data-label="协议">{protocols[source.validation_path]||source.validation_path}</td><td role="cell" data-label="状态"><span className={'identity-status '+(source.enabled?'enabled':'')}>{source.enabled?'已启用':'已停用'}</span></td><td role="cell" data-label="操作"><div className="row-actions"><button type="button" className="text-button" disabled={busy} onClick={()=>editCas(source)}>编辑</button><button type="button" className="text-button" disabled={busy} onClick={()=>toggleCas(source)}>{source.enabled?'停用':'启用'}</button></div></td></tr>)}</tbody></table></div>}
  </Panel>
  <Panel title="LDAP 目录认证">
   <div className="section-actions"><p className="muted">系统使用唯一的 LDAP 目录，用户通过机构账号和密码登录。</p><div className="row-actions"><button type="button" className="secondary" disabled={busy||!settings.ldap.enabled} onClick={testLdap}>测试 LDAP 连接</button><button type="button" disabled={busy} onClick={editLdap}>编辑 LDAP 配置</button></div></div>
   <div className="identity-details"><div><small>状态</small><strong>{settings.ldap.enabled?'已启用':'未启用'}</strong></div><div><small>目录服务地址</small><strong>{settings.ldap.url||'尚未设置'}</strong></div><div><small>查询根目录</small><strong>{settings.ldap.base_dn||'尚未设置'}</strong></div><div><small>传输安全</small><strong>{settings.ldap.url.startsWith('ldaps://')?'LDAPS':settings.ldap.allow_insecure?'明文 LDAP':'StartTLS'}</strong></div><div><small>登录属性 / 稳定账号属性</small><strong>{settings.ldap.user_attribute} / {settings.ldap.identity_attribute}</strong></div><div><small>绑定密码</small><strong>{settings.ldap.bind_password_configured?'已设置':'未设置'}</strong></div></div>
  </Panel>
  <Panel title="身份资料同步">
   <form className="identity-sync-form" onSubmit={e=>{e.preventDefault();void action(async()=>{await persist({...settings,sync_mode:sync});setNotice('同步策略已保存。');});}}>
    <label>登录时同步策略<select aria-label="登录时同步策略" value={sync} onChange={e=>setSync(e.target.value as SyncMode)}>{Object.entries(strategies).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
    <button type="submit" disabled={busy||sync===settings.sync_mode}>保存同步策略</button>
   </form>
   <p className="muted">用户及管理员手动修改的个人资料始终保留。保存认证配置后，新的登录请求使用当前配置；正在进行的 CAS 登录需要重新开始。</p>
  </Panel>
  <p className="muted identity-footer"><ShieldCheck size={16}/>应急管理员密钥仍由部署环境独立管理。修改认证配置不会撤销已有登录会话。</p>
  {cas&&<Modal title={editing?'编辑 CAS 认证源':'添加 CAS 认证源'} className="identity-modal" onDismiss={dismiss}><div className="dialog identity-editor"><h2>{editing?'编辑 CAS 认证源':'添加 CAS 认证源'}</h2><form onSubmit={saveCas}>
   <div className="form-grid"><label>认证源名称<input required maxLength={80} value={cas.label} onChange={e=>setCas({...cas,label:e.target.value})}/></label><label>认证源标识<input required readOnly={editing} pattern="[a-z0-9\-]+" maxLength={40} value={cas.id} onChange={e=>setCas({...cas,id:e.target.value})}/></label><label className="identity-wide">CAS 服务根地址<input required type="url" maxLength={2048} placeholder="https://id.example.edu/cas/organization/application" value={cas.url} onChange={e=>setCas({...cas,url:e.target.value})}/></label><label>CAS 协议<select aria-label="CAS 协议" value={cas.validation_path.replace(/^\//,'')} onChange={e=>setCas({...cas,validation_path:e.target.value})}>{Object.entries(protocols).map(([path,label])=><option key={path} value={path}>{label}</option>)}</select></label><label className="checkbox identity-enable"><input type="checkbox" checked={cas.enabled} onChange={e=>setCas({...cas,enabled:e.target.checked})}/>启用此认证源</label></div>
   <label>CAS 回调地址<input readOnly value={callback(settings.public_url,cas.id)} onFocus={e=>e.currentTarget.select()}/></label><p className="muted">将此地址登记到 Casdoor 应用的 Redirect URLs 或其他 CAS 服务的许可地址。请保持原机构与认证源标识的对应关系。</p>
   {cas.id==='default'&&<p className="muted">此认证源沿用原有 CAS 与 LDAP 的统一账号映射。</p>}
   <AttributeFields value={cas.attributes} onChange={attributes=>setCas({...cas,attributes})} cas/>
   <ErrorMessage message={error}/><div className="actions workspace-actions identity-dialog-actions"><button type="button" className="secondary" disabled={busy} onClick={dismiss}>取消</button><button type="submit" disabled={busy}>{busy?'正在保存…':'保存认证源'}</button></div>
  </form></div></Modal>}
  {ldap&&<Modal title="编辑 LDAP 配置" className="identity-modal" onDismiss={dismiss}><div className="dialog identity-editor"><h2>编辑 LDAP 配置</h2><form onSubmit={saveLdap}>
   <label className="checkbox"><input type="checkbox" checked={ldap.enabled} onChange={e=>setLdap({...ldap,enabled:e.target.checked})}/>启用 LDAP 登录</label>
   <div className="form-grid"><label className="identity-wide">LDAP 服务地址<input type="url" required={ldap.enabled} placeholder="ldaps://ldap.example.edu:636" value={ldap.url} onChange={e=>setLdap({...ldap,url:e.target.value})}/></label><label className="identity-wide">查询根目录<input required={ldap.enabled} placeholder="dc=example,dc=edu" value={ldap.base_dn} onChange={e=>setLdap({...ldap,base_dn:e.target.value})}/></label><label>绑定账号 DN<input value={ldap.bind_dn} onChange={e=>setLdap({...ldap,bind_dn:e.target.value})}/></label><label>绑定密码<input type="password" autoComplete="new-password" placeholder={ldap.bind_password_configured?'已设置，留空保持原值':'尚未设置'} value={ldap.bind_password} onChange={e=>setLdap({...ldap,bind_password:e.target.value,clear_ldap_password:false})}/></label></div>
   <label className="checkbox"><input type="checkbox" checked={ldap.clear_ldap_password} onChange={e=>setLdap({...ldap,clear_ldap_password:e.target.checked,bind_password:e.target.checked?'':ldap.bind_password})}/>清除已保存的绑定密码</label>
   <p className="muted">仅在使用匿名查询时留空绑定账号和密码。修改目录服务地址或绑定账号后，请重新输入密码。</p>
   <label className="checkbox"><input type="checkbox" checked={ldap.allow_insecure} onChange={e=>setLdap({...ldap,allow_insecure:e.target.checked})}/>允许不使用 TLS 的 LDAP 连接（仅限可信测试环境）</label>
   <div className="form-grid"><label>登录账号属性<input required value={ldap.user_attribute} onChange={e=>setLdap({...ldap,user_attribute:e.target.value})}/></label><label>稳定账号属性<input required value={ldap.identity_attribute} onChange={e=>setLdap({...ldap,identity_attribute:e.target.value})}/></label><label>CAS 用户查询属性<input required value={ldap.cas_attribute} onChange={e=>setLdap({...ldap,cas_attribute:e.target.value})}/></label></div>
   <AttributeFields value={ldap.attributes} onChange={attributes=>setLdap({...ldap,attributes})} cas={false}/>
   <ErrorMessage message={error}/><div className="actions workspace-actions identity-dialog-actions"><button type="button" className="secondary" disabled={busy} onClick={dismiss}>取消</button><button type="submit" disabled={busy}>{busy?'正在保存…':'保存 LDAP 配置'}</button></div>
  </form></div></Modal>}
 </>;
}const callback=(base:string,id:string)=>base.replace(/\/$/,'')+'/api/v1/auth/cas/callback'+(id==='default'?'':'/'+(id||'<认证源标识>'));

function AttributeFields({value,onChange,cas}:{value:Attributes;onChange:(next:Attributes)=>void;cas:boolean}){
 return <details className="identity-advanced" open={!cas}>
  <summary>个人资料属性映射</summary>
  <p className="muted">{cas?'留空时自动识别常见 CAS 和 Casdoor 属性。':'指定 LDAP 目录中与本站个人资料对应的属性。'}</p>
  <div className="form-grid">{attributeFields.map(([key,label,example])=><label key={key}>{label}属性<input value={value[key]??''} placeholder={example} maxLength={200} required={!cas} onChange={e=>{const next={...value};if(e.target.value.trim())next[key]=e.target.value;else delete next[key];onChange(next);}}/></label>)}</div>
 </details>;
}

export default function CasSourcesEditor({value,publicUrl,onChange,onTest,disabled,testDisabled}:{value:string;publicUrl:string;onChange:(value:string)=>void;onTest:(id:string)=>void;disabled:boolean;testDisabled:boolean}){
 const [cas,setCas]=useState<CasSource|null>(null),[editing,setEditing]=useState(false),[error,setError]=useState('');
 let sources:CasSource[]=[];
 let invalid=false;
 try{const parsed=JSON.parse(value.trim()||'[]');if(!Array.isArray(parsed)||parsed.some(item=>!item||typeof item.id!=='string'||typeof item.label!=='string'||typeof item.url!=='string'))throw Error('invalid');sources=parsed.map(item=>({...defaultCas(),...item,attributes:item.attributes??{}}));}catch{invalid=true;}
 function editCas(source?:CasSource){setError('');setEditing(!!source);setCas(source?{...source,attributes:{...source.attributes}}:defaultCas());}
 function dismiss(){setCas(null);setError('');}
 function saveCas(event:FormEvent){
  event.preventDefault();event.stopPropagation();if(!cas||disabled)return;
  const next={...cas,id:cas.id.trim(),label:cas.label.trim(),url:cas.url.trim().replace(/\/+$/,'')};
  if(!/^[a-z0-9-]{1,40}$/.test(next.id)||['default','legacy'].includes(next.id)||(!editing&&sources.some(s=>s.id===next.id))){setError('认证源标识无效或已存在，请使用 1 至 40 个小写字母、数字或连字符。');return;}
  if(!next.label){setError('请填写认证源名称。');return;}
  try{const url=new URL(next.url);if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw Error('invalid');}catch{setError('请填写有效的 HTTP 或 HTTPS 服务根地址，地址中不得包含凭据、查询参数或片段。');return;}
  onChange(JSON.stringify(editing?sources.map(s=>s.id===next.id?next:s):[...sources,next]));dismiss();
 }
 function toggleCas(source:CasSource){onChange(JSON.stringify(sources.map(item=>item.id===source.id?{...item,enabled:!item.enabled}:item)));}
 return <section className="cas-sources-editor" aria-label="独立 CAS 认证源">
  <div className="section-actions"><p className="muted">各认证源使用独立的账号标识。保存后请勿将原有标识分配给其他机构。停用可保留历史账号和资料。</p><button type="button" disabled={disabled||sources.length>=20||invalid} onClick={()=>editCas()}><Plus size={16}/>添加 CAS 认证源</button></div>
  {invalid?<><ErrorMessage message="当前认证源配置无法读取。可清空列表后重新配置。"/><button type="button" className="secondary" disabled={disabled} onClick={()=>{if(window.confirm('清空无法读取的认证源配置？'))onChange('[]');}}>清空认证源配置</button></>:sources.length===0?<Empty>尚未配置独立 CAS 认证源。</Empty>:<div className="table-scroll admin-records identity-source-table" role="region" aria-label="CAS 认证源列表" tabIndex={0}><table className="responsive-record-table"><thead><tr><th>认证源</th><th>服务地址</th><th>协议</th><th>状态</th><th>操作</th></tr></thead><tbody>{sources.map(source=><tr key={source.id}><td data-label="认证源"><strong>{source.label}</strong><small>{source.id}</small></td><td data-label="服务地址"><span className="identity-url">{source.url}</span></td><td data-label="协议">{protocols[source.validation_path]||source.validation_path}</td><td data-label="状态"><span className={'identity-status '+(source.enabled?'enabled':'')}>{source.enabled?'已启用':'已停用'}</span></td><td data-label="操作"><div className="row-actions"><button type="button" className="text-button" disabled={disabled} onClick={()=>editCas(source)}>编辑</button><button type="button" className="text-button" disabled={disabled} onClick={()=>toggleCas(source)}>{source.enabled?'停用':'启用'}</button><button type="button" className="text-button" disabled={disabled||testDisabled||!source.enabled} onClick={()=>onTest(source.id)}>测试</button></div></td></tr>)}</tbody></table></div>}
  <p className="muted">修改列表后，请点击页面底部的“保存运行配置”使配置生效。</p>
  {cas&&<Modal title={editing?'编辑 CAS 认证源':'添加 CAS 认证源'} className="identity-modal" onDismiss={dismiss}><div className="dialog identity-editor"><h2>{editing?'编辑 CAS 认证源':'添加 CAS 认证源'}</h2><form onSubmit={saveCas}>
   <div className="form-grid"><label>认证源名称<input required maxLength={80} value={cas.label} onChange={e=>setCas({...cas,label:e.target.value})}/></label><label>认证源标识<input required readOnly={editing} pattern="[a-z0-9\-]+" maxLength={40} value={cas.id} onChange={e=>setCas({...cas,id:e.target.value})}/></label><label className="identity-wide">CAS 服务根地址<input required type="url" maxLength={2048} placeholder="https://id.example.edu/cas/organization/application" value={cas.url} onChange={e=>setCas({...cas,url:e.target.value})}/></label><label>CAS 协议<select aria-label="CAS 协议" value={cas.validation_path.replace(/^\//,'')} onChange={e=>setCas({...cas,validation_path:e.target.value})}>{Object.entries(protocols).map(([path,label])=><option key={path} value={path}>{label}</option>)}</select></label><label className="checkbox identity-enable"><input type="checkbox" checked={cas.enabled} onChange={e=>setCas({...cas,enabled:e.target.checked})}/>启用此认证源</label></div>
   <label>CAS 回调地址<input readOnly value={callback(publicUrl,cas.id)} onFocus={e=>e.currentTarget.select()}/></label><p className="muted">将此地址登记到 Casdoor 应用的 Redirect URLs 或其他 CAS 服务的许可地址。请保持原机构与认证源标识的对应关系。</p>
   <AttributeFields value={cas.attributes} onChange={attributes=>setCas({...cas,attributes})} cas/>
   <ErrorMessage message={error}/><div className="actions workspace-actions identity-dialog-actions"><button type="button" className="secondary" disabled={disabled} onClick={dismiss}>取消</button><button type="submit" disabled={disabled}>确认修改</button></div>
  </form></div></Modal>}
 </section>;
}
