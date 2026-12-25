import {useEffect,useState,type FormEvent} from 'react';
import {Plus} from 'lucide-react';
import {request} from '../lib/api';
import {Empty,ErrorMessage} from './ui';
import Modal from './Modal';
import './federation-modal.css';
type Protocol='ldap'|'oidc'|'saml'|'oauth2';
type Provider={id:string;protocol:Protocol;label:string;enabled:boolean;settings:Record<string,string|boolean>;callback_url:string};
type Draft={id?:string;protocol:Protocol;label:string;settings:Record<string,string|boolean>;callback_url?:string};
const labels:Record<Protocol,string>={ldap:'LDAP',oidc:'OIDC',saml:'SAML 2.0（身份代理）',oauth2:'OAuth 2.0'};
const ldapFields=[
 ['LDAP_URL','目录地址','ldaps://ldap.example.edu'],
 ['LDAP_BASE_DN','查询根目录','dc=example,dc=edu'],
 ['LDAP_BIND_DN','查询账号 DN',''],
 ['LDAP_BIND_PASSWORD','查询密码',''],
 ['LDAP_USER_ATTRIBUTE','登录账号属性','uid'],
 ['LDAP_IDENTITY_ATTRIBUTE','稳定身份属性','uid'],
 ['LDAP_DISPLAY_NAME_ATTRIBUTE','姓名属性','displayName'],
 ['LDAP_EMAIL_ATTRIBUTE','邮箱属性','mail'],
 ['LDAP_STUDENT_NO_ATTRIBUTE','学号或工号属性','employeeNumber'],
 ['LDAP_DEPARTMENT_ATTRIBUTE','院系属性','departmentNumber'],
 ['LDAP_PHONE_ATTRIBUTE','联系电话属性','telephoneNumber'],
] as const;
function defaults(protocol:Protocol):Record<string,string|boolean>{
 if(protocol==='oauth2')return {authorization_endpoint:'',token_endpoint:'',userinfo_endpoint:'',client_id:'',client_secret:'',token_auth_method:'client_secret_basic',scope:'',subject_field:'id',username_field:'username',name_field:'name',email_field:'email',student_no_field:''};
 return protocol==='ldap'?Object.fromEntries(ldapFields.map(([k,,v])=>[k,k==='LDAP_URL'||k==='LDAP_BASE_DN'?'':v])):{issuer:'',client_id:'',client_secret:'',token_auth_method:'client_secret_basic',...(protocol==='saml'?{idp_hint:''}:{})};
}
export default function FederationSources({disabled=false}:{disabled?:boolean}){
 const [rows,setRows]=useState<Provider[]>([]),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[loadError,setLoadError]=useState(''),[notice,setNotice]=useState(''),[draft,setDraft]=useState<Draft|null>(null),[dialogError,setDialogError]=useState('');
 async function load(){setLoading(true);setLoadError('');try{setRows((await request<{items:Provider[]}>('/admin/identity-providers')).items);}catch(e){setLoadError((e as Error).message);}finally{setLoading(false);}}
 useEffect(()=>{void load();},[]);
 function edit(row?:Provider){setDialogError('');setDraft(row?{id:row.id,protocol:row.protocol,label:row.label,callback_url:row.callback_url,settings:{...defaults(row.protocol),...row.settings,LDAP_BIND_PASSWORD:'',client_secret:''}}:{protocol:'oidc',label:'',settings:defaults('oidc')});}
 function field(key:string,label:string,placeholder='',options:{required?:boolean;readOnly?:boolean;secret?:boolean}={}){
  if(!draft)return null;
  return <label key={key}>{label}<input required={options.required&&(!options.secret||!draft.id)} readOnly={options.readOnly} type={options.secret?'password':'text'} autoComplete={options.secret?'new-password':'off'} placeholder={options.secret&&draft.settings[key+'_configured']?'已配置，留空保持不变':placeholder} maxLength={draft.protocol==='oauth2'&&(key.endsWith('_field')||key==='scope')?1024:4096} value={String(draft.settings[key]??'')} onChange={e=>setDraft({...draft,settings:{...draft.settings,[key]:e.target.value}})}/></label>;
 }
 async function save(e:FormEvent){e.preventDefault();e.stopPropagation();if(!draft||busy||disabled)return;setBusy(true);setDialogError('');
  try{const settings=Object.fromEntries(Object.entries(draft.settings).filter(([key])=>!key.endsWith('_configured')&&(draft.protocol==='ldap'?key.startsWith('LDAP_'):!key.startsWith('LDAP_'))));
   const body={protocol:draft.protocol,label:draft.label,settings};if(draft.id)await request(`/admin/identity-providers/${draft.id}`,'PATCH',body);else await request('/admin/identity-providers','POST',body);setDraft(null);setNotice('认证源已保存。请测试连接后启用。');await load();
  }catch(e){setDialogError((e as Error).message);}finally{setBusy(false);}
 }
 async function operation(row:Provider,command:'test'|'toggle'){setBusy(true);setError('');setNotice('');try{if(command==='test'){await request(`/admin/identity-providers/${row.id}/test`,'POST',{});setNotice(row.label+' 的连接检查通过。');}else{if(!window.confirm((row.enabled?'停用':'启用')+'认证源 '+row.label+'？'))return;await request(`/admin/identity-providers/${row.id}`,'PATCH',{enabled:!row.enabled});setNotice('认证源状态已更新。');await load();}}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 return <section aria-label="OAuth 2.0、OIDC、SAML 与独立 LDAP 认证源">
  <div className="section-actions"><p className="muted">每个认证源独立管理身份及登录配置。SAML 通过支持 SAML 2.0 的 Keycloak 身份代理接入。</p><button type="button" disabled={busy||disabled||loading||!!loadError} onClick={()=>edit()}><Plus size={16}/>添加认证源</button></div>
  <ErrorMessage message={error}/><ErrorMessage message={loadError}/>{loadError&&!loading&&<button type="button" className="secondary" disabled={busy||disabled} onClick={()=>void load()}>重新读取认证源</button>}{notice&&<p role="status" className="notice">{notice}</p>}
  {loading?<p role="status">正在读取认证源…</p>:!rows.length?(loadError?null:<Empty>尚未配置独立认证源。</Empty>):<div className="table-scroll admin-records identity-source-table" role="region" aria-label="认证源列表" tabIndex={0}><table className="responsive-record-table"><thead><tr><th>名称</th><th>协议与地址</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map(row=><tr key={row.id}><td data-label="名称"><strong>{row.label}</strong></td><td data-label="协议与地址">{labels[row.protocol]}<small className="identity-url">{String(row.settings.issuer??row.settings.authorization_endpoint??row.settings.LDAP_URL??'')}</small></td><td data-label="状态">{row.enabled?'已启用':'已停用'}</td><td data-label="操作"><div className="row-actions"><button type="button" className="text-button" disabled={busy||disabled} onClick={()=>edit(row)}>编辑</button><button type="button" className="text-button" disabled={busy||disabled} onClick={()=>void operation(row,'test')}>测试</button><button type="button" className="text-button" disabled={busy||disabled} onClick={()=>void operation(row,'toggle')}>{row.enabled?'停用':'启用'}</button></div></td></tr>)}</tbody></table></div>}
  {draft&&<Modal title={draft.id?'编辑认证源':'添加认证源'} className="identity-modal federation-modal" onDismiss={()=>{if(!busy)setDraft(null);}}><div className="dialog identity-editor"><h2>{draft.id?'编辑认证源':'添加认证源'}</h2><form onSubmit={save}><div className="federation-editor-fields"><fieldset disabled={busy} className="settings-fields">
   <div className="form-grid"><label>认证协议<select aria-label="认证协议" disabled={!!draft.id} value={draft.protocol} onChange={e=>{const protocol=e.target.value as Protocol;setDraft({...draft,protocol,settings:defaults(protocol)});}}>{Object.entries(labels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label><label>认证源名称<input required maxLength={100} value={draft.label} onChange={e=>setDraft({...draft,label:e.target.value})}/></label></div>
   {draft.protocol==='ldap'?<><div className="form-grid">{ldapFields.slice(0,4).map(([key,label,placeholder])=>field(key,label,placeholder,{required:key==='LDAP_URL'||key==='LDAP_BASE_DN',readOnly:!!draft.id&&['LDAP_URL','LDAP_BASE_DN'].includes(key),secret:key==='LDAP_BIND_PASSWORD'}))}</div><details className="identity-advanced"><summary>目录属性映射</summary><div className="form-grid">{ldapFields.slice(4).map(([key,label,placeholder])=>field(key,label,placeholder,{required:true,readOnly:!!draft.id&&key==='LDAP_IDENTITY_ATTRIBUTE'}))}</div></details><p className="muted">LDAP 使用 LDAPS 或 StartTLS 保护凭据，稳定身份属性必须在目录中保持唯一且不变。</p></>:<><div className="form-grid">{draft.protocol==='oauth2'?<>{field('authorization_endpoint','授权端点','https://id.example.edu/authorize',{required:true,readOnly:!!draft.id})}{field('token_endpoint','令牌端点','https://id.example.edu/token',{required:true,readOnly:!!draft.id})}{field('userinfo_endpoint','用户信息端点','https://id.example.edu/userinfo',{required:true,readOnly:!!draft.id})}{field('scope','授权范围','profile email')}</>:field('issuer','OIDC Issuer','https://id.example.edu/realms/school',{required:true,readOnly:!!draft.id})}{field('client_id','客户端 ID','',{required:true,readOnly:!!draft.id})}{field('client_secret','客户端密钥','',{required:true,secret:true})}<label>令牌端点认证方式<select value={String(draft.settings.token_auth_method)} onChange={e=>setDraft({...draft,settings:{...draft.settings,token_auth_method:e.target.value}})}><option value="client_secret_basic">HTTP Basic</option><option value="client_secret_post">POST 请求参数</option></select></label>{draft.protocol==='saml'&&field('idp_hint','Keycloak SAML 身份提供商别名','school-saml',{required:true,readOnly:!!draft.id})}</div>{draft.protocol==='oauth2'&&<details open className="identity-advanced"><summary>用户信息属性映射</summary><div className="form-grid">{field('subject_field','稳定用户标识属性','id',{required:true,readOnly:!!draft.id})}{field('username_field','用户名属性','username')}{field('name_field','真实姓名属性','name')}{field('email_field','邮箱属性','email')}{field('student_no_field','学号或工号属性','例如 username')}</div><p className="muted">属性可填写顶层字段名或 JSON Pointer（例如 /account/id）。稳定用户标识必须唯一且不可变；若机构用户名满足此条件，可将其作为稳定用户标识。姓名缺失时显示用户名。邮箱属性可以留空。学号或工号属性仅在明确配置后同步；NWAFU CAS Bridge 可填写 username，留空则不从此认证源同步该字段。</p></details>}<p className="muted">{draft.protocol==='oauth2'?'使用授权码流程和 PKCE S256，通过访问令牌从用户信息端点获取账号信息。':'使用授权码流程、PKCE S256 和 RS256 签名。'}{draft.protocol==='saml'?'在 Keycloak 中配置 SAML 身份提供商及专用客户端，再填写其别名。':''}</p>{draft.callback_url?<label>回调地址<input readOnly value={draft.callback_url} onFocus={e=>e.currentTarget.select()}/></label>:<p className="muted">保存后将显示回调地址。将该地址加入认证服务客户端的许可列表后再启用。</p>}</>}
   </fieldset></div><ErrorMessage message={dialogError}/><div className="actions"><button type="button" className="secondary" disabled={busy} onClick={()=>setDraft(null)}>取消</button><button type="submit" disabled={busy}>{busy?'正在保存…':'保存认证源'}</button></div></form></div></Modal>}
 </section>;
}
