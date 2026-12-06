import {useEffect,useState} from 'react';
import {request,type ApiRequestPath} from '../lib/api';
import {PageHeading,Panel,ErrorMessage,Tabs,Empty} from '../components/ui';
import Assessments from './Assessments';
import Statistics from './Statistics';
import {ClassAcademicSettings} from '../components/AcademicManagement';
type Info={id:string;name:string;description:string;archived:boolean;organization_id?:string|null;period_id?:string|null;permissions?:string[]};
const tabs=[
 {id:'assessments',label:'考核管理',codes:['class.assessment.read','class.assessment.write']},
 {id:'proctor',label:'监考',codes:['class.exam.monitor']},
 {id:'members',label:'教学班成员',codes:['class.members.read','class.members.write']},
 {id:'statistics',label:'学习统计',codes:['class.statistics.read']},
 {id:'gradebook',label:'成绩册',codes:['class.gradebook.read']},
 {id:'content',label:'课程与资料',codes:['class.content.read']},
 {id:'discussion',label:'讨论',codes:['class.discussion.read']},
 {id:'questions',label:'题库',codes:['class.question.read']},
 {id:'settings',label:'教学班设置',codes:['class.settings.write','class.delete']},
];
export default function DelegatedClassroom({classroom,userId,onBack}:{classroom:Info;userId:string;onBack:()=>void}){
 const [info,setInfo]=useState(classroom),[error,setError]=useState(''),[data,setData]=useState<any>(null),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[refresh,setRefresh]=useState(0),[username,setUsername]=useState(''),[collection,setCollection]=useState('');
 const codes=info.permissions??[],has=(code:string)=>codes.includes(code),available=tabs.filter(t=>t.codes.some(has));
 const [tab,setTab]=useState(available[0]?.id??'overview');
 const path=tab==='proctor'?`/classes/${info.id}/proctoring`:tab==='members'&&has('class.members.read')?`/classes/${info.id}/members`:tab==='gradebook'?`/classes/${info.id}/gradebook`:tab==='content'?(collection?`/collections/${collection}/items?class_id=${info.id}`:`/classes/${info.id}/collections`):tab==='discussion'?`/classes/${info.id}/comments`:tab==='questions'?`/classes/${info.id}/questions`:'';
 async function reloadInfo(){setInfo(await request<Info>(`/classes/${info.id}`));}
 useEffect(()=>{void reloadInfo().catch(e=>setError(e.message));},[info.id]);
 useEffect(()=>{if(!path){setData(null);return;}const controller=new AbortController();setData(null);setError('');void request(path as ApiRequestPath,'GET',undefined,controller.signal).then(setData).catch(e=>{if(!controller.signal.aborted)setError(e.message);});return()=>controller.abort();},[path,refresh]);
 async function mutate(path:ApiRequestPath,method:string,body:unknown,message:string){if(busy)return;setBusy(true);setError('');try{await request(path,method,body);setNotice(message);setRefresh(x=>x+1);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 const rows=Array.isArray(data)?data:data?.items;
 return <><PageHeading eyebrow="CLASSROOM" title={info.name} description="授权管理空间"><button className="secondary" onClick={onBack}>返回教学班列表</button></PageHeading><ErrorMessage message={error}/>{notice&&<p role="status" className="notice">{notice}</p>}{available.length>0?<Tabs wrap value={tab} onChange={v=>{setTab(v);setCollection('');setNotice('');}} tabs={available}/>:<Empty>当前授权仅包含教学班目录或其他业务权限。</Empty>}
 {tab==='assessments'&&<Assessments classId={info.id} manage userId={userId} permissions={codes}/>}
 {tab==='statistics'&&<Statistics classId={info.id} manage={false} onDirtyChange={()=>{}}/>}
 {tab==='settings'&&<>{has('class.settings.write')&&<><Panel title="基本信息"><form onSubmit={e=>{e.preventDefault();void mutate(`/classes/${info.id}/settings`,'PATCH',{name:info.name,description:info.description,archived:info.archived},'教学班设置已保存。');}}><label>名称<input required value={info.name} onChange={e=>setInfo({...info,name:e.target.value})}/></label><label>介绍<textarea value={info.description} onChange={e=>setInfo({...info,description:e.target.value})}/></label><label className="checkbox"><input type="checkbox" checked={info.archived} onChange={e=>setInfo({...info,archived:e.target.checked})}/>归档</label><button disabled={busy}>保存</button></form></Panel><ClassAcademicSettings classroom={info} owner={false} onChange={()=>void reloadInfo()} onBack={onBack}/></>}{has('class.delete')&&<Panel title="删除教学班"><button disabled={busy} onClick={async()=>{if(!window.confirm('确定删除该教学班？'))return;try{await request(`/classes/${info.id}/delete`,'POST',{});onBack();}catch(e){setError((e as Error).message);}}}>删除教学班</button></Panel>}</>}
 {tab==='members'&&<Panel title="教学班成员">{has('class.members.write')&&<form onSubmit={e=>{e.preventDefault();void mutate(`/classes/${info.id}/members`,'POST',{username:username.trim(),role:'student'},'学生成员已保存。');}}><label>学生账号<input required value={username} onChange={e=>setUsername(e.target.value)}/></label><button disabled={busy||!username.trim()}>添加学生</button></form>}{Array.isArray(rows)&&<div className="table-scroll"><table><thead><tr><th>姓名</th><th>账号</th><th>身份</th><th>状态</th></tr></thead><tbody>{rows.map((r:any)=><tr key={r.id??r.user_id}><td>{r.display_name}</td><td>{r.username}</td><td>{r.role==='student'?'学生':'教师'}</td><td>{r.status}</td></tr>)}</tbody></table></div>}</Panel>}
 {tab==='proctor'&&<Panel title="考试监考"><div className="actions"><button className="secondary" onClick={()=>setRefresh(x=>x+1)}>刷新考试状态</button></div><div className="table-scroll"><table><thead><tr><th>考试</th><th>考生</th><th>状态</th><th>异常记录</th><th>最近事件</th>{has('class.exam.reset')&&<th>操作</th>}</tr></thead><tbody>{Array.isArray(rows)&&rows.map((r:any)=><tr key={r.id}><td>{r.title}</td><td>{r.display_name}<small>{r.username}</small></td><td>{r.status==='working'?'作答中':r.status==='submitted'?'已提交':r.status}</td><td>{r.event_count}</td><td>{r.last_event??'—'}</td>{has('class.exam.reset')&&<td><button className="text-button" disabled={busy||r.status!=='working'} onClick={()=>{if(window.confirm('解除该考生的原作答会话？'))void mutate(`/attempts/${r.id}/reset-session`,'POST',{},'作答会话已重置。');}}>重置作答会话</button></td>}</tr>)}</tbody></table></div>{Array.isArray(rows)&&!rows.length&&<Empty>暂无考试作答记录。</Empty>}</Panel>}
 {tab==='content'&&<Panel title={collection?'集合内容':'课程与资料'}>{collection&&<button className="secondary" onClick={()=>setCollection('')}>返回集合</button>}{Array.isArray(rows)&&rows.map((r:any)=><div className="section-actions" key={r.id}><span>{r.title??r.name}</span>{!collection&&<button className="text-button" onClick={()=>setCollection(r.id)}>查看内容</button>}</div>)}</Panel>}
 {['gradebook','discussion','questions'].includes(tab)&&<Panel title={available.find(t=>t.id===tab)?.label}>{data&&<pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(data,null,2)}</pre>}</Panel>}
 {path&&!data&&!error&&<p role="status">正在加载…</p>}</>;
}
