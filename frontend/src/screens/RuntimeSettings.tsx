import FederationSources from '../components/FederationSources';
import {useCallback,useEffect,useLayoutEffect,useRef,useState,type FormEvent} from 'react';
import {RefreshCw,Settings2,ShieldCheck} from 'lucide-react';
import {request} from '../lib/api';
import {Panel,ErrorMessage} from '../components/ui';
import SettingsNavigation from '../components/SettingsNavigation';
import CasSourcesEditor from '../components/CasSourcesEditor';
import SsoAppearanceEditor from '../components/SsoAppearanceEditor';
import UploadPicker from '../components/UploadPicker';
import {validColor} from '../lib/loginAppearance';
import {useQueryClient} from '@tanstack/react-query';
import {brandingQueryKey} from '../lib/branding';

type Setting={key:string;group:string;label:string;kind:string;help:string;source:'saved'|'environment'|'default';value:string|number|boolean|null;configured?:boolean;min?:number;max?:number;max_length?:number;required?:boolean;options?:{value:string;label:string}[]};
type RuntimeData={fields:Setting[];public_url:string};
type Draft=Record<string,string|boolean>;
const groups=[{id:'identity',label:'身份认证'},{id:'branding',label:'站点与品牌'},{id:'integrations',label:'外部服务'},{id:'ai',label:'AI 策略'},{id:'workers',label:'任务与并发'},{id:'attendance',label:'考勤设置'},{id:'retention',label:'资源保留'},{id:'deployment',label:'基础部署'}];
const brandingSections=[
 {id:'landing-hero',label:'公开首页轮播',keys:["SITE_LANDING_SLIDE_1_LABEL","SITE_LANDING_SLIDE_1_SHORT","SITE_LANDING_SLIDE_1_TITLE","SITE_LANDING_SLIDE_1_DESCRIPTION","SITE_LANDING_SLIDE_2_LABEL","SITE_LANDING_SLIDE_2_SHORT","SITE_LANDING_SLIDE_2_TITLE","SITE_LANDING_SLIDE_2_DESCRIPTION","SITE_LANDING_SLIDE_3_LABEL","SITE_LANDING_SLIDE_3_SHORT","SITE_LANDING_SLIDE_3_TITLE","SITE_LANDING_SLIDE_3_DESCRIPTION","SITE_LANDING_HERO_CAPTION","SITE_LANDING_HERO_TAGLINE"]},
 {id:'landing-features',label:'公开首页平台介绍',keys:["SITE_LANDING_FEATURES_EYEBROW","SITE_LANDING_FEATURES_TITLE","SITE_LANDING_FEATURES_DESCRIPTION","SITE_LANDING_FEATURE_1_TITLE","SITE_LANDING_FEATURE_1_DESCRIPTION","SITE_LANDING_FEATURE_2_TITLE","SITE_LANDING_FEATURE_2_DESCRIPTION","SITE_LANDING_FEATURE_3_TITLE","SITE_LANDING_FEATURE_3_DESCRIPTION","SITE_LANDING_FEATURE_4_TITLE","SITE_LANDING_FEATURE_4_DESCRIPTION","SITE_LANDING_FEATURE_5_TITLE","SITE_LANDING_FEATURE_5_DESCRIPTION","SITE_LANDING_FEATURE_6_TITLE","SITE_LANDING_FEATURE_6_DESCRIPTION"]},
 {id:'landing-experience',label:'公开首页教学场景',keys:["SITE_LANDING_EXPERIENCE_EYEBROW","SITE_LANDING_EXPERIENCE_TITLE","SITE_LANDING_EXPERIENCE_DESCRIPTION","SITE_LANDING_EXPERIENCE_CHIP","SITE_LANDING_STUDENT_TITLE","SITE_LANDING_STUDENT_DESCRIPTION","SITE_LANDING_TEACHER_TITLE","SITE_LANDING_TEACHER_DESCRIPTION","SITE_LANDING_LOGIN_NOTE","SITE_LANDING_INVITE_DESCRIPTION","SITE_LANDING_FOOTER_TAGLINE"]},
 {id:'identity',label:'站点标识',keys:['SITE_NAME','SITE_SHORT_NAME','SITE_LOGO','SITE_FAVICON','SITE_BROWSER_TITLE','SITE_DESCRIPTION']},
 {id:'login',label:'登录页面',keys:['SITE_LOGIN_TITLE','SITE_LOGIN_DESCRIPTION','SITE_LOGIN_BADGE','SITE_LOGIN_FORM_TITLE','SITE_LOGIN_FORM_DESCRIPTION','SITE_LOGIN_BUTTON','SITE_LOGIN_ACCENT_COLOR','SITE_LOGIN_BACKGROUND_COLOR']},
 {id:'workspace',label:'教学工作区',keys:['SITE_AVATAR_POLICY','SITE_HOME_TITLE','SITE_HOME_EYEBROW','SITE_HOME_DESCRIPTION','SITE_WORKSPACE_LABEL','SITE_WORKSPACE_TAGLINE','SITE_FOOTER']},
 {id:'external',label:'外部接入',keys:['SITE_API_TITLE','SITE_MCP_NAME','SITE_API_DESCRIPTION','SITE_MCP_DESCRIPTION']}
];
const sourceLabels={saved:'已保存',environment:'部署环境',default:'程序默认'};
const help:Record<string,string>={
 identity:'配置机构单点登录、目录认证与资料同步。',
 branding:'统一设置站点名称、图标、登录页文案、浏览器标题、页脚及对外服务名称。保存后立即更新。',
 integrations:'配置 Dify 许可地址与 Java 判题服务。',
 ai:'设置机构教学、代码审阅和模型请求策略。',
 workers:'新请求和下一次任务调度采用保存后的设置。',
 attendance:'配置动态码、地理位置及校内网络考勤。',
 retention:'缩短保留期限可能永久删除已到期的资源，请先备份。'
};

function RuntimeSubsections({label,items,value,onChange,disabled,variant=''}:{label:string;items:{id:string;label:string}[];value:string;onChange:(value:string)=>void;disabled:boolean;variant?:string}){
 return <>
  <div className="settings-navigation-desktop">
   <div className={'runtime-identity-nav '+variant} role="group" aria-label={label}>{items.map(item=><button type="button" key={item.id} className={value===item.id?'':'secondary'} aria-pressed={value===item.id} disabled={disabled} onClick={()=>onChange(item.id)}>{item.label}</button>)}</div>
  </div>
  <label className="settings-navigation-mobile"><span>{label}</span><select aria-label={label} value={value} disabled={disabled} style={{minHeight:44}} onChange={event=>onChange(event.currentTarget.value)}>
   {items.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}
  </select></label>
 </>;
}

export default function RuntimeSettings({onDirtyChange,onBusyChange}:{onDirtyChange:(dirty:boolean)=>void;onBusyChange:(busy:boolean)=>void}){
 const queryClient=useQueryClient();
 const [data,setData]=useState<RuntimeData|null>(null),[group,setGroup]=useState('identity'),[identitySection,setIdentitySection]=useState('cas'),[brandingSection,setBrandingSection]=useState('identity'),[draft,setDraft]=useState<Draft>({}),[reset,setReset]=useState<string[]>([]),[loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[testing,setTesting]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const imageRead=useRef(0),[readingImage,setReadingImage]=useState<string|null>(null),[ssoReading,setSsoReading]=useState(false);
 const dirty=Object.keys(draft).length+reset.length>0,busy=loading||saving||!!testing||!!readingImage||ssoReading;
 const logoPicker=useRef<HTMLButtonElement>(null),faviconPicker=useRef<HTMLButtonElement>(null);
 const imageFocus=useRef<{origin:HTMLButtonElement;generation:number;abandoned:boolean;cleanup:()=>void}|null>(null);
 useEffect(()=>()=>{imageRead.current++;imageFocus.current?.cleanup();imageFocus.current=null;},[]);
 useLayoutEffect(()=>{
  const pending=imageFocus.current;if(!pending||readingImage!==null)return;
  imageFocus.current=null;pending.cleanup();
  if(!pending.abandoned&&pending.generation===imageRead.current&&pending.origin.isConnected&&!pending.origin.disabled&&document.hasFocus()&&document.activeElement===document.body)pending.origin.focus();
 },[readingImage]);
 useEffect(()=>{onDirtyChange(dirty);return()=>onDirtyChange(false);},[dirty,onDirtyChange]);
 useEffect(()=>{onBusyChange(saving||!!testing||!!readingImage||ssoReading);return()=>onBusyChange(false);},[saving,testing,readingImage,ssoReading,onBusyChange]);
 const load=useCallback(async(signal?:AbortSignal)=>{
  setLoading(true);setError('');setNotice('');
  try{const value=await request<RuntimeData>('/admin/runtime-settings','GET',undefined,signal);if(!signal?.aborted){setData(value);setDraft({});setReset([]);}}
  catch(e){if(!signal?.aborted)setError((e as Error).message);}
  finally{if(!signal?.aborted)setLoading(false);}
 },[]);
 useEffect(()=>{const controller=new AbortController();void load(controller.signal);return()=>controller.abort();},[load]);
 function discard(){setDraft({});setReset([]);setError('');setNotice('');}
 function edit(field:Setting,value:string|boolean){
  setReset(current=>current.filter(k=>k!==field.key));
  setDraft(current=>{
   const next={...current};
   if((field.kind==='secret'&&value==='')||(field.kind==='boolean'?value===field.value:String(value)===String(field.value??'')))delete next[field.key];
   else next[field.key]=value;
   return next;
  });
  setNotice('');
 }
 function clearSecret(field:Setting){setReset(current=>current.filter(k=>k!==field.key));setDraft(current=>({...current,[field.key]:''}));setNotice('');}
 function resetField(field:Setting){
  setDraft(current=>{const next={...current};delete next[field.key];return next;});
  setReset(current=>current.includes(field.key)||field.source!=='saved'?current.filter(k=>k!==field.key):[...current,field.key]);setNotice('');
 }
 async function save(event:FormEvent){
  event.preventDefault();if(!data||!dirty||busy)return;
  const values:Record<string,string|number|boolean>={};
  for(const [key,value] of Object.entries(draft)){
   const field=data.fields.find(f=>f.key===key)!;
   if(field.kind==='integer'){
    const number=Number(value);
    if(String(value).trim()===''||!Number.isInteger(number)||number<(field.min??-Infinity)||number>(field.max??Infinity)){setError(field.label+'必须为规定范围内的整数。');return;}
    values[key]=number;
   }else values[key]=value;
  }
  if(group==='identity'&&[...Object.keys(draft),...reset].some(key=>data.fields.some(f=>f.key===key&&f.group==='identity'))&&!window.confirm('保存身份认证配置后，新登录将使用此配置。请确认服务地址及身份属性正确。'))return;
  if(group==='retention'&&!window.confirm('资源清理将使用新的保留期限。请确认已备份需要保留的文件。'))return;
  setSaving(true);setError('');setNotice('');
  try{setData(await request<RuntimeData>('/admin/runtime-settings','PATCH',{values,reset}));setDraft({});setReset([]);setNotice('运行配置已保存。');void queryClient.invalidateQueries({queryKey:['auth-options']});void queryClient.invalidateQueries({queryKey:brandingQueryKey});}
  catch(e){setError((e as Error).message);}finally{setSaving(false);}
 }
 async function test(service:string,source?:string){
  if(busy||dirty)return;
  setTesting(source?'cas:'+source:service);setError('');setNotice('');
  try{
   const result=await request<{ok:boolean}>('/admin/runtime-settings/test','POST',{service,...(source?{source}:{})});
   const label=service==='cas'?'CAS':service==='ldap'?'LDAP':'Piston';
   if(result.ok)setNotice(label+' 连接检查通过。');else setError(label+' 连接检查失败，请检查已保存的服务地址、认证参数及网络。');
  }catch(e){setError((e as Error).message);}finally{setTesting('');}
 }
 async function selectBrandImage(field:Setting,file:File|undefined){
  if(!file)return;
  setError('');
  if(!file.type.startsWith('image/')){setError('请选择图片文件。');return;}
  const generation=++imageRead.current;
  imageFocus.current?.cleanup();imageFocus.current=null;
  const origin=(field.key==='SITE_FAVICON'?faviconPicker:logoPicker).current;
  if(origin&&document.activeElement===origin){
   const pending={origin,generation,abandoned:false,cleanup:()=>document.removeEventListener('focusin',onFocus)};
   function onFocus(event:FocusEvent){if(event.target!==origin&&event.target!==document.body)pending.abandoned=true;}
   imageFocus.current=pending;document.addEventListener('focusin',onFocus);
  }
  setReadingImage(field.key);
  try{
   const {compressImage}=await import('../lib/mediaCompression');
   const converted=await compressImage(file,512*1024,false,undefined,field.key==='SITE_FAVICON'?128:512);
   const value=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error('无法读取图片。'));reader.readAsDataURL(converted);});
   if(generation===imageRead.current)edit(field,value);
  }catch(e){if(generation===imageRead.current)setError((e as Error).message);}
  finally{if(generation===imageRead.current)setReadingImage(null);}
 }
 const list=data?.fields.filter(field=>field.group===group)??[];
 function control(field:Setting){
  const hasDraft=Object.hasOwn(draft,field.key),resetting=reset.includes(field.key);
  const rawValue=hasDraft?draft[field.key]:field.kind==='secret'?'':field.value;
  const value=field.key==='CAS_VALIDATION_PATH'?String(rawValue??'').replace(/^\//,''):rawValue;
  const id='runtime-'+field.key;
  const described=id+'-help';
  const disabled=busy||resetting;
  const label=field.label;
  return <div key={field.key} className={'runtime-setting '+(['prompt','urls'].includes(field.kind)?'runtime-setting-wide':'')}>
   <div className="runtime-setting-heading"><label htmlFor={id}>{label}</label><span className="runtime-setting-source">{resetting?'待恢复':hasDraft?(field.kind==='secret'&&value===''?'待清除':'待保存'):sourceLabels[field.source]}</span></div>
   {field.kind==='brand_image'?<div className="branding-image-control"><div className={'branding-image-preview '+(field.key==='SITE_FAVICON'?'branding-icon-preview':'')}>{value?<img src={String(value)} alt={label+'预览'}/>:<span>默认图标</span>}</div><div className="branding-image-actions"><UploadPicker buttonRef={field.key==='SITE_FAVICON'?faviconPicker:logoPicker} label={'选择'+label} inputLabel={label} inputId={id} describedBy={described} accept="image/*" disabled={disabled} compact drop={false} onFiles={files=>{void selectBrandImage(field,files[0]);}}/><button type="button" className="secondary" disabled={disabled||!value} onClick={()=>edit(field,'')}>使用默认图标</button>{readingImage===field.key&&<span role="status">正在处理{label}…</span>}</div></div>:
    field.kind==='brand_color'?<div className="sso-color-field"><input id={id} aria-describedby={described} type="text" pattern="#[0-9a-fA-F]{6}" maxLength={7} value={String(value??'')} disabled={disabled} placeholder="默认颜色" onChange={e=>edit(field,e.target.value)}/><input type="color" aria-label={label+'选色器'} value={validColor(value)?value:field.key==='SITE_LOGIN_ACCENT_COLOR'?'#78e6d3':'#101e2f'} disabled={disabled} onChange={e=>edit(field,e.target.value)}/><button type="button" className="secondary" disabled={disabled||!value} onClick={()=>edit(field,'')}>默认</button></div>:
    field.kind==='boolean'?<label className="checkbox runtime-toggle"><input id={id} aria-label={label} aria-describedby={described} type="checkbox" checked={value===true} disabled={disabled} onChange={e=>edit(field,e.target.checked)}/>启用</label>:
    field.kind==='choice'?<select id={id} aria-describedby={described} value={String(value??'')} disabled={disabled} onChange={e=>edit(field,e.target.value)}>{!field.options?.some(option=>option.value===String(value??''))&&<option value={String(value??'')} disabled>无效配置：{String(value??'')||'未设置'}</option>}{field.options?.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select>:
    ['prompt','urls','brand_multiline'].includes(field.kind)?<textarea id={id} aria-describedby={described} rows={field.kind==='brand_multiline'?3:field.kind==='urls'?4:5} maxLength={field.max_length??(field.kind==='prompt'?4000:16384)} value={String(value??'')} disabled={disabled} onChange={e=>edit(field,e.target.value)}/>:
    <input id={id} aria-describedby={described} type={field.kind==='secret'?'password':field.kind==='integer'?'number':field.kind==='http_url'?'url':'text'} autoComplete={field.kind==='secret'?'new-password':'off'} min={field.min} max={field.max} step={field.kind==='integer'?1:undefined} required={field.kind==='integer'||field.required} maxLength={field.max_length} value={String(value??'')} disabled={disabled} placeholder={field.kind==='secret'?(field.configured?'已配置，留空保持不变':'尚未配置'):undefined} onChange={e=>edit(field,e.target.value)}/>}
   <div id={described} className="runtime-setting-help">{field.help}{field.kind==='integer'&&<span>允许范围：{field.min} 至 {field.max}。</span>}</div>
   <div className="runtime-setting-footer"><code>{field.key}</code><div className="runtime-field-actions">
    {field.kind==='secret'&&(field.configured||hasDraft)&&!resetting&&<button type="button" className="text-button" disabled={busy} aria-label={'清除 '+label} onClick={()=>clearSecret(field)}>清除密码</button>}
    {(field.source==='saved'||hasDraft||resetting)&&<button type="button" className="text-button" disabled={busy} aria-label={(resetting?'取消恢复 ':'恢复部署配置 ')+label} onClick={()=>resetField(field)}>{resetting?'取消恢复':field.source==='saved'?'恢复部署配置':'撤销修改'}</button>}
   </div></div>
  </div>;
 }
 return <div className="runtime-settings">
  <SettingsNavigation label="运行配置分类" disabled={busy} value={group} onChange={next=>{if(next===group)return true;if(busy)return false;if(dirty&&!window.confirm('当前分类有未保存的修改，是否放弃？'))return false;discard();setGroup(next);}} items={groups}/>
  <ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}
  {loading?<Panel><p role="status">正在读取运行配置…</p></Panel>:!data?<Panel><button type="button" className="secondary" onClick={()=>void load()}>重新读取配置</button></Panel>:group==='deployment'?<Panel title="基础部署配置">
   <p className="muted">以下参数决定程序启动、网络边界、数据存储及执行环境，应由部署人员管理。页面不会读取数据库密码、管理员密钥或节点文件路径。</p>
   <dl className="runtime-deploy-list"><div><dt>当前公开访问地址</dt><dd>{data.public_url}</dd></div><div><dt>数据库与持久存储</dt><dd>数据库连接、数据库密码、存储目录及共享挂载</dd></div><div><dt>网络与 HTTPS</dt><dd>监听地址、反向代理、域名、证书及容器端口</dd></div><div><dt>应急登录与日志</dt><dd>应急管理员密钥、服务日志级别</dd></div><div><dt>执行节点</dt><dd>Worker 角色、容器镜像、FFmpeg、FFprobe、LibreOffice 安装路径及 GPU 设备</dd></div></dl>
  </Panel>:<form onSubmit={save}>
   <Panel title={groups.find(item=>item.id===group)?.label}>
    <div className="runtime-intro"><p className="muted">{help[group]}</p><details><summary>配置说明</summary><p className="muted">已保存的配置优先于环境变量。恢复部署配置后，各节点使用自身环境变量或程序默认值。{group==='identity'?'修改身份配置后，尚未完成的 CAS 登录需要重新开始；应急管理员入口始终保留。':group==='integrations'?'Dify 许可地址供教师选择。判题服务须由各判题 Worker 访问，连接测试从 API 服务发起。':group==='ai'?'模型地址、名称、密钥和调用额度在 AI 服务页面配置。':group==='workers'?'正在执行的任务继续完成。未保存的参数仍可使用各节点环境变量。':''}</p></details></div>
    {group==='identity'?<>
     <RuntimeSubsections label="身份认证分类" items={[{id:'cas',label:'CAS 单点登录'},{id:'sources',label:'独立 CAS 认证源'},{id:'ldap',label:'LDAP 目录认证'},{id:'federation',label:'OAuth 2.0 / OIDC / SAML / 独立 LDAP'},{id:'appearance',label:'登录按钮外观'},{id:'sync',label:'资料同步'},{id:'completion',label:'资料补全'}]} value={identitySection} onChange={setIdentitySection} disabled={busy}/>
     {identitySection==='cas'?<>
      <div className="runtime-grid">{list.filter(f=>f.key.startsWith('CAS_')&&f.key!=='CAS_SOURCES_JSON').map(control)}</div>
      <div className="runtime-test-actions"><button type="button" className="secondary" disabled={busy||dirty} onClick={()=>void test('cas','default')}>{testing==='cas'?'正在测试…':'测试已保存的 CAS 配置'}</button></div>
     </>:identitySection==='sources'?<>{list.filter(f=>f.key==='CAS_SOURCES_JSON').map(field=><div key={field.key}><CasSourcesEditor value={String(draft[field.key]??field.value??'')} publicUrl={data.public_url} onChange={value=>edit(field,value)} onTest={id=>void test('cas',id)} disabled={busy||reset.includes(field.key)} testDisabled={dirty}/><div className="runtime-setting-footer"><span className="runtime-setting-source">{reset.includes(field.key)?'待恢复':Object.hasOwn(draft,field.key)?'待保存':sourceLabels[field.source]}</span>{(field.source==='saved'||Object.hasOwn(draft,field.key)||reset.includes(field.key))&&<button type="button" className="text-button" disabled={busy} onClick={()=>resetField(field)}>{reset.includes(field.key)?'取消恢复':field.source==='saved'?'恢复部署配置':'撤销修改'}</button>}</div></div>)}</>:identitySection==='ldap'?<>
      <div className="runtime-grid">{list.filter(f=>f.key.startsWith('LDAP_')).map(control)}</div>
      <div className="runtime-test-actions"><button type="button" className="secondary" disabled={busy||dirty} onClick={()=>void test('ldap')}>{testing==='ldap'?'正在测试…':'测试已保存的 LDAP 配置'}</button></div>
     </>:identitySection==='federation'?<FederationSources disabled={busy||dirty}/>:identitySection==='appearance'?<>{data.fields.filter(f=>f.key==='SITE_SSO_APPEARANCES_JSON').map(field=><SsoAppearanceEditor key={field.key} raw={String(draft[field.key]??field.value??'{}')} casSources={String(draft.CAS_SOURCES_JSON??data.fields.find(f=>f.key==='CAS_SOURCES_JSON')?.value??'')} defaultCasEnabled={!!String(draft.CAS_URL??data.fields.find(f=>f.key==='CAS_URL')?.value??'').trim()} disabled={busy} onChange={value=>edit(field,value)} onReadingChange={setSsoReading}/>)}</>:<div className="runtime-grid">{list.filter(f=>identitySection==='completion'?['SSO_PROFILE_COMPLETION','SSO_EMAIL_VERIFICATION_REQUIRED'].includes(f.key):f.key==='IDENTITY_SYNC_MODE').map(control)}</div>}
    </>:group==='branding'?<>
     <RuntimeSubsections label="站点与品牌分类" items={brandingSections} value={brandingSection} onChange={setBrandingSection} disabled={busy} variant="branding-sections"/>
     <div className="runtime-grid branding-grid">{brandingSections.find(item=>item.id===brandingSection)!.keys.map(key=>list.find(field=>field.key===key)).filter((field):field is Setting=>!!field).map(control)}</div>
    </>:<div className="runtime-grid">{list.map(control)}</div>}
    {group==='attendance'&&<details className="runtime-attendance-guide"><summary>校内 Nginx 映射示例</summary><p className="muted">在校内专用站点配置以下映射，后台填写学生浏览器实际访问的完整地址。替换示例后端地址、映射路径和代理密钥。若平台使用 HTTPS，校内接口也须使用可信 HTTPS 证书。</p><pre>{'location = /attendance {\n    proxy_pass http://api:18300/api/v1/attendance/network-proof;\n    proxy_set_header X-Smartcourse-Attendance-Proxy "<管理员配置的代理密钥>";\n    proxy_set_header X-Smartcourse-Attendance-IP $remote_addr;\n    proxy_set_header Cookie "";\n    proxy_set_header Authorization "";\n}'}</pre><p className="muted">限制校内接口的网络访问范围。若 Nginx 前还有代理，请先正确配置可信代理地址；公开站点不得注入这两个请求头。</p></details>}
    {group==='integrations'&&<div className="runtime-test-actions"><button type="button" className="secondary" disabled={busy||dirty} onClick={()=>void test('piston')}>{testing==='piston'?'正在测试…':'测试已保存的判题配置'}</button></div>}
   </Panel>
   <div className={"runtime-save-bar"+(dirty?" runtime-save-bar-dirty":"")}><span className="muted">{dirty?'待保存 '+(Object.keys(draft).length+reset.length)+' 项配置':'配置已同步'}</span><div className="actions workspace-actions"><button type="button" className="secondary" disabled={busy||!dirty} onClick={discard}>取消修改</button><button type="button" className="secondary" disabled={busy||dirty} onClick={()=>void load()}><RefreshCw size={15}/>刷新</button><button type="submit" disabled={busy||!dirty}><Settings2 size={16}/>{saving?'正在保存…':'保存运行配置'}</button></div></div>
   {group==='identity'&&<p className="runtime-safe-hint muted"><ShieldCheck size={16}/>应急管理员密钥不受本页配置影响。</p>}
  </form>}
 </div>;
}
