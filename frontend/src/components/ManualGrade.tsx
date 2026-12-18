import PlainTextArea from "./PlainTextArea";
import {useEffect,useRef,useState} from 'react';
import {request} from '../lib/api';
import {ErrorMessage} from './ui';

export default function ManualGrade({attemptId,questionId,points,grade,onSaved,onPendingChange}:{attemptId:string;questionId:string;points:number;grade:any;onSaved:()=>Promise<void>;onPendingChange:(questionId:string,dirty:boolean,busy:boolean)=>void}){
 const remoteScore=String(grade?.score??0),remoteComment=String(grade?.comment||'');
 const [score,setScore]=useState(remoteScore),[comment,setComment]=useState(remoteComment),[dirty,setDirty]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[refreshPending,setRefreshPending]=useState(false);
 useEffect(()=>{setScore(remoteScore);setComment(remoteComment);setDirty(false);setRefreshPending(false);setError('');},[attemptId,questionId]);
 useEffect(()=>{if(!dirty&&!refreshPending){setScore(remoteScore);setComment(remoteComment);}},[remoteScore,remoteComment,dirty,refreshPending]);
 const saving=useRef(false);
 const changed=dirty&&(score!==remoteScore||comment!==remoteComment);
 useEffect(()=>{onPendingChange(questionId,changed,busy);return()=>onPendingChange(questionId,false,false);},[questionId,changed,busy,onPendingChange]);
 async function refresh(){
  try{await onSaved();setRefreshPending(false);}
  catch(error){setError('评分已保存，但未能刷新评分结果：'+(error as Error).message);}
 }
 async function retryRefresh(){
  if(saving.current||!refreshPending)return;
  saving.current=true;setBusy(true);setError('');
  try{await refresh();}finally{saving.current=false;setBusy(false);}
 }
 return <form className="form-grid manual-grade" onSubmit={async event=>{
  event.preventDefault();
  if(saving.current||refreshPending)return;
  const value=Number(score);
  if(!score.trim()||!Number.isFinite(value)||value<0||value>points){setError('评分超出题目分值。');return;}
  saving.current=true;setBusy(true);setError('');
  try{
   await request(`/attempts/${attemptId}/grade`,'POST',{grades:{[questionId]:{score:value,comment}}});
   setScore(String(value));setRefreshPending(true);setDirty(false);
   await refresh();
  }catch(error){setError((error as Error).message);}finally{saving.current=false;setBusy(false);}
 }}>
 <label>评分<input name="score" type="number" required min={0} max={points} step="any" value={score} disabled={busy||refreshPending} onChange={event=>{setScore(event.target.value);setDirty(true);}}/></label>
 <PlainTextArea label="评语" name="comment" value={comment} disabled={busy||refreshPending} onChange={event=>{setComment(event.target.value);setDirty(true);}}/>
 <div className="actions"><ErrorMessage message={error}/>{refreshPending&&busy&&<span className="muted" role="status">评分已保存，正在刷新结果…</span>}{refreshPending?<button type="button" className="secondary" disabled={busy} onClick={()=>void retryRefresh()}>重新读取评分</button>:<button type="submit" disabled={busy}>{busy?'正在保存…':'保存本题评分'}</button>}</div>
 </form>;
}
