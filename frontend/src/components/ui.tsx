import type {ReactNode} from 'react';
import {Card,CardTitle} from './ui/card';
export function PageHeading({eyebrow,title,description,children}:{eyebrow?:string;title:string;description?:string;children?:ReactNode}){return <section className="page-heading"><div>{eyebrow&&<p className="eyebrow">{eyebrow}</p>}<h1>{title}</h1>{description&&<p className="muted">{description}</p>}</div>{children&&<div className="heading-actions">{children}</div>}</section>;}
export function Panel({title,children}:{title?:string;children:ReactNode}){return <Card className="panel">{title&&<CardTitle>{title}</CardTitle>}{children}</Card>;}
export function ErrorMessage({message}:{message:string}){return message?<p className="error" role="alert">{message}</p>:null;}
export function Tabs({value,onChange,tabs,wrap=false}:{value:string;onChange:(v:string)=>void;tabs:{id:string;label:string}[];wrap?:boolean}){return <div className={wrap?'tabs tabs-wrap':'tabs'} role="tablist">{tabs.map(tab=><button key={tab.id} role="tab" aria-selected={value===tab.id} className={value===tab.id?'selected':''} onClick={()=>onChange(tab.id)}>{tab.label}</button>)}</div>;}
export function Empty({children}:{children:ReactNode}){return <div className="empty"><p className="muted">{children}</p></div>;}
