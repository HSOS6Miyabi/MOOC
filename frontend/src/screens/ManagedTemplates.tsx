import {usePersistentPageSize} from '../lib/usePersistentPageSize';
import {PageSizeSelect} from '../components/AdminTableTools';
import {useEffect,useRef,useState} from 'react';
import {EmbeddedHeightGrip,useEmbeddedViewportHeight} from '../components/EmbeddedViewportResize';
import {request,type ApiRequestPath} from '../lib/api';
import {Panel,Empty,ErrorMessage} from '../components/ui';
import Modal from '../components/Modal';
import './admin-ai-management.css';

const TEMPLATE_PAGE_SIZES=[20,25,30,50,100] as const;
type Family='prompt'|'mail';
type Draft={name:string;subject:string;body:string};
type Version=Draft&{version:number;created_at:string;author?:string};
type Catalog={categories:{key:string;label:string}[];category:string;active_version:number|null;active_template:Version|null;default:Draft;versions:Version[];total:number};
type Preview={subject:string;plain:string;html:string};
type Props={family:Family;onDirtyChange:(v:boolean)=>void;onBusyChange:(v:boolean)=>void;canWrite?:boolean;smtpEnabled?:boolean};

function ResizableMailPreview({html}:{html:string}){
 const target=useRef<HTMLIFrameElement>(null),height=useEmbeddedViewportHeight();
 return <div className="ai-template-preview-frame">
  <iframe ref={target} title="邮件预览" sandbox="" srcDoc={html} className="ai-template-preview" style={height.style}/>
  <EmbeddedHeightGrip target={target} state={height} label="邮件预览高度"/>
 </div>;
}
export default function ManagedTemplates({family,onDirtyChange,onBusyChange,canWrite=true,smtpEnabled}:Props){
 const mail=family==='mail';
 const [pageSize,setPageSize]=usePersistentPageSize('managed-templates-'+family,25,TEMPLATE_PAGE_SIZES);
 const [category,setCategory]=useState(''),[page,setPage]=useState(1),[refresh,setRefresh]=useState(0);
 const [data,setData]=useState<Catalog|null>(null),[draft,setDraft]=useState<Draft|null>(null),[view,setView]=useState<Draft|null>(null);
 const [enable,setEnable]=useState(false),[preview,setPreview]=useState<Preview|null>(null),[plain,setPlain]=useState(false);
 const [to,setTo]=useState(''),[smtpAvailable,setSmtpAvailable]=useState(false),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[loadError,setLoadError]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const dirty=!!draft;
 const smtpReady=smtpEnabled??smtpAvailable;
 useEffect(()=>{onDirtyChange(dirty);return()=>onDirtyChange(false);},[dirty,onDirtyChange]);
 useEffect(()=>{onBusyChange(busy);return()=>onBusyChange(false);},[busy,onBusyChange]);
 useEffect(()=>{
  if(!mail||!canWrite||smtpEnabled!==undefined)return;
  const c=new AbortController();
  void request<{enabled:boolean}>('/admin/smtp','GET',undefined,c.signal).then(v=>{if(!c.signal.aborted)setSmtpAvailable(v.enabled);}).catch(()=>{if(!c.signal.aborted)setSmtpAvailable(false);});
  return()=>c.abort();
 },[mail,canWrite,smtpEnabled]);
 useEffect(()=>{
  const c=new AbortController();
  setLoading(true);setLoadError('');
  const q=new URLSearchParams({family,page:String(page),page_size:String(pageSize)});if(category)q.set('category',category);
  void request<Catalog>(('/admin/templates?'+q) as ApiRequestPath,'GET',undefined,c.signal).then(v=>{if(c.signal.aborted)return;const last=Math.max(1,Math.ceil(v.total/pageSize));if(page>last){setPage(last);return;}setData(v);}).catch(e=>{if(!c.signal.aborted){setData(null);setLoadError((e as Error).message);}}).finally(()=>{if(!c.signal.aborted)setLoading(false);});
  return()=>c.abort();
 },[family,category,page,pageSize,refresh]);
 async function act(fn:()=>Promise<void>){
  if(busy)return;
  setBusy(true);setError('');setNotice('');
  try{await fn();}catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 function start(value:Draft){
  if(!canWrite)return;
  setView(null);setDraft({name:value.name==='系统默认'?'':value.name,subject:value.subject,body:value.body});setEnable(false);setPreview(null);setError('');
 }
 function update(patch:Partial<Draft>){setDraft(v=>v?{...v,...patch}:v);}
 const params={family,category:data?.category||category};
 function activate(version:number|null){
  if(!canWrite||loading||busy)return;
  if(!window.confirm(version==null?'恢复系统默认模板？':'启用版本 '+version+'？'))return;
  void act(async()=>{await request('/admin/templates/activate','POST',{...params,version});setRefresh(n=>n+1);setNotice(version==null?'已恢复系统默认模板。':'已启用版本 '+version+'。');});
 }
 function showPreview(value:Draft){
  void act(async()=>{setPreview(await request<Preview>('/admin/templates/preview','POST',{...params,...value,name:value.name||'模板预览'}));setPlain(false);});
 }
 function dismiss(){
  if(busy)return;
  if(preview){setPreview(null);return;}
  if(draft&&!window.confirm('放弃当前未保存的模板？'))return;
  setDraft(null);setView(null);setError('');
 }
 const dialogTitle=preview?'邮件效果预览':draft?'编辑新版本':'模板内容';
 const available=!!data&&!loading&&!busy&&!loadError;
 return <>
  <Panel title={mail?'邮件通知模板':'提示词模板管理'}>
   <p className="muted">{mail?'按通知类型配置邮件主题及正文，支持 HTML 与纯文本两种格式。':'按业务分类管理机构附加提示词。系统权限、学术诚信检查及输出格式要求始终有效。'}</p>
   <ErrorMessage message={loadError}/>
   {loadError&&<button type="button" className="secondary" disabled={loading||busy} onClick={()=>setRefresh(n=>n+1)}>重新加载模板</button>}
   {!draft&&!preview&&!view&&<ErrorMessage message={error}/>}
   {notice&&<p className="notice" role="status">{notice}</p>}
   <div className="section-actions">
    <label>模板分类<select value={category||data?.category||''} disabled={!available} onChange={e=>{setCategory(e.target.value);setPage(1);setData(null);setNotice('');}}>{data?.categories.map(v=><option key={v.key} value={v.key}>{v.label}</option>)}</select></label>
    <div><strong>{data?data.active_version==null?'当前使用系统默认模板':'当前使用版本 '+data.active_version:loadError?'模板读取失败':'正在读取模板…'}</strong>{data?.active_template&&<small className="muted" style={{display:'block'}}>{data.active_template.name}</small>}</div>
   </div>
   {data&&<>
    <div className="actions">
     {canWrite&&<button disabled={!available} onClick={()=>start(data.active_template||data.default)}>创建新版本</button>}
     {canWrite&&<button className="secondary" disabled={!available||data.active_version==null} onClick={()=>activate(null)}>恢复系统默认</button>}
     <button className="secondary" disabled={!available} onClick={()=>{setView(data.active_template||data.default);setError('');}}>查看当前内容</button>
     {mail&&data.active_template&&<button className="secondary" disabled={!available} onClick={()=>showPreview(data.active_template!)}>预览当前邮件</button>}
     {mail&&<button className="secondary" disabled={!available} onClick={()=>showPreview(data.default)}>预览默认邮件</button>}
    </div>
    <details><summary>系统默认内容</summary>{mail&&<p>{data.default.subject}</p>}<pre className="ai-template-text">{data.default.body||'无附加提示词'}</pre></details>
   </>}
  </Panel>
  {data&&<Panel title="版本历史">
   {data.versions.length?<div className="table-scroll"><table className="responsive-record-table" role="table"><thead><tr><th>版本 / 名称</th><th>创建时间</th><th>创建人</th><th>状态</th><th>操作</th></tr></thead><tbody>{data.versions.map(v=><tr key={v.version}><td data-label="版本 / 名称">V{v.version} · {v.name}</td><td data-label="创建时间">{new Date(v.created_at).toLocaleString('zh-CN')}</td><td data-label="创建人">{v.author||'—'}</td><td data-label="状态">{data.active_version===v.version?'使用中':'未启用'}</td><td data-label="操作"><div className="row-actions">
    <button className="text-button" disabled={!available} onClick={()=>{setView(v);setError('');}}>查看</button>
    {mail&&<button className="text-button" disabled={!available} onClick={()=>showPreview(v)}>预览</button>}
    {canWrite&&<button className="text-button" disabled={!available||data.active_version===v.version} onClick={()=>activate(v.version)}>启用 / 恢复</button>}
   </div></td></tr>)}</tbody></table></div>:<Empty>尚无自定义版本。</Empty>}
   <div className="workspace-pagination" role="navigation" aria-label="模板版本分页"><PageSizeSelect pageSize={pageSize} onPageSize={size=>{setPageSize(size);setPage(1);}} disabled={!available} options={TEMPLATE_PAGE_SIZES}/><button className="secondary" disabled={!available||page===1} onClick={()=>setPage(p=>p-1)}>上一页</button><span>第 {page} 页，共 {data.total} 个版本</span><button className="secondary" disabled={!available||page*pageSize>=data.total} onClick={()=>setPage(p=>p+1)}>下一页</button></div>
  </Panel>}
  {mail&&data&&canWrite&&<Panel title="发送测试邮件">
   <form onSubmit={e=>{e.preventDefault();if(!smtpReady||!available)return;void act(async()=>{await request('/admin/smtp/test','POST',{to,category:data.category});setNotice('测试邮件已发送。');});}}>
    <label>收件人<input type="email" required value={to} disabled={busy||!smtpReady} onChange={e=>setTo(e.target.value)}/></label>
    <p className="muted">{smtpReady?'使用当前已启用的模板和 SMTP 设置发送。':'请先启用 SMTP 邮件服务。'}</p>
    <button disabled={!available||!smtpReady||!to.trim()}>发送测试邮件</button>
   </form>
  </Panel>}
  {(draft||view||preview)&&<Modal title={dialogTitle} className="ai-management-modal" onDismiss={dismiss}><div className="dialog">
   <div className="section-actions"><h2>{dialogTitle}</h2><button className="secondary" disabled={busy} onClick={dismiss}>{preview?'关闭预览':'关闭'}</button></div>
   <ErrorMessage message={error}/>
   {preview?<><p className="ai-detail-id"><strong>主题：</strong>{preview.subject}</p><div className="actions"><button className="secondary" onClick={()=>setPlain(!plain)}>{plain?'查看 HTML 邮件':'查看纯文本'}</button></div>{plain?<pre className="ai-template-text">{preview.plain}</pre>:<ResizableMailPreview html={preview.html}/>}</>:
    draft?<form onSubmit={e=>{e.preventDefault();if(enable&&!window.confirm('保存并启用此模板？'))return;void act(async()=>{const v=await request<{version:number}>('/admin/templates','POST',{...params,...draft,activate:enable});setDraft(null);setPreview(null);setPage(1);setRefresh(n=>n+1);setNotice('已保存版本 '+v.version+'。');});}}>
     <fieldset className="settings-fields" disabled={busy}>
      <label>模板名称<input required maxLength={100} value={draft.name} onChange={e=>update({name:e.target.value})}/></label>
      {mail&&<label>邮件主题<input required maxLength={200} value={draft.subject} onChange={e=>update({subject:e.target.value})}/></label>}
      <label>{mail?'邮件正文':'附加提示词'}<textarea required rows={10} maxLength={mail?10000:4000} value={draft.body} onChange={e=>update({body:e.target.value})}/></label>
      {mail&&<p className="muted">可用变量：{'{{site_name}}、{{title}}、{{site_url}}、{{body}}'}。正文必须包含 {'{{body}}'}，主题不能包含正文变量。HTML 字符将按文本显示。</p>}
      <label className="checkbox"><input type="checkbox" checked={enable} onChange={e=>setEnable(e.target.checked)}/>保存后立即启用</label>
     </fieldset>
     <div className="actions"><button disabled={busy}>保存版本</button>{mail&&<button type="button" className="secondary" disabled={busy} onClick={()=>showPreview(draft)}>预览邮件</button>}<button type="button" className="secondary" disabled={busy} onClick={dismiss}>取消编辑</button></div>
    </form>:
    view&&<><h3>{view.name}</h3>{mail&&<p><strong>邮件主题：</strong>{view.subject}</p>}<pre className="ai-template-text">{view.body||'无附加提示词'}</pre><div className="actions">{canWrite&&<button disabled={busy} onClick={()=>start(view)}>从此版本创建</button>}{mail&&<button className="secondary" disabled={busy} onClick={()=>showPreview(view)}>预览邮件</button>}</div></>}
  </div></Modal>}
 </>;
}
