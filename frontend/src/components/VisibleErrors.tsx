import {useEffect,useId,useRef,useState,useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import './form-feedback.css';
type Item={id:string;node:HTMLElement;message:string};
let items:Item[]=[];
const listeners=new Set<()=>void>();
function set(id:string,item?:Item){const next=items.filter(v=>v.id!==id);if(item)next.push(item);if(!item&&next.length===items.length)return;items=next;for(const f of listeners)f();}
const subscribe=(f:()=>void)=>{listeners.add(f);return()=>{listeners.delete(f);};};
export function ErrorMessage({message}:{message:string}){
 const id=useId(),ref=useRef<HTMLParagraphElement>(null);
 useEffect(()=>{
  const node=ref.current;if(!node||!message)return;
  const obs=new IntersectionObserver(entries=>{if(!node.isConnected)return;if(entries[0].isIntersecting)set(id);else set(id,{id,node,message});});
  obs.observe(node);return()=>{obs.disconnect();set(id);};
 },[message,id]);
 return message?<p ref={ref} className="error" role="alert" tabIndex={-1}>{message}</p>:null;
}
export function ViewportErrors(){
 const list=useSyncExternalStore(subscribe,()=>items);
 const [dismissed,hide]=useState<Item[]>([]);const top=list.filter(v=>!dismissed.includes(v)&&v.node.isConnected).at(-1);
 useEffect(()=>{hide(prev=>prev.filter(v=>list.includes(v)));},[list]);
 useEffect(()=>{
  let seq=0;const hints=new WeakMap<HTMLElement,HTMLElement>();
  function clear(target:HTMLElement){const hint=hints.get(target);if(!hint)return;const ids=(target.getAttribute('aria-describedby')||'').split(/\s+/).filter(s=>s&&s!==hint.id);if(ids.length)target.setAttribute('aria-describedby',ids.join(' '));else target.removeAttribute('aria-describedby');target.removeAttribute('aria-invalid');hint.remove();hints.delete(target);}
  function invalid(e:Event){
   const target=e.target;if(!(target instanceof HTMLInputElement||target instanceof HTMLSelectElement||target instanceof HTMLTextAreaElement)||!target.form)return;
   // Reopen hidden settings before native focusing and put the explanation next to the field.
   for(let el:HTMLElement|null=target;el;el=el.parentElement)if(el instanceof HTMLDetailsElement)el.open=true;
   let hint=hints.get(target);if(!hint){hint=document.createElement('small');hint.className='field-error';hint.id='sc-field-error-'+(++seq);target.insertAdjacentElement('afterend',hint);hints.set(target,hint);
    target.setAttribute('aria-describedby',[target.getAttribute('aria-describedby'),hint.id].filter(Boolean).join(' '));}
   target.setAttribute('aria-invalid','true');hint.textContent=target.validity.valueMissing?'此项必填。':target.validationMessage;
  }
  function changed(e:Event){const t=e.target;if((t instanceof HTMLInputElement||t instanceof HTMLSelectElement||t instanceof HTMLTextAreaElement)&&t.validity.valid)clear(t);}
  document.addEventListener('invalid',invalid,true);document.addEventListener('input',changed,true);document.addEventListener('change',changed,true);
  return()=>{document.removeEventListener('invalid',invalid,true);document.removeEventListener('input',changed,true);document.removeEventListener('change',changed,true);};
 },[]);
 if(!top)return null;
 // Dialogs occupy the browser top layer. Keep feedback inside the active dialog rather than behind it.
 const dest=top.node.closest('dialog[open]')||document.body;
 return createPortal(<div role="region" className="viewport-error" aria-label="操作错误"><strong>操作未完成</strong><p>{top.message}</p><div><button type="button" onClick={()=>{top.node.scrollIntoView({block:'center'});top.node.focus({preventScroll:true});}}>定位错误</button><button type="button" onClick={()=>hide(prev=>[...prev,top])}>收起提示</button></div></div>,dest);
}
