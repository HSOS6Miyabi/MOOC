import {useEffect,useState} from 'react';
import {request} from '../lib/api';
import {ErrorMessage} from './ui';
export default function JudgeTaskStatus({id,onChange}:{id:string;onChange:()=>void}){
 const [job,setJob]=useState<any>(null),[error,setError]=useState('');
 useEffect(()=>{let disposed=false;const load=()=>void request(`/jobs/${id}`).then(value=>{if(!disposed)setJob(value);}).catch(e=>{if(!disposed)setError(e.message);});load();const timer=setInterval(load,4000);return()=>{disposed=true;clearInterval(timer);};},[id]);
 return <div className="judge-task"><ErrorMessage message={error}/>{job&&<><p>自动判题：{({queued:'排队中',running:'执行中',completed:'已完成',failed:'执行失败',cancelled:'已取消'} as any)[job.status]}</p>{job.error&&<p className="muted">{job.error}</p>}<div className="actions">{['failed','cancelled'].includes(job.status)&&<button className="secondary" onClick={async()=>{try{await request(`/jobs/${id}/retry`,'POST',{});setJob({...job,status:'queued'});}catch(e){setError((e as Error).message);}}}>重试判题</button>}{['queued','running'].includes(job.status)&&<button className="secondary" onClick={async()=>{try{await request(`/jobs/${id}/cancel`,'POST',{});setJob({...job,status:'cancelled'});}catch(e){setError((e as Error).message);}}}>取消判题任务</button>}<button className="text-button" onClick={onChange}>刷新评分结果</button></div></>}</div>;
}
