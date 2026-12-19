import {useEffect,useId,useLayoutEffect,useRef,useState,useSyncExternalStore} from 'react';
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
 const dialog=top?.node.closest('dialog[open]');
 const noticeRef=useRef<HTMLDivElement>(null);
 useLayoutEffect(()=>{
  const notice=noticeRef.current;
  const workspace=dialog?null:top?.node.closest<HTMLElement>('main.workspace');
  const bar=workspace?.querySelector<HTMLElement>('.course-author-save');
  if(!notice||!workspace||!bar)return;
  let frame=0;
  const clear=()=>{notice.style.removeProperty('bottom');notice.style.removeProperty('max-height');};
  const position=()=>{
   frame=0;
   const {top,bottom,height}=bar.getBoundingClientRect(),viewport=window.innerHeight;
   if(!bar.isConnected||!height||bottom<=0||top>=viewport){clear();return;}
   const gap=10,above=Math.floor(top-gap),below=Math.floor(viewport-bottom-gap);
   // Keep the entire notice, including its two buttons, out of the sticky action bar.
   // Keep the larger side when a short form leaves more room below the bar.
   const placeAbove=above>=below;
   if(placeAbove)notice.style.bottom=Math.ceil(viewport-above)+'px';
   else notice.style.removeProperty('bottom');
   const side=placeAbove?'top':'bottom',space=Math.max(0,placeAbove?above:below);
   notice.style.maxHeight='min(38dvh,max(0px,calc('+space+'px - max(12px,env(safe-area-inset-'+side+')))))';
  };
  const schedule=()=>{if(!frame)frame=requestAnimationFrame(position);};
  const observer=new ResizeObserver(schedule);
  observer.observe(bar);
  // Ask AI can move the bar without changing its size or the scroll position.
  // Observe only this workspace's widget classes and direct mount points.
  const aiChanges=new MutationObserver(records=>{
   const replaced=records.some(record=>record.type==='childList'&&
    [...record.addedNodes,...record.removedNodes].some(node=>node instanceof Element&&
     (node.matches('.ai-widget')||!!node.querySelector('.ai-widget'))));
   if(replaced)observeAi();
   if(replaced||records.some(record=>record.type==='attributes'))schedule();
  });
  const observeAi=()=>{
   aiChanges.disconnect();
   aiChanges.observe(workspace,{childList:true});
   for(const widget of workspace.querySelectorAll<HTMLElement>('.ai-widget')){
    const parent=widget.parentElement;
    if(parent&&parent!==workspace)aiChanges.observe(parent,{childList:true});
    aiChanges.observe(widget,{attributes:true,attributeFilter:['class']});
   }
  };
  observeAi();
  window.addEventListener('scroll',schedule,{capture:true,passive:true});
  window.addEventListener('resize',schedule);
  position();
  return ()=>{observer.disconnect();aiChanges.disconnect();window.removeEventListener('scroll',schedule,true);window.removeEventListener('resize',schedule);if(frame)cancelAnimationFrame(frame);clear();};
 },[dialog,top]);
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
 const dest=dialog||document.body;
 return createPortal(<div ref={noticeRef} role="region" className="viewport-error" aria-label="操作错误"><strong>操作未完成</strong><p>{top.message}</p><div><button type="button" onClick={()=>{top.node.scrollIntoView({block:'center'});top.node.focus({preventScroll:true});}}>定位错误</button><button type="button" onClick={()=>hide(prev=>[...prev,top])}>收起提示</button></div></div>,dest);
}
