import {useEffect,useRef,type ReactNode} from 'react';
import {createPortal} from 'react-dom';

export default function Modal({title,onDismiss,children,variant='form'}:{title:string;onDismiss:()=>void;children:ReactNode;variant?:'form'|'image'}){
 const ref=useRef<HTMLDialogElement>(null);
 useEffect(()=>{
  const dialog=ref.current;
  if(!dialog)return;
  dialog.showModal();
  return()=>{if(dialog.open)dialog.close();};
 },[]);
 return createPortal(<dialog ref={ref} aria-label={title} className={variant==='image'?'modal image-zoom':'modal'} onCancel={event=>{event.preventDefault();onDismiss();}} onClick={event=>{if(variant==='image'&&event.target===event.currentTarget)onDismiss();}}>{children}</dialog>,document.body);
}
