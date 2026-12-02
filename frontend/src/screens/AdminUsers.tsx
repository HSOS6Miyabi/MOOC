import {useEffect,useState} from 'react';
import {request,type User} from '../lib/api';
import {PageHeading,Panel,ErrorMessage} from '../components/ui';

export default function AdminUsers({currentUserId}:{currentUserId:string}){
 const [users,setUsers]=useState<User[]>([]),[search,setSearch]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[changing,setChanging]=useState<Set<string>>(new Set());
 async function load(){try{setUsers((await request('/admin/users')).items);}catch(e){setError((e as Error).message);}}
 useEffect(()=>{void load();},[]);
 async function change(user:User,role:string){
  if(changing.has(user.id))return;
  setError('');setNotice('');setChanging(current=>new Set(current).add(user.id));
  try{await request('/admin/users','POST',{user_id:user.id,role});await load();setNotice(`${user.display_name} 的角色已更新。`);}
  catch(e){setError((e as Error).message);}
  finally{setChanging(current=>{const next=new Set(current);next.delete(user.id);return next;});}
 }
 return <><PageHeading eyebrow="ADMINISTRATION" title="用户与角色" description="管理机构账号的系统角色，教学班中的角色由各班分别管理。"/><ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}<Panel><label>查找用户<input placeholder="输入姓名或机构账号" value={search} onChange={e=>setSearch(e.target.value)}/></label><div className="table-scroll"><table><thead><tr><th>姓名</th><th>机构账号</th><th>系统角色</th></tr></thead><tbody>{users.filter(user=>(user.username+' '+user.display_name).toLowerCase().includes(search.toLowerCase())).map(user=><tr key={user.id}><td>{user.display_name}</td><td>{user.username}</td><td><select aria-label={`${user.display_name}的角色`} disabled={user.id===currentUserId||changing.has(user.id)} value={user.platform_role} onChange={e=>void change(user,e.target.value)}><option value="student">学生</option><option value="teacher">教师</option><option value="admin">管理员</option></select>{user.id===currentUserId&&<small>当前管理员</small>}</td></tr>)}</tbody></table></div></Panel></>;
}
