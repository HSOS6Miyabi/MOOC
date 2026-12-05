import {useEffect,useRef,type ReactNode} from 'react';
import {createPortal} from 'react-dom';

export default function Modal({title,onDismiss,children,variant='form',className=''}:{title:string;onDismiss:()=>void;children:ReactNode;variant?:'form'|'image';className?:string}){
 const ref=useRef<HTMLDialogElement>(null);
 useEffect(()=>{
  const dialog=ref.current;
  if(!dialog)return;
  dialog.showModal();
  return()=>{if(dialog.open)dialog.close();};
 },[]);
 return createPortal(<dialog ref={ref} aria-label={title} className={['modal',variant==='image'?'image-zoom':'',className].filter(Boolean).join(' ')} onCancel={event=>{event.preventDefault();onDismiss();}} onClick={event=>{if(variant==='image'&&event.target===event.currentTarget)onDismiss();}}>{children}</dialog>,document.body);
}
