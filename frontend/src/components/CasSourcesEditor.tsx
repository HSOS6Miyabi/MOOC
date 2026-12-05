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
const callback=(base:string,id:string)=>base.replace(/\/$/,'')+'/api/v1/auth/cas/callback'+(id==='default'?'':'/'+(id||'<认证源标识>'));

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
