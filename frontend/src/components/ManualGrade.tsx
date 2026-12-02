import {useState} from 'react';
import {request} from '../lib/api';
import {ErrorMessage} from './ui';
export default function ManualGrade({attemptId,questionId,points,grade,onSaved}:{attemptId:string;questionId:string;points:number;grade:any;onSaved:()=>Promise<void>}){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 return <form className="form-grid" onSubmit={async event=>{
  event.preventDefault();const values=new FormData(event.currentTarget);
  const score=Number(values.get('score')),comment=String(values.get('comment')||'');
  if(!Number.isFinite(score)||score<0||score>points){setError('评分超出题目分值。');return;}
  setBusy(true);setError('');
  try{await request(`/attempts/${attemptId}/grade`,'POST',{grades:{[questionId]:{score,comment}}});await onSaved();}
  catch(error){setError((error as Error).message);}finally{setBusy(false);}
 }}>
 <label>评分<input name="score" type="number" required min={0} max={points} step="any" defaultValue={grade?.score??0} disabled={busy}/></label>
 <label>评语<textarea name="comment" defaultValue={grade?.comment||''} disabled={busy}/></label>
 <ErrorMessage message={error}/><button type="submit" disabled={busy}>{busy?'正在保存…':'保存本题评分'}</button>
 </form>;
}
