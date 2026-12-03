import {useEffect,useState,type FormEvent} from 'react';
import {request,type User} from '../lib/api';
import {PageHeading,Panel,ErrorMessage} from '../components/ui';

type AiSettings={
 base_url:string;
 model:string;
 api_key_configured:boolean;
 timeout_seconds:number;
 assistant_rate_limit_per_minute:number;
 quality_max_calls_per_job:number;
};

export default function AdminUsers({currentUserId}:{currentUserId:string}){
 const [users,setUsers]=useState<User[]>([]),[search,setSearch]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[savingUser,setSavingUser]=useState('');
 const [ai,setAi]=useState<AiSettings|null>(null),[apiKey,setApiKey]=useState(''),[clearApiKey,setClearApiKey]=useState(false),[savingAi,setSavingAi]=useState(false);
 async function load(){
  try{
   const [userData,aiData]=await Promise.all([request('/admin/users'),request<AiSettings>('/admin/ai-settings')]);
   setUsers(userData.items);setAi(aiData);
  }catch(e){setError((e as Error).message);}
 }
 useEffect(()=>{void load();},[]);
 async function change(user:User,role:string){
  setError('');setNotice('');setSavingUser(user.id);
  try{
   await request('/admin/users','POST',{user_id:user.id,role});
   setUsers(current=>current.map(item=>item.id===user.id?{...item,platform_role:role}:item));
   setNotice(`${user.display_name} 的角色已更新。`);
  }catch(e){setError((e as Error).message);}finally{setSavingUser('');}
 }
 async function saveAi(e:FormEvent){
  e.preventDefault();if(!ai)return;
  setSavingAi(true);setError('');setNotice('');
  try{
   const value=await request<AiSettings>('/admin/ai-settings','PATCH',{
    base_url:ai.base_url,
    model:ai.model,
    ...(apiKey?{api_key:apiKey}:{}),
    clear_api_key:clearApiKey,
    timeout_seconds:ai.timeout_seconds,
    assistant_rate_limit_per_minute:ai.assistant_rate_limit_per_minute,
    quality_max_calls_per_job:ai.quality_max_calls_per_job
   });
   setAi(value);setApiKey('');setClearApiKey(false);setNotice('AI 服务配置已保存。');
  }catch(e){setError((e as Error).message);}finally{setSavingAi(false);}
 }
 return <><PageHeading eyebrow="ADMINISTRATION" title="系统管理" description="管理机构账号的系统角色和服务器端 AI 服务配置。"/><ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}
 {ai&&<Panel title="AI 服务"><form onSubmit={saveAi}>
  <div className="form-grid">
   <label>兼容接口地址<input type="url" placeholder="https://provider.example/v1" value={ai.base_url} onChange={e=>setAi({...ai,base_url:e.target.value})}/></label>
   <label>模型名称<input maxLength={200} placeholder="model-name" value={ai.model} onChange={e=>setAi({...ai,model:e.target.value})}/></label>
   <label>API 密钥<input type="password" autoComplete="new-password" placeholder={ai.api_key_configured?'已配置，留空保持不变':'尚未配置'} value={apiKey} onChange={e=>{setApiKey(e.target.value);if(e.target.value)setClearApiKey(false);}}/></label>
   <label>请求超时（秒）<input type="number" min={1} max={600} value={ai.timeout_seconds} onChange={e=>setAi({...ai,timeout_seconds:Number(e.target.value)})}/></label>
   <label>每名学生每分钟助教问题数<input type="number" min={1} max={120} value={ai.assistant_rate_limit_per_minute} onChange={e=>setAi({...ai,assistant_rate_limit_per_minute:Number(e.target.value)})}/></label>
   <label>单次代码审阅模型调用上限<input type="number" min={1} max={40} value={ai.quality_max_calls_per_job} onChange={e=>setAi({...ai,quality_max_calls_per_job:Number(e.target.value)})}/></label>
  </div>
  <label className="checkbox"><input type="checkbox" checked={clearApiKey} onChange={e=>{setClearApiKey(e.target.checked);if(e.target.checked)setApiKey('');}}/>清除管理员保存的 API 密钥</label>
  <p className="muted">密钥只保存在服务器端，页面不会读取或显示密钥内容。留空时保留现有密钥。未设置的模型参数继续使用部署配置。</p>
  <button type="submit" disabled={savingAi}>{savingAi?'正在保存…':'保存 AI 配置'}</button>
 </form></Panel>}
 <Panel title="用户与角色"><label>查找用户<input placeholder="输入姓名或机构账号" value={search} onChange={e=>setSearch(e.target.value)}/></label><div className="table-scroll"><table><thead><tr><th>姓名</th><th>机构账号</th><th>系统角色</th></tr></thead><tbody>{users.filter(user=>(user.username+' '+user.display_name).toLowerCase().includes(search.toLowerCase())).map(user=><tr key={user.id}><td>{user.display_name}</td><td>{user.username}</td><td><select aria-label={`${user.display_name}的角色`} disabled={user.id===currentUserId||savingUser===user.id} value={user.platform_role} onChange={e=>void change(user,e.target.value)}><option value="student">学生</option><option value="teacher">教师</option><option value="admin">管理员</option></select>{user.id===currentUserId&&<small>当前管理员</small>}</td></tr>)}</tbody></table></div></Panel></>;
}
