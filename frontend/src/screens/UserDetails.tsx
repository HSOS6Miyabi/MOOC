import {UserIdentity} from '../components/UserAvatar';
import {useEffect,useState} from 'react';
import {request,type ApiRequestPath} from '../lib/api';
import {PageHeading,Panel,Empty,ErrorMessage} from '../components/ui';

type Details={profile:{id:string;username:string;display_name:string;avatar_asset_id?:string|null;department:string;email:string;student_no:string;platform_role:string;enabled:boolean;created_at:string};classes:{id:string;name:string;role:string;status:string;owner:boolean;archived:boolean}[];counts:Record<string,number>};
const roles:Record<string,string>={admin:'管理员',teacher:'教师',student:'学生'};
const statuses:Record<string,string>={active:'已加入',pending:'待审核',removed:'已移除',rejected:'已拒绝'};
const metrics:Record<string,string>={sessions:'有效会话',collections:'自有课程与资料',attempts:'已提交考核',learning_items:'已完成学习项目',assistant_questions:'助教提问',ai_requests:'AI 请求次数',ai_tokens:'已知 Token 用量',ai_unknown_tokens:'Token 用量未知的请求',unread:'未读消息'};
export default function UserDetails({userId,onBack,onOpenClass}:{userId:string;onBack:()=>void;onOpenClass:(id:string,tab?:string)=>void}){
 const [data,setData]=useState<Details|null>(null),[error,setError]=useState('');
 useEffect(()=>{const c=new AbortController();setData(null);setError('');void request<Details>(('/admin/users/'+userId+'/details') as ApiRequestPath,'GET',undefined,c.signal).then(v=>{if(!c.signal.aborted)setData(v);}).catch(e=>{if(!c.signal.aborted)setError(e.message);});return()=>c.abort();},[userId]);
 const p=data?.profile;
 return <><PageHeading title={p?.display_name||'用户详情'} description={p?.username}><button className="secondary" onClick={onBack}>返回用户列表</button></PageHeading><ErrorMessage message={error}/>{p&&data?<><Panel title="基本资料"><div className="profile-summary"><UserIdentity name={p.display_name} username={p.username} assetId={p.avatar_asset_id} size={72}/></div><dl className="management-description">{Object.entries({'系统角色':roles[p.platform_role]||p.platform_role,'账号状态':p.enabled?'已启用':'已停用','院系':p.department,'学号':p.student_no,'电子邮件':p.email,'创建时间':new Date(p.created_at).toLocaleString(),'用户编号':p.id}).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v||'—'}</dd></div>)}</dl></Panel><Panel title="使用情况"><div className="workspace-metrics">{Object.entries(metrics).map(([k,label])=><div key={k}><small>{label}</small><strong>{Number(data.counts[k]||0).toLocaleString()}</strong></div>)}</div></Panel><Panel title="教学关系">{!data.classes.length?<Empty>尚未加入教学班。</Empty>:<div className="table-scroll"><table><thead><tr><th>教学班</th><th>教学角色</th><th>成员状态</th><th>教学班状态</th><th>操作</th></tr></thead><tbody>{data.classes.map(c=><tr key={c.id}><td>{c.name}</td><td>{c.owner?'负责人':roles[c.role]||c.role}</td><td>{statuses[c.status]||c.status}</td><td>{c.archived?'已归档':'教学进行中'}</td><td><button className="text-button" onClick={()=>onOpenClass(c.id)}>查看教学班</button></td></tr>)}</tbody></table></div>}</Panel></>:!error&&<p className="muted">正在加载用户详情…</p>}</>;
}
