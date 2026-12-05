import {useEffect,useRef,useState,type ReactNode} from 'react';
import {ArrowDown,ArrowRight,BookOpen,ChartNoAxesCombined,ChevronLeft,ChevronRight,Code2,GraduationCap,Layers3,Pause,Play,ShieldCheck,Sparkles,UsersRound} from 'lucide-react';
import './homepage.css';

const slides=[
 {image:'/home/knowledge.svg',label:'01 / KNOWLEDGE',short:'智慧课程',title:['连接知识，','开启无限可能。'],description:'让优质课程、丰富资源与课堂互动汇聚于同一个空间，让每一次学习都成为探索的起点。'},
 {image:'/home/intelligence.svg',label:'02 / INTELLIGENCE',short:'AI 助教',title:['让智慧相伴，','让学习更深入。'],description:'依托课程知识与人工智能，获得及时的学习辅导，探索知识之间的联系，发现下一步学习方向。'},
 {image:'/home/practice.svg',label:'03 / EXPERIENCE',short:'实践与成长',title:['从理解到实践，','见证每一次成长。'],description:'将课程学习、编程实践、作业考试与学情分析融为一体，让教学有据可循，让成长清晰可见。'}
] as const;
const features=[
 {icon:Layers3,title:'课程与资源',description:'组织课程章节、视频、文档与共享资料，让教学内容有序呈现。',detail:'CONTENT'},
 {icon:Sparkles,title:'AI 教学助手',description:'结合课程知识开展智能问答、学习辅导与教学辅助。',detail:'INTELLIGENCE'},
 {icon:Code2,title:'实践与考核',description:'从日常作业到考试及编程实验，在实践中理解知识。',detail:'PRACTICE'},
 {icon:ChartNoAxesCombined,title:'智慧学情分析',description:'关注学习进度、学习表现和教学反馈，辅助教学决策。',detail:'INSIGHTS'},
 {icon:UsersRound,title:'互动教学空间',description:'围绕教学班开展课堂讨论、交流协作与学习管理。',detail:'COLLABORATION'},
 {icon:ShieldCheck,title:'统一身份与管理',description:'支持统一身份认证、角色权限及机构教学管理。',detail:'MANAGEMENT'}
];
const duration=7500;
export default function Homepage({children,invited=false}:{children:ReactNode;invited?:boolean}){
 const [active,setActive]=useState(0);
 const [playing,setPlaying]=useState(()=>!window.matchMedia('(prefers-reduced-motion: reduce)').matches);
 const [hovered,setHovered]=useState(false);
 const [inView,setInView]=useState(true);
 const [visible,setVisible]=useState(!document.hidden);
 const hero=useRef<HTMLElement>(null);
 const loginSection=useRef<HTMLElement>(null);
 const touch=useRef<{x:number;y:number}|null>(null);
 const running=playing&&!hovered&&inView&&visible;
 const slide=slides[active];
 function select(index:number){setPlaying(false);setActive(index);}
 function move(delta:number){setPlaying(false);setActive(i=>(i+delta+slides.length)%slides.length);}
 useEffect(()=>{
  const media=window.matchMedia('(prefers-reduced-motion: reduce)');
  const change=()=>{if(media.matches)setPlaying(false);};
  const visibility=()=>setVisible(!document.hidden);
  media.addEventListener('change',change);document.addEventListener('visibilitychange',visibility);
  const observer=typeof IntersectionObserver==='undefined'?null:new IntersectionObserver(([entry])=>setInView(entry.isIntersecting),{threshold:0.15});
  if(hero.current)observer?.observe(hero.current);
  return()=>{observer?.disconnect();media.removeEventListener('change',change);document.removeEventListener('visibilitychange',visibility);};
 },[]);
 useEffect(()=>{
  if(!running)return;
  const timer=window.setTimeout(()=>setActive(i=>(i+1)%slides.length),duration);
  return()=>window.clearTimeout(timer);
 },[active,running]);
 useEffect(()=>{
  if(invited||window.location.hash==='#login')loginSection.current?.scrollIntoView({block:'start',behavior:'instant'});
 },[invited]);
 return <main className="login landing-page" id="home">
  <section className="landing-hero" ref={hero} aria-label="平台介绍轮播" aria-roledescription="轮播"
   onFocusCapture={e=>{if(e.target.matches(':focus-visible')&&!e.currentTarget.contains(e.relatedTarget as Node|null))setPlaying(false);}}
   onTouchStart={e=>{if(e.touches.length===1)touch.current={x:e.touches[0].clientX,y:e.touches[0].clientY};}}
   onTouchCancel={()=>{touch.current=null;}}
   onTouchEnd={e=>{const start=touch.current;touch.current=null;if(!start)return;const end=e.changedTouches[0];if(!end)return;const dx=end.clientX-start.x,dy=end.clientY-start.y;if(Math.abs(dx)>55&&Math.abs(dx)>Math.abs(dy)*1.4)move(dx<0?1:-1);}}>
   <div className="landing-art" aria-hidden="true">
    {slides.map((item,index)=><div key={item.image} className={'landing-art-layer'+(index===active?' is-active':'')}><img src={item.image} alt="" width="1920" height="1080" fetchPriority={index===0?'high':'low'} decoding="async" draggable={false}/></div>)}
   </div>
   <div className="landing-shade" aria-hidden="true"/>
   <div className="landing-orbit" aria-hidden="true"><i/><i/><i/></div>
   <header className="landing-header">
    <a href="#home" className="landing-brand" aria-label="智慧课程平台首页"><span className="landing-logo"><GraduationCap size={27}/></span><span>智慧课程平台<small>SMARTCOURSE</small></span></a>
    <nav aria-label="首页导航"><a href="#home">首页</a><a href="#features">平台能力</a><a href="#experience">教学场景</a></nav>
    <a className="landing-link landing-header-login" href="#login">登录平台 <ArrowRight size={16}/></a>
   </header>
   <div className="landing-hero-content">
    <div className="landing-copy" key={slide.label}>
     <div className="landing-kicker"><span className="landing-signal"/> {slide.label}<span className="landing-kicker-line"/></div>
     <h1 aria-label={slide.title.join('')}><span>{slide.title[0]}</span><span className="landing-gradient">{slide.title[1]}</span></h1>
     <p>{slide.description}</p>
     <div className="landing-actions"><a className="landing-link landing-primary" href="#login">进入教学空间 <ArrowRight size={20}/></a><a className="landing-link landing-outline" href="#features">探索平台 <ArrowDown size={17}/></a></div>
    </div>
    <div className="landing-caption" aria-hidden="true"><span>DESIGNED FOR THE FUTURE OF LEARNING</span><span>学习 · 探索 · 成长</span></div>
   </div>
   <div className="landing-controls" role="group" aria-label="轮播控制" onPointerEnter={e=>{if(e.pointerType==='mouse')setHovered(true);}} onPointerLeave={()=>setHovered(false)} onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();move(e.key==='ArrowLeft'?-1:1);}}}>
    <div className="landing-slide-index" aria-hidden="true"><strong>{String(active+1).padStart(2,'0')}</strong><span>/ 03</span></div>
    <div className="landing-slide-list">
     {slides.map((item,index)=><button key={item.short} type="button" className={'landing-slide-button'+(index===active?' is-active':'')} aria-label={'显示'+item.short} aria-current={index===active?'true':undefined} onClick={()=>select(index)}><span><small>{String(index+1).padStart(2,'0')}</small>{item.short}</span><span className="landing-track">{index===active&&(running?<i key={active} className="landing-progress"/>:<i className="landing-progress-static"/>)}</span></button>)}
    </div>
    <div className="landing-arrow-group">
     <button type="button" aria-label="上一张" onClick={()=>move(-1)}><ChevronLeft size={22}/></button>
     <button type="button" aria-label={playing?'暂停轮播':'播放轮播'} onClick={()=>{setHovered(false);setPlaying(v=>!v);}}>{playing?<Pause size={19}/>:<Play size={19}/>}</button>
     <button type="button" aria-label="下一张" onClick={()=>move(1)}><ChevronRight size={22}/></button>
    </div>
   </div>
   <span className="landing-sr" aria-live={running?'off':'polite'}>{active+1} / {slides.length}，{slide.short}</span>
  </section>
  <section className="landing-features landing-section" id="features" aria-labelledby="features-title">
   <div className="landing-section-heading"><span className="landing-eyebrow"><i/> ONE PLATFORM · MANY POSSIBILITIES</span><h2 id="features-title">一站式智慧教学，<span>连接每一个环节。</span></h2><p>从课程建设、日常学习到实践考核，以统一的教学空间串联完整的教与学过程。</p></div>
   <div className="landing-feature-grid">
    {features.map(({icon:Icon,title,description,detail},index)=><article className="landing-feature" key={title}><div className="landing-feature-top"><span className="landing-feature-icon"><Icon size={27}/></span><span>0{index+1} / {detail}</span></div><h3>{title}</h3><p>{description}</p><span className="landing-feature-decoration" aria-hidden="true"/></article>)}
   </div>
  </section>
  <section id="experience" className="landing-experience landing-section" aria-labelledby="experience-title">
   <div className="landing-experience-art" aria-hidden="true"><img src="/home/intelligence.svg" alt="" loading="lazy" width="1920" height="1080"/><div className="landing-experience-chip"><Sparkles size={20}/><span>AI × EDUCATION</span></div></div>
   <div className="landing-experience-copy"><span className="landing-eyebrow"><i/> TEACH · LEARN · GROW</span><h2 id="experience-title">每一种角色，<br/><span>都有专属的学习与教学空间。</span></h2><p>围绕真实教学场景组织功能，帮助师生在同一平台内完成日常教学与学习任务。</p><div className="landing-role"><BookOpen size={24}/><div><h3>学生 · 探索与成长</h3><p>阅读课程、参与讨论、提交作业、完成实验与考试。</p></div></div><div className="landing-role"><GraduationCap size={24}/><div><h3>教师 · 教学与创新</h3><p>建设课程、组织教学班、开展考核与学情分析。</p></div></div><a href="#login" className="landing-link landing-primary">开启智慧教学 <ArrowRight size={20}/></a></div>
  </section>
  <section ref={loginSection} id="login" className="landing-login" aria-labelledby="landing-login-title">
   <div className="landing-login-copy"><span className="landing-eyebrow"><i/> YOUR LEARNING JOURNEY STARTS HERE</span><h2 id="landing-login-title">下一段探索，<br/><span>从这里开始。</span></h2><p>{invited?'登录后即可继续办理邀请入班。':'登录智慧课程平台，进入你的专属教学空间。'}</p><div className="landing-login-note"><ShieldCheck size={21}/> 机构身份认证 · 统一教学空间</div></div>
   <div className="login-form landing-login-card">{children}</div>
  </section>
  <footer className="landing-footer"><a className="landing-brand" href="#home"><span className="landing-logo"><GraduationCap size={23}/></span><span>智慧课程平台<small>SMARTCOURSE</small></span></a><p>连接知识，启发未来。</p><a href="#home">返回顶部 ↑</a></footer>
 </main>;
}
