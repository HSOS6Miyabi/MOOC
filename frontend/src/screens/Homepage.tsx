import {useEffect,useRef,useState,type ReactNode} from 'react';
import {ArrowDown,ArrowRight,BookOpen,ChartNoAxesCombined,ChevronLeft,ChevronRight,Code2,GraduationCap,Layers3,Pause,Play,ShieldCheck,Sparkles,UsersRound} from 'lucide-react';
import {BrandMark,type Branding} from '../lib/branding';
import {HeroAtmosphere,HomepageHeader,useHomepageMotion} from './HomepageChrome';
import {FeatureArtwork} from './HomepageIllustrations';
import LearningStory from './LearningStory';
import './homepage.css';
import {ProductShowcase,KnowledgeSpotlight,RoleArtwork} from './HomepageShowcase';
import './homepage-enhanced.css';

const slideImages=['/home/knowledge.svg','/home/intelligence.svg','/home/practice.svg'] as const;
const featureIcons=[Layers3,Sparkles,Code2,ChartNoAxesCombined,UsersRound,ShieldCheck];
const featureDetails=['CONTENT','INTELLIGENCE','PRACTICE','INSIGHTS','COLLABORATION','MANAGEMENT'];
function DisplayTitle({text,level=2,id}:{text:string;level?:1|2;id?:string}){
 const [first,...rest]=text.split('\n');const Tag=level===1?'h1':'h2';
 return text?<Tag id={id} aria-label={text.replace(/\n/g,'')}>{first}{rest.length>0&&<><br/><span className="landing-gradient">{rest.join('\n')}</span></>}</Tag>:null;
}
const duration=7500;
export default function Homepage({children,branding,invited=false}:{children:ReactNode;branding:Branding;invited?:boolean}){
 const l=branding.landing;
 const {motion,reduced,toggle}=useHomepageMotion();
 const [showcaseSelection,setShowcaseSelection]=useState<{index:number;nonce:number}|undefined>(undefined);
 const slides=slideImages.map((image,i)=>{const n=(i+1) as 1|2|3;return {image,label:l[`slide_${n}_label`],short:l[`slide_${n}_short`],title:l[`slide_${n}_title`],description:l[`slide_${n}_description`]};});
 const features=featureIcons.map((icon,i)=>{const n=(i+1) as 1|2|3|4|5|6;return {icon,title:l[`feature_${n}_title`],description:l[`feature_${n}_description`],detail:featureDetails[i]};});
 const [active,setActive]=useState(0);
 const [playing,setPlaying]=useState(motion);
 const [hovered,setHovered]=useState(false);
 const [inView,setInView]=useState(true);
 const [visible,setVisible]=useState(!document.hidden);
 const hero=useRef<HTMLElement>(null);
 const loginSection=useRef<HTMLElement>(null);
 const touch=useRef<{x:number;y:number}|null>(null);
 const running=motion&&playing&&!hovered&&inView&&visible;
 const slide=slides[active];
 useEffect(()=>{if(!motion)setPlaying(false);},[motion]);
 function select(index:number){setPlaying(false);setActive(index);}
 function move(delta:number){setPlaying(false);setActive(i=>(i+delta+slides.length)%slides.length);}
 useEffect(()=>{
  const visibility=()=>setVisible(!document.hidden);
  document.addEventListener('visibilitychange',visibility);
  const observer=typeof IntersectionObserver==='undefined'?null:new IntersectionObserver(([entry])=>setInView(entry.isIntersecting),{threshold:0.15});
  if(hero.current)observer?.observe(hero.current);
  return()=>{observer?.disconnect();document.removeEventListener('visibilitychange',visibility);};
 },[]);
 useEffect(()=>{
  if(!running)return;
  const timer=window.setTimeout(()=>setActive(i=>(i+1)%slides.length),duration);
  return()=>window.clearTimeout(timer);
 },[active,running]);
 useEffect(()=>{
  if(invited||window.location.hash==='#login')loginSection.current?.scrollIntoView({block:'start',behavior:'instant'});
 },[invited]);
 return <main className="login landing-page" id="home" data-motion={motion?'on':'off'} data-document-visible={visible}>
  <HomepageHeader branding={branding} motion={motion} reduced={reduced} onToggle={toggle}/>
  <section className="landing-hero" ref={hero} data-visible={inView&&visible} aria-label="平台介绍轮播" aria-roledescription="轮播"
   onFocusCapture={e=>{if(e.target.matches(':focus-visible')&&!e.currentTarget.contains(e.relatedTarget as Node|null))setPlaying(false);}}
   onTouchStart={e=>{if(e.touches.length===1)touch.current={x:e.touches[0].clientX,y:e.touches[0].clientY};}}
   onTouchCancel={()=>{touch.current=null;}}
   onTouchEnd={e=>{const start=touch.current;touch.current=null;if(!start)return;const end=e.changedTouches[0];if(!end)return;const dx=end.clientX-start.x,dy=end.clientY-start.y;if(Math.abs(dx)>55&&Math.abs(dx)>Math.abs(dy)*1.4)move(dx<0?1:-1);}}>
   <div className="landing-art" aria-hidden="true">
    {slides.map((item,index)=><div key={item.image} className={'landing-art-layer'+(index===active?' is-active':'')}><img src={item.image} alt="" width="1920" height="1080" fetchPriority={index===0?'high':'low'} decoding="async" draggable={false}/></div>)}
   </div>
   <div className="landing-shade" aria-hidden="true"/>
   <div className="landing-orbit" aria-hidden="true"><i/><i/><i/></div>
   <HeroAtmosphere hero={hero} motion={motion} inView={inView&&visible}/>
   <div className="landing-hero-content">
    <div className="landing-copy" key={slide.image}>
     <div className="landing-kicker"><span className="landing-signal"/> {slide.label}<span className="landing-kicker-line"/></div>
     <DisplayTitle text={slide.title} level={1}/>
     {slide.description&&<p>{slide.description}</p>}
     <div className="landing-actions"><a className="landing-link landing-primary" href="#login">{branding.login_button} <ArrowRight size={20}/></a><a className="landing-link landing-outline" href="#features">探索平台 <ArrowDown size={17}/></a></div>
    </div>
    <div className="landing-caption" aria-hidden="true"><span>{l.hero_caption}</span><span>{l.hero_tagline}</span></div>
   </div>
   <div className="landing-controls" role="group" aria-label="轮播控制" onPointerEnter={e=>{if(e.pointerType==='mouse')setHovered(true);}} onPointerLeave={()=>setHovered(false)} onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();move(e.key==='ArrowLeft'?-1:1);}}}>
    <div className="landing-slide-index" aria-hidden="true"><strong>{String(active+1).padStart(2,'0')}</strong><span>/ 03</span></div>
    <div className="landing-slide-list">
     {slides.map((item,index)=><button key={item.image} type="button" className={'landing-slide-button'+(index===active?' is-active':'')} aria-label={'显示'+(item.short||`第${index+1}张`)} aria-current={index===active?'true':undefined} onClick={()=>select(index)}><span><small>{String(index+1).padStart(2,'0')}</small>{item.short||String(index+1).padStart(2,'0')}</span><span className="landing-track">{index===active&&(running?<i key={active} className="landing-progress"/>:<i className="landing-progress-static"/>)}</span></button>)}
    </div>
    <div className="landing-arrow-group">
     <button type="button" aria-label="上一张" onClick={()=>move(-1)}><ChevronLeft size={22}/></button>
     <button type="button" aria-label={playing?'暂停轮播':'播放轮播'} disabled={!motion} onClick={()=>{setHovered(false);setPlaying(v=>!v);}}>{playing?<Pause size={19}/>:<Play size={19}/>}</button>
     <button type="button" aria-label="下一张" onClick={()=>move(1)}><ChevronRight size={22}/></button>
    </div>
   </div>
   <span className="landing-sr" aria-live={running?'off':'polite'}>{active+1} / {slides.length}，{slide.short}</span>
  </section>
  <section className="landing-features landing-section" id="features" aria-labelledby="features-title">
   <div className="landing-section-heading"><span className="landing-eyebrow"><i/> {l.features_eyebrow}</span><DisplayTitle id="features-title" text={l.features_title}/><p>{l.features_description}</p></div>
   <div className="landing-feature-grid">
    {features.map(({icon:Icon,title,description,detail},index)=><article className="landing-feature" key={detail}><div className="landing-feature-top"><span className="landing-feature-icon"><Icon size={27}/></span><span>0{index+1} / {detail}</span></div><div className="landing-feature-copy"><h3>{title}</h3><p>{description}</p><a className="landing-feature-link" href={index<4?'#showcase':index===4?'#experience':'#login'} aria-label={['查看课程资源示例','查看 AI 助教示例','查看编程实践示例','查看智慧学情示例','查看师生教学场景','前往机构认证'][index]} onClick={()=>{if(index<4)setShowcaseSelection(previous=>({index,nonce:(previous?.nonce??0)+1}));}}> {index<4?'查看功能示例':index===4?'了解教学场景':'了解登录方式'} <ArrowRight size={15}/></a></div><FeatureArtwork index={index}/><span className="landing-feature-decoration" aria-hidden="true"/></article>)}
   </div>
  </section>
  <ProductShowcase branding={branding} selection={showcaseSelection}/>
  <KnowledgeSpotlight motion={motion}/>
  <LearningStory motion={motion}/>
  <section id="experience" className="landing-experience landing-section" aria-labelledby="experience-title">
   <RoleArtwork chip={l.experience_chip}/>
   <div className="landing-experience-copy"><span className="landing-eyebrow"><i/> {l.experience_eyebrow}</span><DisplayTitle id="experience-title" text={l.experience_title}/><p>{l.experience_description}</p><div className="landing-role"><BookOpen size={24}/><div><h3>{l.student_title}</h3><p>{l.student_description}</p></div></div><div className="landing-role"><GraduationCap size={24}/><div><h3>{l.teacher_title}</h3><p>{l.teacher_description}</p></div></div><a href="#login" className="landing-link landing-primary">开启智慧教学 <ArrowRight size={20}/></a></div>
  </section>
  <section ref={loginSection} id="login" className="landing-login" aria-labelledby="landing-login-title">
   <div className="landing-login-copy">{branding.login_badge&&<span className="landing-eyebrow"><i/> {branding.login_badge}</span>}{branding.login_title&&<h2 id="landing-login-title" className="site-login-title">{branding.login_title}</h2>}{(invited?l.invite_description:branding.login_description)&&<><p className={(invited?l.invite_description:branding.login_description).length>120?"site-description-desktop":"site-description"}>{invited?l.invite_description:branding.login_description}</p>{(invited?l.invite_description:branding.login_description).length>120&&<details className="site-description-mobile"><summary>查看站点介绍</summary><p className="site-description">{invited?l.invite_description:branding.login_description}</p></details>}</>}{l.login_note&&<div className="landing-login-note"><ShieldCheck size={21}/> {l.login_note}</div>}</div>
   <div className="login-form landing-login-card">{children}</div>
  </section>
  <footer className="landing-footer"><div className="landing-footer-brand"><a className="landing-brand" href="#home"><BrandMark branding={branding}/></a>{l.footer_tagline&&<p>{l.footer_tagline}</p>}</div><nav className="landing-footer-nav" aria-label="页脚导航"><a href="#features">平台能力</a><a href="#showcase">产品体验</a><a href="#knowledge">课程知识</a><a href="#journey">教学过程</a><a href="#experience">教学场景</a></nav><a className="landing-footer-top" href="#home">返回顶部 ↑</a></footer>
 {branding.footer&&<p className="site-footer landing-copyright">{branding.footer}</p>}
 </main>;
}
