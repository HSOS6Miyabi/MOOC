import {useEffect,useState,type FormEvent} from 'react';
import {request} from '../lib/api';
import {Panel,ErrorMessage,Empty} from './ui';
import Modal from './Modal';
import {StorageTrend} from './StorageTrend';
import {AdminList} from './AdminTableTools';

type Provider={id:string;name:string;endpoint:string;bucket:string;region:string;key_prefix:string;path_style:boolean;credentials_configured:boolean;session_token_configured:boolean;direct_upload:boolean;direct_download:boolean;student_direct_download:boolean;asset_count:number;logical_bytes:number;stored_bytes:number;recycled_bytes:number};
export type Settings={default_provider_id:string|null;local_asset_count:number;providers:Provider[];local_logical_bytes:number;local_stored_bytes:number;local_recycled_bytes:number;history:{day:string;provider_key:string;stored_bytes:number;logical_bytes:number}[]};
type Form={name:string;endpoint:string;bucket:string;region:string;key_prefix:string;path_style:boolean;access_key:string;secret_key:string;session_token:string;clear_session_token:boolean;direct_upload:boolean;direct_download:boolean;student_direct_download:boolean};
export function capacity(bytes:number){const units=['B','KiB','MiB','GiB','TiB'];let i=0;while(bytes>=1024&&i<units.length-1){bytes/=1024;i++;}return bytes.toLocaleString('zh-CN',{maximumFractionDigits:2})+' '+units[i];}
const initial=():Form=>({name:'',endpoint:'',bucket:'',region:'us-east-1',key_prefix:'smartcourse',path_style:true,access_key:'',secret_key:'',session_token:'',clear_session_token:false,direct_upload:true,direct_download:true,student_direct_download:false});

export default function StorageSettings({canWrite=true}:{canWrite?:boolean}={}){
 const [settings,setSettings]=useState<Settings|null>(null),[form,setForm]=useState<Form>(initial),[editing,setEditing]=useState<string|null>(null),[showForm,setShowForm]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[warning,setWarning]=useState('');
 const load=async()=>setSettings(await request<Settings>('/admin/storage'));
 useEffect(()=>{void load().catch(e=>setError(e.message));},[]);
 function field<K extends keyof Form>(key:K,value:Form[K]){setForm(old=>({...old,[key]:value}));}
 function edit(provider?:Provider){
  setEditing(provider?.id||null);setShowForm(true);setError('');setNotice('');setWarning('');
  setForm(provider?{...initial(),name:provider.name,endpoint:provider.endpoint,bucket:provider.bucket,region:provider.region,key_prefix:provider.key_prefix,path_style:provider.path_style,direct_upload:provider.direct_upload,direct_download:provider.direct_download,student_direct_download:provider.student_direct_download}:initial());
 }
 async function action(fn:()=>Promise<void>){setBusy(true);setError('');setNotice('');setWarning('');try{await fn();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 async function save(event:FormEvent){
  event.preventDefault();
  await action(async()=>{
   const credentials={...(form.access_key?{access_key:form.access_key}:{}),...(form.secret_key?{secret_key:form.secret_key}:{}),...(form.session_token?{session_token:form.session_token}:{}),clear_session_token:form.clear_session_token};
   const options={name:form.name,direct_upload:form.direct_upload,direct_download:form.direct_download,student_direct_download:form.direct_download&&form.student_direct_download};
   if(editing)await request(`/admin/storage/${editing}`,'PATCH',{...options,...credentials});
   else await request('/admin/storage','POST',{...options,...credentials,endpoint:form.endpoint,bucket:form.bucket,region:form.region,key_prefix:form.key_prefix,path_style:form.path_style});
   setForm(initial());setEditing(null);setShowForm(false);await load();setNotice('存储提供商已保存。');
  });
 }
 function activate(provider:Provider|null){
  if(!window.confirm('将新文件保存到'+(provider?provider.name:'内置本地存储')+'？已有文件仍从原存储位置读取。'))return;
  void action(async()=>{await request('/admin/storage/default','POST',{provider_id:provider?.id||null});await load();setNotice('默认存储已切换。');});
 }
 function test(provider:Provider){
  void action(async()=>{
   const result=await request<{elapsed_ms:number;browser_url:string;browser_upload_url:string}>(`/admin/storage/${provider.id}/test`,'POST',{});
   const checkRead=async()=>{
    const response=await fetch(result.browser_url,{mode:'cors',credentials:'omit',redirect:'follow',cache:'no-store'});
    if(!response.ok||await response.text()!=='smartcourse-browser-check')throw new Error('读取失败');
   };
   const checkWrite=async()=>{
    const response=await fetch(result.browser_upload_url,{method:'PUT',mode:'cors',credentials:'omit',redirect:'follow',body:'smartcourse-browser-check'});
    if(!response.ok)throw new Error('写入失败');
   };
   const [read,write]=await Promise.allSettled([checkRead(),checkWrite()]);
   const details=(read.status==='fulfilled'?'浏览器跨域读取检查成功':'浏览器跨域读取失败')+'；'+(write.status==='fulfilled'?'浏览器跨域上传检查成功':'浏览器跨域上传失败');
   const summary=provider.name+'：服务器读写、分片上传、Range 和删除检查成功（'+result.elapsed_ms+' 毫秒）。'+details+'。';
   if(read.status==='fulfilled'&&write.status==='fulfilled')setNotice(summary);
   else setWarning(summary+' 请检查对象存储的 CORS 和访问地址。');
  });
 }
 function closeForm(){if(busy)return;setShowForm(false);setEditing(null);setForm(initial());setError('');}
 return <div className="storage-settings"><ErrorMessage message={showForm?'':error}/>{notice&&<p className="notice" role="status">{notice}</p>}{warning&&<p className="error" role="status">{warning}</p>}
  <Panel title="文件存储"><p className="muted">{canWrite?'选择新上传文件的默认存储位置。已保存的文件和预览始终使用原来的提供商；切换后不需要迁移数据或修改课程内容。':'查看文件存储位置、提供商配置和容量统计。'}</p>
   <div className="section-actions"><strong>默认存储：{settings?(settings.providers.find(p=>p.id===settings.default_provider_id)?.name||'内置本地存储'):'正在加载…'}</strong>{canWrite&&<button type="button" disabled={busy} onClick={()=>edit()}>添加 S3 存储</button>}</div>
   {settings&&<AdminList<Provider|null> name={canWrite?'storage-providers':'storage-providers-read'} label="存储提供商" regionClassName="storage-provider-table" rows={[null,...settings.providers]} rowKey={p=>p?.id??'local'} disabled={busy} columns={[{id:'name',label:'存储提供商',value:p=>p?.name??'内置本地存储',search:p=>p?[p.name,p.endpoint,p.bucket,p.region].join(' '):'内置本地存储',fixed:true},{id:'count',label:'文件数量',value:p=>p?.asset_count??settings.local_asset_count},{id:'bytes',label:'主文件占用',value:p=>p?.stored_bytes??settings.local_stored_bytes},{id:'recycled',label:'回收站文件',value:p=>p?.recycled_bytes??settings.local_recycled_bytes},{id:'saved',label:'去重节省',value:p=>Math.max(0,(p?.logical_bytes??settings.local_logical_bytes??0)-(p?.stored_bytes??settings.local_stored_bytes??0))},{id:'access',label:'浏览器访问'},...(canWrite?[{id:'actions',label:'操作',fixed:true}]:[])]} filters={[{id:'type',label:'存储类型',options:{local:'本地存储',s3:'S3 存储'},value:p=>p?'s3':'local'},{id:'default',label:'默认状态',options:{yes:'默认',no:'非默认'},value:p=>(p?.id??null)===settings.default_provider_id?'yes':'no'}]} renderRow={p=>p?<><td data-label="存储提供商"><strong>{p.name}</strong>{p.id===settings.default_provider_id&&<span className="storage-default-label">默认</span>}<small style={{display:'block',overflowWrap:'anywhere'}}>{p.endpoint}</small><small style={{display:'block',overflowWrap:'anywhere'}}>{p.bucket}{p.key_prefix?'/'+p.key_prefix:''} · {p.region}</small><small>{p.path_style?'Path style':'Virtual-host style'} · {p.credentials_configured?'已配置访问凭据':'未配置访问凭据'}{p.session_token_configured?' · 已配置会话令牌':''}</small></td><td data-label="文件数量">{p.asset_count}</td><td data-label="主文件占用">{capacity(p.stored_bytes||0)}</td><td data-label="回收站文件">{capacity(p.recycled_bytes||0)}</td><td data-label="去重节省">{capacity(Math.max(0,(p.logical_bytes||0)-(p.stored_bytes||0)))}</td><td data-label="浏览器访问"><span className="storage-transfer-mode">{p.direct_upload?'直接上传':'服务器上传'}</span><span className="storage-transfer-mode">{p.direct_download?(p.student_direct_download?'直接读取（含学生）':'教师直接读取'):'服务器读取'}</span></td>{canWrite&&<td data-label="操作"><div className="row-actions"><button type="button" className="text-button" disabled={busy} onClick={()=>edit(p)}>编辑</button><button type="button" className="text-button" disabled={busy} onClick={()=>test(p)}>测试连接</button>{p.id!==settings.default_provider_id&&<button type="button" className="text-button" disabled={busy} onClick={()=>activate(p)}>设为默认</button>}</div></td>}</>:<><td data-label="存储提供商"><strong>内置本地存储</strong>{settings.default_provider_id===null&&<span className="storage-default-label">默认</span>}</td><td data-label="文件数量">{settings.local_asset_count}</td><td data-label="主文件占用">{capacity(settings.local_stored_bytes||0)}</td><td data-label="回收站文件">{capacity(settings.local_recycled_bytes||0)}</td><td data-label="去重节省">{capacity(Math.max(0,(settings.local_logical_bytes||0)-(settings.local_stored_bytes||0)))}</td><td data-label="浏览器访问">服务器传输</td>{canWrite&&<td data-label="操作">{settings.default_provider_id!==null&&<button type="button" className="text-button" disabled={busy} onClick={()=>activate(null)}>设为默认</button>}</td>}</>}/>}
   {settings&&!settings.providers.length&&<Empty>尚未添加 S3 存储提供商。</Empty>}
  </Panel>
  {settings&&<Panel title="存储容量趋势"><div className="section-actions"><p className="muted">最近 90 天每日登记的主文件容量（UTC 日期）。去重节省为逻辑容量与独立对象容量之差；不包含预览、临时文件及等待删除的对象。</p><button type="button" className="secondary" disabled={busy} onClick={()=>void action(load)}>刷新容量</button></div>{settings.history?.length?<StorageTrend settings={settings}/>:<Empty>暂无历史记录。</Empty>}</Panel>}
  {canWrite&&showForm&&<Modal title={editing?'编辑存储提供商':'添加 S3 存储提供商'} onDismiss={closeForm} className="storage-provider-modal"><div className="dialog"><h2>{editing?'编辑存储提供商':'添加 S3 存储提供商'}</h2><ErrorMessage message={error}/><form onSubmit={save}><fieldset disabled={busy} className="storage-provider-fields">
   <div className="form-grid">
    <label>显示名称<input required maxLength={100} value={form.name} onChange={e=>field('name',e.target.value)} placeholder="例如：课程资源存储"/></label>
    <label>S3 服务地址<input required type="url" disabled={!!editing} value={form.endpoint} onChange={e=>field('endpoint',e.target.value)} placeholder="https://s3.example.com"/></label>
    <label>Bucket<input required disabled={!!editing} value={form.bucket} onChange={e=>field('bucket',e.target.value)} placeholder="smartcourse-assets"/></label>
    <label>Region<input required disabled={!!editing} value={form.region} onChange={e=>field('region',e.target.value)} placeholder="us-east-1"/></label>
    <label>对象键前缀<input disabled={!!editing} value={form.key_prefix} onChange={e=>field('key_prefix',e.target.value)} placeholder="smartcourse"/></label>
    <label>寻址方式<select disabled={!!editing} value={form.path_style?'path':'virtual'} onChange={e=>field('path_style',e.target.value==='path')}><option value="path">Path style（服务地址 / Bucket）</option><option value="virtual">Virtual-host style（Bucket 子域名）</option></select></label>
    <label>Access Key ID<input required={!editing} type="password" autoComplete="new-password" value={form.access_key} onChange={e=>field('access_key',e.target.value)} placeholder={editing?'已配置，留空保持不变':'输入访问密钥 ID'}/></label>
    <label>Secret Access Key<input required={!editing} type="password" autoComplete="new-password" value={form.secret_key} onChange={e=>field('secret_key',e.target.value)} placeholder={editing?'已配置，留空保持不变':'输入访问密钥'}/></label>
    <label>Session Token（可选）<input type="password" autoComplete="new-password" value={form.session_token} onChange={e=>{field('session_token',e.target.value);field('clear_session_token',false);}} placeholder="临时凭据的会话令牌"/></label>
   </div>
   {!!editing&&<label className="checkbox"><input type="checkbox" checked={form.clear_session_token} onChange={e=>{field('clear_session_token',e.target.checked);if(e.target.checked)field('session_token','');}}/>清除已保存的 Session Token</label>}
   <label className="checkbox"><input type="checkbox" checked={form.direct_upload} onChange={e=>field('direct_upload',e.target.checked)}/>允许浏览器直接上传文件</label>
   <label className="checkbox"><input type="checkbox" checked={form.direct_download} onChange={e=>field('direct_download',e.target.checked)}/>允许浏览器直接读取文件</label>
   <label className="checkbox"><input type="checkbox" disabled={!form.direct_download} checked={form.direct_download&&form.student_direct_download} onChange={e=>field('student_direct_download',e.target.checked)}/>允许学生直接读取普通教学资源</label>
   <p className="muted">存储位置在创建后固定，密钥可以更新。浏览器直传需要允许本站跨域 PUT；直读需要允许 GET、HEAD 和 Range。启用学生直读后，已签发的临时地址在有效期内仍可使用，安全考试附件始终通过服务器检查访问权限。</p>
   </fieldset><div className="actions storage-provider-actions"><button type="submit" disabled={busy}>{busy?'正在处理…':'保存提供商'}</button><button type="button" className="secondary" disabled={busy} onClick={closeForm}>取消</button></div>
  </form></div></Modal>}
  <Panel title="连接配置说明"><p className="muted">S3 地址应同时可供服务器和浏览器访问。存储桶应设为私有，使用仅限该 Bucket 和前缀的凭据。浏览器跨域规则需允许本站 Origin、GET、HEAD、PUT 和 Range 请求，并公开 ETag、Content-Range、Accept-Ranges 响应头。服务端会自动处理 S3 的 HTTP 3XX 重定向。</p></Panel>
 </div>;
}
