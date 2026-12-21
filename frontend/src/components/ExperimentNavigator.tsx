import {useEffect,useRef,useState} from 'react';
import './experiment-navigator.css';
export function groupQuestions(qs:{type:string}[]){
 const groups:number[][]=[];let small:number[]=[];
 qs.forEach((q,i)=>{if(q.type==='java'||q.type==='open'){if(small.length){groups.push(small);small=[];}groups.push([i]);}else{small.push(i);if(small.length===10){groups.push(small);small=[]}}});
 if(small.length)groups.push(small);
 return groups;
}
export function isAnswered(q:any,v:any){
 if(q.type==='java')return Array.isArray(v?.files)&&v.files.some((f:any)=>typeof f?.content==='string'&&f.content.trim());
 if(Array.isArray(v))return v.length>0;
 return typeof v==='string'?!!v.trim():v!=null;
}
export function ExperimentNavigator({questions,answers,active,select}:{questions:any[];answers:any;active:number;select:(i:number)=>void}){
 const [open,setOpen]=useState(false);const dlg=useRef<HTMLDialogElement>(null),trigger=useRef<HTMLButtonElement>(null);
 const groups=groupQuestions(questions), current=groups.find(g=>g.includes(active))??[];
 const range=(g:number[])=>g.length>1?(g[0]+1)+'–'+(g[g.length-1]+1):String((g[0]??0)+1);
 const count=questions.filter(q=>isAnswered(q,answers[q.id])).length;
 useEffect(()=>{const d=dlg.current;if(open&&!d?.open)d?.showModal();if(!open&&d?.open)d.close();},[open]);
 function closeNavigation(){
  setOpen(false);
  const button=trigger.current,dialog=dlg.current,focused=document.activeElement;
  // Native dialog close already restores focus before the queued close event.
  // Do not pull focus back if the user has since moved to another ordinary lab control.
  if(!button?.isConnected||button.disabled||focused===button)return;
  if(!focused||!focused.isConnected||focused===document.body||focused===document.documentElement||dialog?.contains(focused))button.focus({preventScroll:true});
 }
 const tiles=questions.map((q,i)=><button type="button" key={q.id} aria-current={active===i?'step':undefined} aria-label={`第 ${i+1} 题，${isAnswered(q,answers[q.id])?'已答':'未答'}`} data-filled={!!isAnswered(q,answers[q.id])} onClick={()=>{setOpen(false);select(i)}}>{i+1}<span aria-hidden>{isAnswered(q,answers[q.id])?'✓':'·'}</span></button>);
 return <nav aria-label="实验题号导航" className="lab-question-nav">
  <div className="lab-desktop-nav"><strong>题号</strong>{current.length>1&&<small data-current-question-range>当前第 {range(current)} 题</small>}<p>已答 {count} / {questions.length}</p><div className="lab-tiles">{tiles}</div></div>
  <button type="button" ref={trigger} className="lab-mobile-nav" aria-haspopup="dialog" onClick={()=>setOpen(true)}>第 {active+1} 题{current.length>1?'（'+range(current)+'）':''} · 已答 {count}/{questions.length}　切换题目</button>
  <dialog ref={dlg} onClose={closeNavigation} onClick={e=>{if(e.target===dlg.current)setOpen(false)}} aria-label="选择实验题目"><div className="lab-sheet"><header><strong>选择题目</strong><button type="button" onClick={()=>setOpen(false)}>关闭</button></header>{groups.map(g=><section key={g[0]}><small>第 {range(g)} 题</small><div className="lab-tiles">{g.map(n=>tiles[n])}</div></section>)}</div></dialog>
 </nav>
}
