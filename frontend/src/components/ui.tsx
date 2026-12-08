import {useEffect,useRef,useState,type ReactNode} from 'react';
import {ChevronLeft,ChevronRight} from 'lucide-react';
import {Card,CardTitle} from './ui/card';
export function PageHeading({eyebrow,title,description,children}:{eyebrow?:string;title:string;description?:string;children?:ReactNode}){return <section className="page-heading"><div>{eyebrow&&<p className="eyebrow">{eyebrow}</p>}<h1>{title}</h1>{description&&<p className="muted">{description}</p>}</div>{children&&<div className="heading-actions">{children}</div>}</section>;}
export function Panel({title,actions,children}:{title?:string;actions?:ReactNode;children:ReactNode}){return <Card className="panel">{title&&(actions?<div className="panel-heading"><CardTitle>{title}</CardTitle><div className="panel-heading-actions">{actions}</div></div>:<CardTitle>{title}</CardTitle>)}{children}</Card>;}
export function ErrorMessage({message}:{message:string}){return message?<p className="error" role="alert">{message}</p>:null;}
export function Tabs({value,onChange,tabs,wrap=false,disabled=false,compact=false,label}:{value:string;onChange:(v:string)=>unknown;tabs:{id:string;label:string}[];wrap?:boolean;disabled?:boolean;compact?:boolean;label?:string}){
 const group=useRef<HTMLDivElement>(null);
 const [edges,setEdges]=useState({previous:false,next:false});
 const selectedIndex=Math.max(0,tabs.findIndex(tab=>tab.id===value));
 const compactLayout=compact&&tabs.length>4;
 const tabIds=tabs.map(tab=>tab.id).join(',');
 function updateEdges(){const rail=group.current;if(!rail)return;const previous=rail.scrollLeft>2,next=rail.scrollLeft+rail.clientWidth<rail.scrollWidth-2;setEdges(old=>old.previous===previous&&old.next===next?old:{previous,next});}
 useEffect(()=>{if(!compactLayout||!group.current)return;const rail=group.current;
  const reveal=()=>{const selected=rail.querySelector<HTMLElement>('[aria-selected="true"]');if(selected&&rail.scrollWidth>rail.clientWidth+2){const item=selected.getBoundingClientRect(),bounds=rail.getBoundingClientRect();if(item.left<bounds.left+4)rail.scrollLeft+=item.left-bounds.left-4;else if(item.right>bounds.right-4)rail.scrollLeft+=item.right-bounds.right+4;}updateEdges();};
  reveal();const observer=new ResizeObserver(reveal);observer.observe(rail);rail.addEventListener('scroll',updateEdges,{passive:true});return()=>{observer.disconnect();rail.removeEventListener('scroll',updateEdges);};
 },[compactLayout,value,tabIds]);
 if(!tabs.length)return null;
 const rail=<div ref={group} className={(wrap?'tabs tabs-wrap':'tabs')+(compactLayout?' classroom-tabs':'')} role="tablist" aria-orientation="horizontal" aria-label={label??(compact?'教学班功能':undefined)} onKeyDown={event=>{
  if(disabled)return;
  if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
  if(!(event.target instanceof HTMLElement)||event.target.getAttribute('role')!=='tab')return;
  const buttons=Array.from(group.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')??[]);
  const focusedIndex=buttons.indexOf(event.target as HTMLButtonElement);
  const index=focusedIndex>=0?focusedIndex:selectedIndex;
  const next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(index+tabs.length+(event.key==='ArrowLeft'?-1:1))%tabs.length;
  event.preventDefault();if(onChange(tabs[next].id)!==false)buttons[next]?.focus();
 }}>{tabs.map((tab,index)=><button key={tab.id} type="button" role="tab" disabled={disabled} tabIndex={index===selectedIndex?0:-1} aria-selected={value===tab.id} className={value===tab.id?'selected':''} onClick={()=>{if(onChange(tab.id)===false)group.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();}}>{tab.label}</button>)}</div>;
 if(!compactLayout)return rail;
 const move=(direction:number)=>{const element=group.current;if(element)element.scrollBy({left:direction*Math.max(80,element.clientWidth*.75),behavior:'auto'});};
 return <div className="classroom-tab-navigation"><div className="classroom-tab-toolbar"><label className="classroom-tab-picker"><span className="sr-only">快速选择教学班功能</span><select aria-label="快速选择教学班功能" value={tabs.some(tab=>tab.id===value)?value:tabs[0].id} disabled={disabled} onChange={e=>onChange(e.target.value)}>{tabs.map(tab=><option key={tab.id} value={tab.id}>{tab.label}</option>)}</select></label><div><button type="button" className="secondary icon" aria-label="查看前面的教学班功能" disabled={!edges.previous} onClick={()=>move(-1)}><ChevronLeft size={18}/></button><button type="button" className="secondary icon" aria-label="查看更多教学班功能" disabled={!edges.next} onClick={()=>move(1)}><ChevronRight size={18}/></button></div></div>{rail}</div>;
}
export function Empty({children}:{children:ReactNode}){return <div className="empty"><p className="muted">{children}</p></div>;}
