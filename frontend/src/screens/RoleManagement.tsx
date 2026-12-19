import './admin-settings-layouts.css';
import {usePersistentPageSize} from '../lib/usePersistentPageSize';
import {PageSizeSelect} from '../components/AdminTableTools';
import {UserIdentity} from '../components/UserAvatar';
import {useEffect,useState} from 'react';
import {request} from '../lib/api';
import {Panel,ErrorMessage,Empty} from '../components/ui';
import Modal from '../components/Modal';
type Permission={code:string;label:string;scope_kind:string};
type Role={id?:string;name:string;description:string;permissions:string[]};
type Assignment={id:string;username:string;display_name:string;avatar_asset_id?:string|null;role_id:string;role_name:string;scope_kind:string;scope_name:string};
type Catalog={roles:Role[];permissions:Permission[];assignments:Assignment[]};
type Entry={id:string;name:string;parent_id?:string|null};
type Account={id:string;username:string;display_name:string;department?:string;student_no?:string;platform_role:string;enabled:boolean};
const blank=():Role=>({name:'',description:'',permissions:[]});
const scopes:Record<string,string>={global:'全校',organization:'组织机构及下级机构',class:'教学班',user:'用户'};
export default function RoleManagement({onBusyChange=()=>{},onDirtyChange=()=>{}}:{onBusyChange?:(busy:boolean)=>void;onDirtyChange?:(dirty:boolean)=>void}){
 const [editorOpen,setEditorOpen]=useState(false),[editorOriginal,setEditorOriginal]=useState('');
 const [data,setData]=useState<Catalog>({roles:[],permissions:[],assignments:[]}),[draft,setDraft]=useState<Role>(blank),[orgs,setOrgs]=useState<Entry[]>([]),[classes,setClasses]=useState<Entry[]>([]),[search,setSearch]=useState(''),[classSearch,setClassSearch]=useState(''),[username,setUsername]=useState(''),[role,setRole]=useState(''),[scope,setScope]=useState('organization'),[target,setTarget]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [assignmentPageSize,setAssignmentPageSize]=usePersistentPageSize('role-assignments',20);
 const [accounts,setAccounts]=useState<Account[]>([]),[accountLoading,setAccountLoading]=useState(false),[accountError,setAccountError]=useState(''),[assignmentSearch,setAssignmentSearch]=useState(''),[assignmentRole,setAssignmentRole]=useState(''),[assignmentScope,setAssignmentScope]=useState(''),[assignmentPage,setAssignmentPage]=useState(1);
 const accountMatches=accounts.filter(a=>a.enabled!==false&&a.platform_role!=='admin');
 useEffect(()=>{
  const query=username.trim();
  setAccounts([]);setAccountError('');setAccountLoading(false);
  if(!query)return;
  const controller=new AbortController();setAccountLoading(true);
  const timer=window.setTimeout(()=>{
   void request<{items:Account[]}>(`/admin/directory?page_size=20&search=${encodeURIComponent(query)}`,'GET',undefined,controller.signal).then(v=>{if(!controller.signal.aborted)setAccounts(v.items);}).catch(e=>{if(!controller.signal.aborted)setAccountError(e.message);}).finally(()=>{if(!controller.signal.aborted)setAccountLoading(false);});
  },200);
  return()=>{window.clearTimeout(timer);controller.abort();};
 },[username]);
 async function load(){const value=await request<Catalog>('/admin/roles');setData(value);}
 useEffect(()=>{void Promise.all([load(),request<{organizations:Entry[]}>('/academic-catalog').then(v=>setOrgs(v.organizations))]).catch(e=>setError(e.message));},[]);
 useEffect(()=>{const controller=new AbortController();void request<{items:Entry[]}>(`/admin/classrooms?page_size=100&search=${encodeURIComponent(classSearch)}`,'GET',undefined,controller.signal).then(v=>setClasses(v.items)).catch(e=>{if(!controller.signal.aborted)setError(e.message);});return()=>controller.abort();},[classSearch]);
 async function mutate(operation:()=>Promise<unknown>,message:string){if(busy)return;setBusy(true);setError('');setNotice('');try{await operation();await load();setNotice(message);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 function orgName(o:Entry){const names=[o.name];let parent=o.parent_id;for(let i=0;i<20&&parent;i++){const p=orgs.find(x=>x.id===parent);if(!p)break;names.unshift(p.name);parent=p.parent_id;}return names.join(' / ');}
 const activeRole=data.roles.find(r=>r.id===role);
 const rolePermissions=data.permissions.filter(p=>activeRole?.permissions.includes(p.code));
 const eligiblePermissions=rolePermissions.filter(p=>scope==='global'||scope==='organization'&&p.scope_kind!=='global'||scope==='class'&&(p.scope_kind==='class'||p.code==='directory.read'));
 const canAssign=!!activeRole&&eligiblePermissions.length>0&&!!username.trim()&&(scope==='global'||!!target)&&!busy;
 const assignmentQuery=assignmentSearch.trim().toLowerCase();
 const filteredAssignments=data.assignments.filter(a=>(!assignmentRole||a.role_id===assignmentRole)&&(!assignmentScope||a.scope_kind===assignmentScope)&&(!assignmentQuery||[a.username,a.display_name,a.role_name,a.scope_name].some(v=>(v||'').toLowerCase().includes(assignmentQuery))));
 const pageCount=Math.max(1,Math.ceil(filteredAssignments.length/assignmentPageSize)),page=Math.min(assignmentPage,pageCount);
 const shownAssignments=filteredAssignments.slice((page-1)*assignmentPageSize,page*assignmentPageSize);
 const dirty=editorOpen&&editorOriginal!==JSON.stringify(draft)||!!username.trim();
 useEffect(()=>{onBusyChange(busy);return()=>onBusyChange(false);},[busy,onBusyChange]);
 useEffect(()=>{onDirtyChange(dirty);return()=>onDirtyChange(false);},[dirty,onDirtyChange]);
 function editRole(value:Role){const next={...value,permissions:[...value.permissions]};setDraft(next);setEditorOriginal(JSON.stringify(next));setSearch('');setError('');setEditorOpen(true);}
 function closeEditor(){if(!busy&&(!dirty||window.confirm('放弃尚未保存的角色修改？'))){setEditorOpen(false);setError('');}}

 return <><ErrorMessage message={error}/>{notice&&<p role="status" className="notice">{notice}</p>}<Panel title="自定义角色"><p className="muted">角色定义可执行的业务操作，每次授权独立指定管理范围。角色权限修改后，所有对应授权立即采用新的权限。</p><div className="table-scroll admin-records"><table className="responsive-record-table"><thead><tr><th>角色名称</th><th>权限数</th><th>授权数</th><th>操作</th></tr></thead><tbody>{data.roles.map(r=><tr key={r.id}><td data-label="角色名称"><strong>{r.name}</strong><small>{r.description}</small></td><td data-label="权限数">{r.permissions.length}</td><td data-label="授权数">{data.assignments.filter(a=>a.role_id===r.id).length}</td><td data-label="操作"><div className="row-actions"><button className="text-button" disabled={busy} onClick={()=>editRole(r)}>编辑</button><button className="text-button" disabled={busy} onClick={()=>{if(window.confirm('删除角色及其全部授权？'))void mutate(()=>request(`/admin/roles/${r.id}`,'DELETE'),'角色已删除。');}}>删除</button></div></td></tr>)}</tbody></table></div><button className="secondary" disabled={busy} onClick={()=>editRole(blank())}>新建角色</button></Panel>{editorOpen&&<Modal title={draft.id?'编辑角色':'新建角色'} onDismiss={closeEditor} className="role-editor-modal">
   <form className="role-editor-form" onSubmit={e=>{e.preventDefault();void mutate(async()=>{await request('/admin/roles','POST',draft);setEditorOpen(false);},'角色已保存。');}}>
    <h2>{draft.id?'编辑角色':'新建角色'}</h2>
    <ErrorMessage message={error}/>
    <div className="role-editor-layout">
     <section aria-labelledby="role-editor-info">
      <h3 id="role-editor-info">基本信息</h3>
      <label>角色名称<input required maxLength={100} value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
      <label>角色说明<input maxLength={1000} value={draft.description} onChange={e=>setDraft({...draft,description:e.target.value})}/></label>
     </section>
     <section aria-labelledby="role-editor-permissions">
      <h3 id="role-editor-permissions">权限</h3>
      <label>搜索权限<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="按业务名称或权限标识搜索"/></label>
      {['class','user','global'].map(kind=><fieldset key={kind}><legend>{kind==='global'?'全校业务':kind==='class'?'教学班业务':'用户与组织业务'}</legend><div className="check-grid">{data.permissions.filter(p=>p.scope_kind===kind&&(p.label+' '+p.code).toLowerCase().includes(search.toLowerCase())).map(p=><label key={p.code} className="checkbox"><input type="checkbox" checked={draft.permissions.includes(p.code)} onChange={e=>setDraft({...draft,permissions:e.target.checked?[...draft.permissions,p.code]:draft.permissions.filter(x=>x!==p.code)})}/><span>{p.label}<small className="muted"> {p.code}</small></span></label>)}</div></fieldset>)}
     </section>
    </div>
    <div className="actions role-editor-actions"><span className="muted">已选择 {draft.permissions.length} 项权限</span><button type="button" className="secondary" disabled={busy} onClick={closeEditor}>取消</button><button type="submit" disabled={busy||!draft.permissions.length}>保存角色</button></div>
   </form>
  </Modal>}
 <Panel title="角色授权"><form onSubmit={e=>{e.preventDefault();if(!canAssign)return;void mutate(async()=>{await request('/admin/role-assignments','POST',{username:username.trim(),role_id:role,scope_kind:scope,organization_id:scope==='organization'?target:null,class_id:scope==='class'?target:null});setUsername('');},'授权已保存。');}}><div className="form-grid"><label>用户账号<input aria-label="用户账号" required autoComplete="off" list="role-account-matches" placeholder="输入账号、姓名或学号" value={username} onChange={e=>setUsername(e.target.value)}/><datalist id="role-account-matches">{accountMatches.map(a=><option key={a.id} value={a.username}>{[a.display_name,a.department,a.student_no].filter(Boolean).join(' · ')}</option>)}</datalist>{accountLoading?<small role="status">正在查找用户…</small>:accountError?<small>{accountError}</small>:username.trim()&&!accountMatches.length?<small className="muted">没有匹配的可授权用户，请核对账号。</small>:accountMatches.some(a=>a.username===username)?<small className="muted">{accountMatches.find(a=>a.username===username)?.display_name} · {accountMatches.find(a=>a.username===username)?.department||'未设置院系'}</small>:<small className="muted">从候选账号中选择用户，或输入完整账号。</small>}</label><label>角色<select aria-label="角色" required value={role} onChange={e=>setRole(e.target.value)}><option value="">请选择</option>{data.roles.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label><label>管理范围<select aria-label="管理范围" value={scope} onChange={e=>{setScope(e.target.value);setTarget('');}}>{['organization','class','global'].map(s=><option key={s} value={s}>{scopes[s]}</option>)}</select></label>{scope==='organization'&&<label>组织机构<select aria-label="组织机构" required value={target} onChange={e=>setTarget(e.target.value)}><option value="">请选择</option>{orgs.map(o=><option value={o.id} key={o.id}>{orgName(o)}</option>)}</select></label>}{scope==='class'&&<><label>搜索教学班<input value={classSearch} onChange={e=>{setClassSearch(e.target.value);setTarget('');}}/></label><label>教学班<select aria-label="教学班" required value={target} onChange={e=>setTarget(e.target.value)}><option value="">请选择</option>{classes.map(c=><option value={c.id} key={c.id}>{c.name}</option>)}</select></label></>}</div>{activeRole&&<p className="muted" role="status">{eligiblePermissions.length===0?'此角色在所选范围内没有可用权限，请选择其他角色或管理范围。':`所选范围内生效的权限：${eligiblePermissions.length} / ${rolePermissions.length} 项。`}</p>}<button disabled={!canAssign}>确认授权</button></form><div className="form-grid"><label>搜索授权记录<input value={assignmentSearch} onChange={e=>{setAssignmentSearch(e.target.value);setAssignmentPage(1);}} placeholder="姓名、账号、角色或管理范围"/></label><label>筛选角色<select aria-label="筛选角色" value={assignmentRole} onChange={e=>{setAssignmentRole(e.target.value);setAssignmentPage(1);}}><option value="">全部角色</option>{data.roles.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label><label>筛选范围<select aria-label="筛选范围" value={assignmentScope} onChange={e=>{setAssignmentScope(e.target.value);setAssignmentPage(1);}}><option value="">全部范围</option>{['global','organization','class'].map(k=><option key={k} value={k}>{scopes[k]}</option>)}</select></label></div><div className="table-scroll admin-records"><table className="responsive-record-table"><thead><tr><th>用户</th><th>角色</th><th>管理范围</th><th>操作</th></tr></thead><tbody>{shownAssignments.map(a=><tr key={a.id}><td data-label="用户"><UserIdentity name={a.display_name} username={a.username} assetId={a.avatar_asset_id}/></td><td data-label="角色">{a.role_name}</td><td data-label="管理范围">{scopes[a.scope_kind]} · {a.scope_name}</td><td data-label="操作"><button disabled={busy} className="text-button" onClick={()=>{if(window.confirm('撤销该项授权？'))void mutate(()=>request(`/admin/role-assignments/${a.id}`,'DELETE'),'授权已撤销。');}}>撤销</button></td></tr>)}</tbody></table></div>{!filteredAssignments.length&&<Empty>{data.assignments.length?'没有符合条件的授权记录。':'尚未分配角色。'}</Empty>}{filteredAssignments.length>0&&<div className="workspace-pagination" role="navigation" aria-label="授权记录分页"><PageSizeSelect pageSize={assignmentPageSize} onPageSize={size=>{setAssignmentPageSize(size);setAssignmentPage(1);}} disabled={busy}/><button className="secondary" disabled={page<=1} onClick={()=>setAssignmentPage(page-1)}>上一页</button><span>第 {page} / {pageCount} 页 · 共 {filteredAssignments.length} 条授权</span><button className="secondary" disabled={page>=pageCount} onClick={()=>setAssignmentPage(page+1)}>下一页</button></div>}</Panel></>;
}
