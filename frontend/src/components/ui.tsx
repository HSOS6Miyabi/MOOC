import {useRef,type ReactNode} from 'react';
import {Card,CardTitle} from './ui/card';
export function PageHeading({eyebrow,title,description,children}:{eyebrow?:string;title:string;description?:string;children?:ReactNode}){return <section className="page-heading"><div>{eyebrow&&<p className="eyebrow">{eyebrow}</p>}<h1>{title}</h1>{description&&<p className="muted">{description}</p>}</div>{children&&<div className="heading-actions">{children}</div>}</section>;}
export function Panel({title,actions,children}:{title?:string;actions?:ReactNode;children:ReactNode}){return <Card className="panel">{title&&(actions?<div className="panel-heading"><CardTitle>{title}</CardTitle><div className="panel-heading-actions">{actions}</div></div>:<CardTitle>{title}</CardTitle>)}{children}</Card>;}
export function ErrorMessage({message}:{message:string}){return message?<p className="error" role="alert">{message}</p>:null;}
export function Tabs({value,onChange,tabs,wrap=false,disabled=false}:{value:string;onChange:(v:string)=>void|boolean;tabs:{id:string;label:string}[];wrap?:boolean;disabled?:boolean}){
 const group=useRef<HTMLDivElement>(null);
 if(!tabs.length)return null;
 const selectedIndex=Math.max(0,tabs.findIndex(tab=>tab.id===value));
 return <div ref={group} className={wrap?'tabs tabs-wrap':'tabs'} role="tablist" onKeyDown={event=>{
  if(disabled)return;
  if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
  if(!(event.target instanceof HTMLElement)||event.target.getAttribute('role')!=='tab')return;
  const buttons=Array.from(group.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')??[]);
  const focusedIndex=buttons.indexOf(event.target as HTMLButtonElement);
  const index=focusedIndex>=0?focusedIndex:selectedIndex;
  const next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(index+tabs.length+(['ArrowLeft','ArrowUp'].includes(event.key)?-1:1))%tabs.length;
  event.preventDefault();if(onChange(tabs[next].id)!==false)buttons[next]?.focus();
 }}>{tabs.map((tab,index)=><button key={tab.id} type="button" role="tab" disabled={disabled} tabIndex={index===selectedIndex?0:-1} aria-selected={value===tab.id} className={value===tab.id?'selected':''} onClick={()=>onChange(tab.id)}>{tab.label}</button>)}</div>;
}
export function Empty({children}:{children:ReactNode}){return <div className="empty"><p className="muted">{children}</p></div>;}
