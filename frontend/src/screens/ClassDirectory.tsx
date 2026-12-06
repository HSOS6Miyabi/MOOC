import CourseTemplates from './CourseTemplates';
import UserAvatar from '../components/UserAvatar';
import {useState} from 'react';
import {ArrowRight,BookOpen,Plus,Search} from 'lucide-react';
import {PageHeading,Empty,Panel} from '../components/ui';
import {roleLabels,type ClassSummary} from '../lib/taskWorkspace';
import type {Branding} from '../lib/branding';
export default function ClassDirectory({branding,classes,teacher,admin=false,currentUserId,onTemplatesChanged,onCreate,onOpen}:{branding:Branding;classes:ClassSummary[];teacher:boolean;admin?:boolean;currentUserId:string;onTemplatesChanged:()=>void;onCreate:()=>void;onOpen:(c:ClassSummary)=>void}){
 const [templatesOpen,setTemplatesOpen]=useState(false);
 const [search,setSearch]=useState(''),[status,setStatus]=useState(''),[role,setRole]=useState('');
 const needle=search.trim().toLocaleLowerCase();
 const filtered=classes.filter(c=>(!needle||(c.name+' '+c.description).toLocaleLowerCase().includes(needle))&&(!status||(status==='archived'?c.archived:!c.archived))&&(!role||c.my_role===role));
 if(templatesOpen&&teacher)return <CourseTemplates classes={classes} admin={admin} userId={currentUserId} onBack={()=>setTemplatesOpen(false)} onChanged={onTemplatesChanged}/>;
 return <><PageHeading eyebrow={branding.home_eyebrow} title={branding.home_title} description={branding.home_description}>{teacher&&<><button type="button" className="secondary" onClick={()=>setTemplatesOpen(true)}>课程模板</button><button onClick={onCreate}><Plus size={18}/>创建教学班</button></>}</PageHeading>
 <div className="summary"><div><strong>{classes.length}</strong><span>{admin?'可管理的教学班':'已加入的教学班'}</span></div><div><strong>{classes.filter(c=>!c.archived).length}</strong><span>正在开展</span></div></div>
 {classes.length>0&&<div className="class-directory-filters"><label>搜索教学班<div className="task-search"><Search size={17}/><input aria-label="搜索教学班" value={search} onChange={e=>setSearch(e.target.value)} placeholder="教学班名称或介绍"/></div></label><label>教学状态<select value={status} onChange={e=>setStatus(e.target.value)}><option value="">全部状态</option><option value="active">教学进行中</option><option value="archived">已归档</option></select></label><label>班级身份<select value={role} onChange={e=>setRole(e.target.value)}><option value="">全部身份</option>{Object.entries(roleLabels).filter(([id])=>classes.some(c=>c.my_role===id)).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label><span role="status" className="muted">共 {filtered.length} 个教学班</span></div>}
 <section className="grid">{filtered.map((c,i)=><button key={c.id} className="class-card" onClick={()=>onOpen(c)}><div className={'cover cover-'+i%3}><BookOpen size={30}/><span>{roleLabels[c.my_role??'']?roleLabels[c.my_role??'']+' · ':''}{c.archived?'已归档':'教学进行中'}</span></div><div className="card-body"><h2>{c.name}</h2><p>{c.description||'开启一段新的学习旅程。'}</p>{c.owner_name&&<span className="user-identity class-owner"><UserAvatar name={c.owner_name} assetId={c.owner_avatar_asset_id} size={30}/><span>负责人 · {c.owner_name}</span></span>}<span className="card-action">进入教学班 <ArrowRight size={16}/></span></div></button>)}</section>
 {classes.length>0&&filtered.length===0&&<Panel><Empty>没有符合筛选条件的教学班。</Empty><button className="secondary" onClick={()=>{setSearch('');setStatus('');setRole('');}}>清除筛选</button></Panel>}
 {classes.length===0&&<section className="empty panel"><BookOpen size={36}/><h2>{teacher?'建立你的第一个教学班':'加入你的教学班'}</h2><p className="muted">{teacher?'为独立的授课计划创建教学空间。':'通过教师提供的入班链接加入教学班。'}</p></section>}</>;
}
