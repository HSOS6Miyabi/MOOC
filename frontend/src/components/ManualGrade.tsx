import {useEffect,useState} from 'react';
import {request} from '../lib/api';
import {ErrorMessage} from './ui';

export default function ManualGrade({attemptId,questionId,points,grade,onSaved}:{attemptId:string;questionId:string;points:number;grade:any;onSaved:()=>Promise<void>}){
 const remoteScore=String(grade?.score??0),remoteComment=String(grade?.comment||'');
 const [score,setScore]=useState(remoteScore),[comment,setComment]=useState(remoteComment),[dirty,setDirty]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{setScore(remoteScore);setComment(remoteComment);setDirty(false);},[attemptId,questionId]);
 useEffect(()=>{if(!dirty){setScore(remoteScore);setComment(remoteComment);}},[remoteScore,remoteComment,dirty]);
 return <form className="form-grid manual-grade" onSubmit={async event=>{
  event.preventDefault();
  const value=Number(score);
  if(!Number.isFinite(value)||value<0||value>points){setError('评分超出题目分值。');return;}
  setBusy(true);setError('');
  try{
   await request(`/attempts/${attemptId}/grade`,'POST',{grades:{[questionId]:{score:value,comment}}});
   await onSaved();
   setDirty(false);
  }catch(error){setError((error as Error).message);}finally{setBusy(false);}
 }}>
 <label>评分<input name="score" type="number" required min={0} max={points} step="any" value={score} disabled={busy} onChange={event=>{setScore(event.target.value);setDirty(true);}}/></label>
 <label>评语<textarea name="comment" value={comment} disabled={busy} onChange={event=>{setComment(event.target.value);setDirty(true);}}/></label>
 <div className="actions"><ErrorMessage message={error}/><button type="submit" disabled={busy}>{busy?'正在保存…':'保存本题评分'}</button></div>
 </form>;
}
