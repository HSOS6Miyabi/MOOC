import {useEffect,useId,useRef,useState,type RefObject} from 'react';
import {ArrowRight,Menu,Pause,Play,X} from 'lucide-react';
import {BrandMark,type Branding} from '../lib/branding';

const sections=[
 ['home','首页'],['features','平台能力'],['showcase','产品体验'],['knowledge','课程知识'],['journey','教学过程'],['experience','教学场景'],['login','登录平台']
] as const;
type SectionId=typeof sections[number][0];
const motionKey='smartcourse-home-motion';
function readMotion(){try{return localStorage.getItem(motionKey)!=='off';}catch{return true;}}
export function useHomepageMotion(){
 const [allowed,setAllowed]=useState(readMotion);
 const [reduced,setReduced]=useState(()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches);
 useEffect(()=>{
  const query=window.matchMedia('(prefers-reduced-motion: reduce)');
  const change=()=>setReduced(query.matches);
  const sync=(event:StorageEvent)=>{if(event.key===motionKey)setAllowed(readMotion());};
  query.addEventListener('change',change);window.addEventListener('storage',sync);
  return()=>{query.removeEventListener('change',change);window.removeEventListener('storage',sync);};
 },[]);
 function toggle(){
  if(reduced)return;
  const next=!allowed;
  setAllowed(next);try{localStorage.setItem(motionKey,next?'on':'off');}catch{}
 }
 return {motion:allowed&&!reduced,reduced,toggle};
}
export function HomepageHeader({branding,motion,reduced,onToggle}:{branding:Branding;motion:boolean;reduced:boolean;onToggle:()=>void}){
 const [open,setOpen]=useState(false),[current,setCurrent]=useState<SectionId>('home'),[scrolled,setScrolled]=useState(false);
 const header=useRef<HTMLElement>(null),menuButton=useRef<HTMLButtonElement>(null),bar=useRef<HTMLDivElement>(null);
 const menuId=useId();
 useEffect(()=>{
  let frame=0;
  function measure(){
   frame=0;
   const top=window.scrollY,max=Math.max(1,document.documentElement.scrollHeight-window.innerHeight);
   if(bar.current)bar.current.style.transform='scaleX('+Math.max(0,Math.min(1,top/max))+')';
   setScrolled(top>24);
   const line=Math.min(230,window.innerHeight*.35);
   let active:SectionId='home';
   for(const [id] of sections){const target=document.getElementById(id);if(target&&target.getBoundingClientRect().top<=line)active=id;}
   if(top>0&&max-top<5)active='login';
   setCurrent(active);
  }
  const schedule=()=>{if(!frame)frame=requestAnimationFrame(measure);};
  window.addEventListener('scroll',schedule,{passive:true});window.addEventListener('resize',schedule,{passive:true});window.addEventListener('hashchange',schedule);
  const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(schedule);
  const page=document.querySelector('.landing-page');if(page)observer?.observe(page);
  schedule();
  return()=>{if(frame)cancelAnimationFrame(frame);observer?.disconnect();window.removeEventListener('scroll',schedule);window.removeEventListener('resize',schedule);window.removeEventListener('hashchange',schedule);};
 },[]);
 useEffect(()=>{
  if(!open)return;
  function outside(event:PointerEvent){if(!header.current?.contains(event.target as Node))setOpen(false);}
  function key(event:KeyboardEvent){if(event.key==='Escape'){setOpen(false);menuButton.current?.focus();}}
  function hash(){setOpen(false);}
  document.addEventListener('pointerdown',outside);document.addEventListener('keydown',key);window.addEventListener('hashchange',hash);
  return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',key);window.removeEventListener('hashchange',hash);};
 },[open]);
 return <header ref={header} className="landing-header landing-fixed-header" data-scrolled={scrolled}
  onBlur={event=>{if(open&&event.relatedTarget&&!event.currentTarget.contains(event.relatedTarget))setOpen(false);}}>
  <div className="landing-header-inner">
   <a href="#home" className="landing-brand" aria-label={branding.name+'首页'} onClick={()=>setOpen(false)}><BrandMark branding={branding}/></a>
   <nav className="landing-desktop-nav" aria-label="首页导航">{sections.slice(0,6).map(([id,label])=><a key={id} href={'#'+id} aria-current={current===id?'location':undefined} onClick={()=>setOpen(false)}>{label}</a>)}</nav>
   <div className="landing-header-actions">
    <a className="landing-link landing-header-login" href="#login" onClick={()=>setOpen(false)}>登录平台 <ArrowRight size={16} aria-hidden="true"/></a>
    <button ref={menuButton} type="button" className="landing-menu-trigger" aria-label={open?'关闭首页目录':'打开首页目录'} aria-controls={menuId} aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?<X size={21}/>:<Menu size={21}/>}</button>
   </div>
  </div>
  <div className="landing-reading-progress" aria-hidden="true"><div ref={bar}/></div>
  {open&&<div className="landing-directory" id={menuId}><div className="landing-directory-title"><span>探索平台</span><small>EXPLORE</small></div><nav aria-label="页面章节">{sections.map(([id,label],index)=><a key={id} href={'#'+id} aria-current={current===id?'location':undefined} onClick={()=>setOpen(false)}><span><small>0{index+1}</small>{label}</span><ArrowRight size={15} aria-hidden="true"/></a>)}</nav><div className="landing-motion-setting"><div><strong>动态效果</strong><small>{reduced?'遵循系统减少动态效果设置':'控制背景、轮播及专题动画'}</small></div><button type="button" aria-label={motion?'关闭动态效果':'开启动态效果'} disabled={reduced} aria-pressed={motion} onClick={onToggle}>{motion?<Pause size={16}/>:<Play size={16}/>} {motion?'已开启':'已关闭'}</button></div></div>}
 </header>;
}
export function HeroAtmosphere({hero,motion,inView}:{hero:RefObject<HTMLElement|null>;motion:boolean;inView:boolean}){
 useEffect(()=>{
  const el=hero.current;if(!el)return;
  let frame=0,x=0,y=0;
  const fine=window.matchMedia('(hover:hover) and (pointer:fine)');
  function update(){
   frame=0;
   el!.style.setProperty('--hero-shift-x',x.toFixed(2)+'px');el!.style.setProperty('--hero-shift-y',y.toFixed(2)+'px');
  }
  function schedule(){if(!frame)frame=requestAnimationFrame(update);}
  function pointer(event:PointerEvent){
   if(!fine.matches||event.pointerType!=='mouse')return;
   const rect=el!.getBoundingClientRect();if(!rect.width||!rect.height)return;
   x=(.5-(event.clientX-rect.left)/rect.width)*28;y=(.5-(event.clientY-rect.top)/rect.height)*18;schedule();
  }
  function reset(){x=0;y=0;schedule();}
  if(motion&&inView){el.addEventListener('pointermove',pointer,{passive:true});el.addEventListener('pointerleave',reset);}
  else reset();
  return()=>{el.removeEventListener('pointermove',pointer);el.removeEventListener('pointerleave',reset);if(frame)cancelAnimationFrame(frame);el.style.removeProperty('--hero-shift-x');el.style.removeProperty('--hero-shift-y');};
 },[hero,motion,inView]);
 return <div className="landing-atmosphere" aria-hidden="true"><div className="landing-aurora"/><div className="landing-dust">{Array.from({length:26},(_,i)=><i key={i} style={{left:(38+(i*37)%61)+'%',top:(9+(i*29)%78)+'%',width:(i%5===0?3:1.5)+'px',height:(i%5===0?3:1.5)+'px',animationDelay:-(i*.67)+'s'}}/>)}</div><div className="landing-coordinate"><span>●</span> DIGITAL LEARNING SPACE</div></div>;
}
