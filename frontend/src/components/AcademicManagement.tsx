import {AdminList} from './AdminTableTools';
import {UserIdentity} from './UserAvatar';
import {useEffect,useLayoutEffect,useRef,useState,type FormEvent} from 'react';
import {request,type ApiRequestPath} from '../lib/api';
import {csv} from '../lib/export';
import {LatestRequest} from '../lib/latestRequest';
import {useNavigationProtection} from '../lib/navigationGuard';
import {readUserImport,importHeaders,type ImportRow} from '../lib/userImport';
import Modal from './Modal';
import UploadPicker from './UploadPicker';
import {Panel,Empty,ErrorMessage} from './ui';

type Entry={id:string;kind:string;name:string;parent_id:string|null;starts_on?:string;ends_on?:string};
type Catalog={organizations:Entry[];periods:Entry[]};
const kinds:Record<string,string>={college:'学院',department:'系',major:'专业',grade:'年级',administrative_class:'行政班',year:'学年',term:'学期'};
const parents:Record<string,string>={department:'college',major:'department',grade:'major',administrative_class:'grade',term:'year'};
const emptyCatalog:Catalog={organizations:[],periods:[]};
function useCatalog(){
 const [data,setData]=useState<Catalog>(emptyCatalog),[error,setError]=useState(''),[loading,setLoading]=useState(true);
 const requests=useRef(new LatestRequest()).current;
 async function reload(){const controller=requests.begin();setLoading(true);setError('');try{const value=await request<Catalog>('/academic-catalog','GET',undefined,controller.signal);if(requests.isCurrent(controller))setData(value);}catch(e){if(requests.isCurrent(controller))setError((e as Error).message);}finally{if(requests.isCurrent(controller))setLoading(false);}}
 useEffect(()=>{void reload();return()=>requests.cancel();},[requests]);
 return {data,error,loading,reload};
}
function label(entry:Entry,items:Entry[]):string{
 const names=[entry.name];let parent=entry.parent_id;
 for(let i=0;i<5&&parent;i++){const value=items.find(x=>x.id===parent);if(!value)break;names.unshift(value.name);parent=value.parent_id;}
 return names.join(' / ');
}
function SelectEntry({items,value,onChange,title,empty='未指定',required=false,disabled=false,allItems=items}:{items:Entry[];value:string;onChange:(value:string)=>void;title:string;empty?:string;required?:boolean;disabled?:boolean;allItems?:Entry[]}){
 return <label>{title}<select aria-label={title} value={value} required={required} disabled={disabled} onChange={e=>onChange(e.target.value)}><option value="">{empty}</option>{items.map(item=><option value={item.id} key={item.id}>{label(item,allItems)}</option>)}</select></label>;
}
function useMutation(onDone:()=>void){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const pending=useRef(false);
 async function submit(path:ApiRequestPath,body:unknown){
  if(pending.current)return;
  pending.current=true;setBusy(true);setError('');
  try{await request(path,'POST',body);onDone();}catch(e){setError((e as Error).message);}finally{pending.current=false;setBusy(false);}
 }
 return {busy,error,submit,clearError:()=>setError('')};
}
function Buttons({busy,disabled,onClose,submitLabel='保存'}:{busy:boolean;disabled?:boolean;onClose:()=>void;submitLabel?:string}){
 return <div className="actions"><button type="button" className="secondary" disabled={busy} onClick={onClose}>取消</button><button type="submit" disabled={busy||disabled}>{busy?'正在处理…':submitLabel}</button></div>;
}

export function UserImportDialog({onClose,onDone}:{onClose:()=>void;onDone:()=>void}){
 const [rows,setRows]=useState<ImportRow[]>([]),[reading,setReading]=useState(false),[parseError,setParseError]=useState(''),[selectedFileName,setSelectedFileName]=useState('');
 const mutation=useMutation(onDone);
 const catalog=useCatalog();
 const [organization,setOrganization]=useState('');
 const pickerButton=useRef<HTMLButtonElement>(null),restorePickerFocus=useRef(false);
 useLayoutEffect(()=>{
  if(reading){
   const changedFocus=(event:FocusEvent)=>{if(event.target!==pickerButton.current&&event.target!==document.body)restorePickerFocus.current=false;};
   document.addEventListener('focusin',changedFocus);
   return()=>document.removeEventListener('focusin',changedFocus);
  }
  if(!restorePickerFocus.current)return;
  restorePickerFocus.current=false;
  if(document.activeElement===document.body&&pickerButton.current&&!pickerButton.current.disabled)pickerButton.current.focus();
 },[reading]);
 async function read(file:File){restorePickerFocus.current=document.activeElement===pickerButton.current;setSelectedFileName(file.name);setReading(true);setRows([]);setParseError('');mutation.clearError();try{setRows(await readUserImport(file));}catch(e){setParseError((e as Error).message);}finally{setReading(false);}}
 return <Modal title="批量导入用户" className="academic-import-modal" onDismiss={()=>{if(!mutation.busy&&!reading)onClose();}}><form className="dialog academic-dialog" onSubmit={e=>{e.preventDefault();if(rows.length)void mutation.submit('/admin/users/import',{rows:rows.map(row=>({...row,...(organization?{organization_id:organization}:{})}))});}}>
  <h2>批量导入用户</h2><p className="muted">支持 .xlsx 文件的第一张工作表及 CSV 文件。账号和学号请使用文本格式，以保留前导零。导入后使用机构账号登录。</p><details className="workspace-details"><summary>字段与身份来源说明</summary><p>账号、姓名为必填项。默认角色为学生，默认身份来源为 legacy（LDAP 或默认 CAS）。其他 CAS 来源填写已配置的编号。</p></details>
  <button type="button" className="secondary" onClick={()=>csv('用户导入模板',importHeaders,[['student001','示例学生','学生','legacy','','20260001','计算机学院']])}>下载 CSV 模板</button>
  <UploadPicker label="选择导入文件" buttonRef={pickerButton} accept=".xlsx,.csv" disabled={reading||mutation.busy} drop={false} selectedSummary={selectedFileName||undefined} onFiles={files=>{const file=files[0];if(file)void read(file);}}/>
  <SelectEntry items={catalog.data.organizations} value={organization} onChange={setOrganization} title="统一所属组织机构" empty="沿用文件中的院系"/>
  <ErrorMessage message={parseError||mutation.error||catalog.error}/>
  {reading&&<p role="status">正在读取文件…</p>}{rows.length>0&&<><p role="status">共 {rows.length} 条记录，预览前 {Math.min(20,rows.length)} 条。已有账号或无效记录将使本次导入取消。</p><div className="table-scroll" role="region" aria-label="导入记录预览" tabIndex={0}><table><thead><tr><th>账号</th><th>姓名</th><th>角色</th><th>学号</th><th>院系</th><th>身份来源</th></tr></thead><tbody>{rows.slice(0,20).map((row,i)=><tr key={i}><td>{row.username}</td><td>{row.display_name}</td><td>{row.role==='teacher'?'教师':'学生'}</td><td>{row.student_no}</td><td>{row.department}</td><td>{row.identity_source}</td></tr>)}</tbody></table></div></>}
  <Buttons busy={mutation.busy||reading} disabled={!rows.length} onClose={onClose} submitLabel="确认导入"/>
 </form></Modal>;
}

export type SelectedAccount={id:string;username:string;display_name:string;avatar_asset_id?:string|null;expected_role:string;expected_enabled:boolean};
export function UserBulkDialog({accounts,onClose,onDone,delegated=false}:{accounts:SelectedAccount[];onClose:()=>void;onDone:()=>void;delegated?:boolean}){
 const ids=accounts.map(a=>a.id),[confirmed,setConfirmed]=useState(false),[adminConfirmation,setAdminConfirmation]=useState('');
 const [role,setRole]=useState(''),[enabled,setEnabled]=useState(''),[organization,setOrganization]=useState(''),[department,setDepartment]=useState(''),[changeDepartment,setChangeDepartment]=useState(false);
 const catalog=useCatalog(),mutation=useMutation(onDone);
 function submit(e:FormEvent){e.preventDefault();if(((role||enabled)&&!confirmed)||(role==='admin'&&adminConfirmation!=='授权管理员'))return;
  void mutation.submit('/admin/users/bulk',{user_ids:ids,confirm_accounts:accounts.map(({id,username,expected_role,expected_enabled})=>({id,username,expected_role,expected_enabled})),confirm_admin:role==='admin'&&adminConfirmation==='授权管理员',...(role?{role}:{}),...(enabled?{enabled:enabled==='enabled'}:{}),...(organization?{organization_id:organization==='clear'?null:organization}:{}),...(changeDepartment&&!organization?{department}:{})});
 }
 return <Modal title="批量修改用户" onDismiss={()=>{if(!mutation.busy)onClose();}}><form className="dialog" onSubmit={submit}><h2>批量修改 {ids.length} 个用户</h2><p className="muted">只修改选定的字段。停用账号或修改角色后，相关登录会话将失效。</p>
  {!delegated&&<label>系统角色<select aria-label="系统角色" value={role} onChange={e=>{setRole(e.target.value);setConfirmed(false);setAdminConfirmation('');}}><option value="">保持不变</option><option value="student">学生</option><option value="teacher">教师</option><option value="admin">管理员</option></select></label>}
  <label>账号状态<select aria-label="账号状态" value={enabled} onChange={e=>{setEnabled(e.target.value);setConfirmed(false);}}><option value="">保持不变</option><option value="enabled">启用</option><option value="disabled">停用</option></select></label>
  <SelectEntry title="所属组织机构" items={delegated?catalog.data.organizations:[...catalog.data.organizations,{id:'clear',kind:'',name:'清除组织机构',parent_id:null}]} value={organization} onChange={setOrganization} empty="保持不变"/>
  {!organization&&<><label className="checkbox"><input type="checkbox" checked={changeDepartment} onChange={e=>setChangeDepartment(e.target.checked)}/>修改院系文本</label>{changeDepartment&&<label>院系<input value={department} onChange={e=>setDepartment(e.target.value)}/></label>}</>}
  {(role||enabled)&&<><div className="academic-account-preview"><strong>待修改账号（{accounts.length}）</strong><ul>{accounts.map(a=><li key={a.id}><UserIdentity name={a.display_name} username={a.username} assetId={a.avatar_asset_id} size={26}/></li>)}</ul></div><label className="checkbox"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>已核实以上账号及变更内容</label>{role==='admin'&&<label>授予管理员权限须输入“授权管理员”<input autoComplete="off" value={adminConfirmation} onChange={e=>setAdminConfirmation(e.target.value)}/></label>}</>}
  <ErrorMessage message={mutation.error||catalog.error}/><Buttons busy={mutation.busy} disabled={(!role&&!enabled&&!organization&&!changeDepartment)||!!(role||enabled)&&!confirmed||role==='admin'&&adminConfirmation!=='授权管理员'} onClose={onClose}/>
 </form></Modal>;
}

export function BulkClassDialog({admin,onClose,onDone,delegated=false}:{admin:boolean;onClose:()=>void;onDone:()=>void;delegated?:boolean}){
 const [names,setNames]=useState(''),[owner,setOwner]=useState(''),[organization,setOrganization]=useState(''),[period,setPeriod]=useState(''),[description,setDescription]=useState('');
 const catalog=useCatalog(),mutation=useMutation(onDone);
 const rows=names.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
 return <Modal title="批量创建教学班" onDismiss={()=>{if(!mutation.busy)onClose();}}><form className="dialog" onSubmit={e=>{e.preventDefault();if(rows.length&&rows.length<=200)void mutation.submit('/classes/bulk',{rows:rows.map(name=>({name,description,owner_username:owner,organization_id:organization||null,period_id:period||null}))});}}>
  <h2>批量创建教学班</h2><label>教学班名称（每行一个）<textarea rows={8} required value={names} onChange={e=>setNames(e.target.value)} placeholder={'Java 程序设计一班\nJava 程序设计二班'}/></label>
  {admin&&<label>{delegated?'负责人教师账号':'负责人账号（留空为当前账号）'}<input required={delegated} value={owner} onChange={e=>setOwner(e.target.value)}/></label>}
  <SelectEntry title="所属组织机构" items={catalog.data.organizations} value={organization} onChange={setOrganization}/>
  <SelectEntry title="学期" items={catalog.data.periods.filter(x=>x.kind==='term')} allItems={catalog.data.periods} value={period} onChange={setPeriod}/>
  <label>统一教学班介绍<textarea rows={3} value={description} onChange={e=>setDescription(e.target.value)}/></label>
  <p className="muted" role="status">共 {rows.length} 个教学班，每次最多创建 200 个。{new Set(rows).size!==rows.length?' 教学班名称重复，请检查。':''}{rows.some(name=>name.length>200)?' 教学班名称不得超过 200 个字符。':''}</p><ErrorMessage message={mutation.error||catalog.error}/>
  <Buttons busy={mutation.busy} disabled={(delegated&&!owner.trim())||!rows.length||rows.length>200||new Set(rows).size!==rows.length||rows.some(name=>name.length>200)} onClose={onClose} submitLabel="创建教学班"/>
 </form></Modal>;
}

export function AcademicCatalog(){
 const {data,error,loading,reload}=useCatalog();
 const [category,setCategory]=useState('organization'),[editing,setEditing]=useState<Entry|null>(null),[draft,setDraft]=useState(false),[notice,setNotice]=useState('');
 const items=category==='organization'?data.organizations:data.periods;
 const mutation=useMutation(()=>{setEditing(null);setDraft(false);setNotice('已保存。');void reload();});
 const [kind,setKind]=useState('college'),[name,setName]=useState(''),[parent,setParent]=useState(''),[start,setStart]=useState(''),[end,setEnd]=useState('');
 function open(entry?:Entry){mutation.clearError();setEditing(entry||null);setKind(entry?.kind||(category==='organization'?'college':'year'));setName(entry?.name||'');setParent(entry?.parent_id||'');setStart(entry?.starts_on||'');setEnd(entry?.ends_on||'');setDraft(true);setNotice('');}
 return <Panel title="组织机构与教学周期">
  <div className="section-actions"><div className="actions"><button className={category==='organization'?'':'secondary'} onClick={()=>setCategory('organization')}>组织机构</button><button className={category==='period'?'':'secondary'} onClick={()=>setCategory('period')}>学年与学期</button></div><div className="actions"><button className="secondary" disabled={loading} onClick={()=>void reload()}>刷新</button><button onClick={()=>open()}>添加{category==='organization'?'组织机构':'教学周期'}</button></div></div>
  <ErrorMessage message={error||(!draft?mutation.error:'')}/>{notice&&<p className="notice" role="status">{notice}</p>}
  {loading?<p role="status">正在加载…</p>:items.length===0?<Empty>尚未配置{category==='organization'?'组织机构':'学年与学期'}。</Empty>:<AdminList key={category} name={'academic-'+category} label="组织机构与教学周期" rows={items} rowKey={item=>item.id} disabled={mutation.busy} columns={[{id:'name',label:'名称',value:item=>item.name,fixed:true},{id:'kind',label:'类型',value:item=>kinds[item.kind]},{id:'parent',label:category==='organization'?'上级机构':'学年 / 起止日期',value:item=>category==='organization'?(items.find(x=>x.id===item.parent_id)?.name??''):item.starts_on,search:item=>[items.find(x=>x.id===item.parent_id)?.name,item.starts_on,item.ends_on].filter(Boolean).join(' ')},{id:'actions',label:'操作',fixed:true}]} filters={[{id:'kind',label:'机构 / 周期类型',options:Object.fromEntries(Object.entries(kinds).filter(([key])=>category==='organization'?!['year','term'].includes(key):['year','term'].includes(key))),value:item=>item.kind}]} renderRow={item=><><td data-label="名称">{item.name}</td><td data-label="类型">{kinds[item.kind]}</td><td data-label={category==='organization'?'上级机构':'学年 / 起止日期'}>{category==='organization'?(item.parent_id?(items.find(x=>x.id===item.parent_id)?.name??'—'):'—'):<>{item.parent_id&&<small>{items.find(x=>x.id===item.parent_id)?.name}</small>}{item.starts_on} 至 {item.ends_on}</>}</td><td data-label="操作"><div className="row-actions"><button className="text-button" disabled={mutation.busy} onClick={()=>open(item)}>编辑</button><button className="text-button" disabled={mutation.busy} onClick={()=>{if(window.confirm('删除“'+item.name+'”？仍被引用的记录无法删除。'))void mutation.submit('/admin/academic-catalog',{id:item.id,kind:item.kind,action:'delete'});}}>删除</button></div></td></>}/>}
  {draft&&<Modal title={editing?'编辑':'添加'} onDismiss={()=>{if(!mutation.busy)setDraft(false);}}><form className="dialog" onSubmit={e=>{e.preventDefault();void mutation.submit('/admin/academic-catalog',{id:editing?.id,kind,name,parent_id:parent||null,starts_on:start||undefined,ends_on:end||undefined,action:'save'});}}>
   <h2>{editing?'编辑':'添加'}{kinds[kind]}</h2><label>类型<select aria-label="类型" disabled={!!editing} value={kind} onChange={e=>{setKind(e.target.value);setParent('');}}>{Object.entries(kinds).filter(([key])=>category==='organization'?!['year','term'].includes(key):['year','term'].includes(key)).map(([key,value])=><option value={key} key={key}>{value}</option>)}</select></label>
   <label>名称<input required maxLength={200} value={name} onChange={e=>setName(e.target.value)}/></label>
   {parents[kind]&&<SelectEntry required title={kinds[parents[kind]]} items={items.filter(x=>x.kind===parents[kind])} value={parent} onChange={setParent} empty="请选择上级"/>}
   {category==='period'&&<><label>开始日期<input type="date" required value={start} onChange={e=>setStart(e.target.value)}/></label><label>结束日期<input type="date" required min={start} value={end} onChange={e=>setEnd(e.target.value)}/></label></>}
   <ErrorMessage message={mutation.error}/><Buttons busy={mutation.busy} onClose={()=>setDraft(false)}/>
  </form></Modal>}
 </Panel>;
}

export function ClassAcademicSettings({classroom,owner,onChange,onBack}:{classroom:{id:string;name:string;organization_id?:string|null;period_id?:string|null};owner:boolean;onChange:()=>void;onBack:()=>void}){
 const catalog=useCatalog(),[organization,setOrganization]=useState(classroom.organization_id||''),[period,setPeriod]=useState(classroom.period_id||''),[notice,setNotice]=useState(''),[dialog,setDialog]=useState<'copy'|'transfer'|null>(null);
 const [name,setName]=useState(classroom.name+'（副本）'),[copyPeriod,setCopyPeriod]=useState(''),[username,setUsername]=useState('');
 useEffect(()=>{setOrganization(classroom.organization_id||'');setPeriod(classroom.period_id||'');},[classroom.organization_id,classroom.period_id]);
 const metadata=useMutation(()=>{setNotice('教学周期及组织机构已保存。');onChange();});
 const deletion=useMutation(onBack);
 const lifecycle=useMutation(()=>{setDialog(null);setNotice(dialog==='copy'?'教学班已复制。':'所有权已转移。');onChange();});
 const busy=metadata.busy||deletion.busy||lifecycle.busy;
 useNavigationProtection(false,'教学班设置正在保存，请稍候。',busy);
 return <Panel title="组织机构、教学周期与教学班管理">
  <form onSubmit={e=>{e.preventDefault();if(busy)return;void metadata.submit('/classes/'+classroom.id+'/academic' as ApiRequestPath,{organization_id:organization||null,period_id:period||null});}}>
   <div className="form-grid class-settings-academic-fields"><SelectEntry title="所属组织机构" items={catalog.data.organizations} value={organization} onChange={setOrganization} disabled={busy}/><SelectEntry title="学期" items={catalog.data.periods.filter(x=>x.kind==='term')} allItems={catalog.data.periods} value={period} onChange={setPeriod} disabled={busy}/></div>
   <button type="submit" disabled={busy||catalog.loading}>保存教学周期及组织机构</button>
  </form><ErrorMessage message={catalog.error||metadata.error||(!dialog?lifecycle.error:'')}/>{notice&&<p className="notice" role="status">{notice}</p>}
  <div className="section-actions"><p className="muted">复制教学班时保留共享集合的关联、题库、活动草稿及教学配置。</p><div className="actions"><button className="secondary" disabled={busy} onClick={()=>{lifecycle.clearError();setName(classroom.name+'（副本）');setCopyPeriod('');setDialog('copy');}}>复制教学班</button>{owner&&<button className="secondary" disabled={busy} onClick={()=>{lifecycle.clearError();setUsername('');setDialog('transfer');}}>转移所有权</button>}</div></div>
  {dialog&&<Modal title={dialog==='copy'?'复制教学班':'转移教学班所有权'} onDismiss={()=>{if(!lifecycle.busy)setDialog(null);}}><form className="dialog" onSubmit={e=>{e.preventDefault();if(dialog==='copy')void lifecycle.submit('/classes/'+classroom.id+'/copy' as ApiRequestPath,{name,period_id:copyPeriod||null});else if(window.confirm('确认将教学班所有权转移给 '+username+'？'))void lifecycle.submit('/classes/'+classroom.id+'/transfer' as ApiRequestPath,{username});}}>
   <h2>{dialog==='copy'?'复制教学班':'转移教学班所有权'}</h2>
   {dialog==='copy'?<><label>新教学班名称<input required maxLength={200} value={name} onChange={e=>setName(e.target.value)}/></label><SelectEntry title="新学期" items={catalog.data.periods.filter(x=>x.kind==='term')} allItems={catalog.data.periods} value={copyPeriod} onChange={setCopyPeriod}/><p className="muted">共享课程和资料继续使用原集合，作业与考试为独立草稿，原学生、学习记录与成绩不会复制。请在新教学班中重新安排开放时间。</p></>:<><label>新负责人账号<input required maxLength={250} value={username} onChange={e=>setUsername(e.target.value)}/></label><p className="muted">转移后原负责人保留协作教师身份。</p></>}
   <ErrorMessage message={lifecycle.error}/><Buttons busy={lifecycle.busy} onClose={()=>setDialog(null)} submitLabel={dialog==='copy'?'创建副本':'确认转移'}/>
  </form></Modal>}
  {owner&&<div className="section-actions"><p className="muted">删除教学班后，成员暂时无法访问。可在回收站恢复，期满自动清理。</p><button type="button" className="secondary" disabled={busy} onClick={()=>{if(!busy&&window.confirm('确认将“'+classroom.name+'”移入回收站？'))void deletion.submit('/classes/'+classroom.id+'/delete' as ApiRequestPath,{});}}>{deletion.busy?'正在删除…':'移入回收站'}</button></div>}
  <ErrorMessage message={deletion.error}/>
 </Panel>;
}
export function CollectionTransfer({id,onDone}:{id:string;onDone:()=>void}){
 const [open,setOpen]=useState(false),[username,setUsername]=useState(''),[retain,setRetain]=useState(false);
 const mutation=useMutation(()=>{setOpen(false);onDone();});
 return <><button type="button" className="secondary" onClick={()=>{mutation.clearError();setUsername('');setRetain(false);setOpen(true);}}>转移所有权</button>{open&&<Modal title="转移集合所有权" onDismiss={()=>{if(!mutation.busy)setOpen(false);}}><form className="dialog" onSubmit={e=>{e.preventDefault();if(window.confirm('确认将集合所有权转移给 '+username+'？'))void mutation.submit('/collections/'+id+'/transfer' as ApiRequestPath,{username,retain_collaboration:retain});}}>
  <h2>转移集合所有权</h2><label>新负责人账号<input required maxLength={250} value={username} onChange={e=>setUsername(e.target.value)}/></label><label className="checkbox"><input type="checkbox" checked={retain} onChange={e=>setRetain(e.target.checked)}/>原负责人保留协作教师身份</label><ErrorMessage message={mutation.error}/><Buttons busy={mutation.busy} onClose={()=>setOpen(false)} submitLabel="确认转移"/>
 </form></Modal>}</>;
}
