import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import './settings-notice.css';

/** Keeps the inline announcement and shows a temporary visual copy if it is beyond the viewport. */
export default function SettingsNotice({message}:{message:string}){
 const anchor=useRef<HTMLParagraphElement>(null);
 const [visible,setVisible]=useState(false);
 useEffect(()=>{
  const node=anchor.current;
  setVisible(false);
  if(!message||!node)return;
  let expired=false;
  const observer=new IntersectionObserver(([entry])=>{
   if(!expired)setVisible(entry.intersectionRatio<0.98);
  },{threshold:[0,0.98]});
  observer.observe(node);
  const timer=window.setTimeout(()=>{expired=true;setVisible(false);observer.disconnect();},8000);
  return()=>{observer.disconnect();window.clearTimeout(timer);};
 },[message]);
 return message?<><p ref={anchor} role="status" className="notice">{message}</p>{visible&&createPortal(
  <p className="settings-notice-viewport" aria-hidden="true">{message}</p>,document.body
 )}</>:null;
}
