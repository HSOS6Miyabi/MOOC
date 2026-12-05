import {useEffect,useId,useRef,useState} from 'react';
import {Activity,ArrowRight,BookOpen,ClipboardCheck,Layers3} from 'lucide-react';

const stages=[
 {icon:Layers3,name:'课程建设',en:'DESIGN',text:'组织教学资源与课程内容，规划课堂学习和考核安排。',detail:'课程目录、图文内容、视频资料与教学草稿共同构成课程资源。教师可按照教学计划逐步开放内容。',tags:['课程内容','资源管理','教学设计']},
 {icon:BookOpen,name:'学习与交流',en:'LEARN',text:'阅读课程、观看视频、参与讨论，获得学习辅导。',detail:'学生按照课程章节推进学习，结合课程资料检索、智能问答及教学班讨论理解知识。',tags:['自主学习','课程问答','课堂互动']},
 {icon:ClipboardCheck,name:'实践与评价',en:'PRACTICE',text:'完成实验、作业与考试，获取评测结果和教师反馈。',detail:'通过编程实验、作业与考试检验知识掌握情况，结合自动评测和教师评分获得反馈。',tags:['编程实验','作业考试','教学评价']},
 {icon:Activity,name:'分析与改进',en:'IMPROVE',text:'观察学习进展和教学反馈，制定后续教学与学习计划。',detail:'根据学习进度、课程画像和成绩等记录开展学情分析，结合教师判断持续完善教学安排。',tags:['学情分析','学习建议','教学干预']}
] as const;

function StoryScene({step}:{step:number}){
 const id=useId();
 const shade='url(#'+id+'-shade)',glass='url(#'+id+'-glass)',floor='url(#'+id+'-floor)';
 const palette=[['#69e5cd','#7faeff'],['#8ad7ff','#afafff'],['#72efd7','#98c8ff'],['#acb5ff','#70e7d8']][step];
 return <svg viewBox="0 0 660 445" className="hs-story-scene" aria-hidden="true">
  <defs><radialGradient id={id+'-shade'}><stop stopColor={palette[1]} stopOpacity=".3"/><stop offset="1" stopColor="#122441" stopOpacity="0"/></radialGradient><linearGradient id={id+'-glass'} x1="0" y1="0" x2="1" y2="1"><stop stopColor={palette[0]} stopOpacity=".30"/><stop offset="1" stopColor={palette[1]} stopOpacity=".06"/></linearGradient><linearGradient id={id+'-floor'} x1="0" y1="0" x2="0" y2="1"><stop stopColor={palette[1]} stopOpacity=".04"/><stop offset="1" stopColor={palette[1]} stopOpacity=".24"/></linearGradient><filter id={id+'-shadow'} x="-30%" y="-35%" width="170%" height="190%"><feDropShadow dx="0" dy="13" stdDeviation="12" floodColor="#030913" floodOpacity=".56"/></filter></defs>
  <ellipse cx="370" cy="190" rx="310" ry="240" fill={shade}/>
  <g stroke={palette[1]} strokeOpacity=".14" fill="none">{Array.from({length:12},(_,i)=><path key={i} d={'M'+(330+(i-5.5)*33)+' 258L'+(330+(i-5.5)*121)+' 445'}/>)}{[276,291,312,340,376,420].map(y=><path key={y} d={'M0 '+y+'H660'}/>)}</g>
  <ellipse cx="343" cy="381" rx="254" ry="50" fill={floor} stroke={palette[1]} strokeOpacity=".25"/><ellipse cx="343" cy="381" rx="214" ry="35" fill="none" stroke={palette[0]} strokeOpacity=".29" strokeDasharray="3 8"/>
  {Array.from({length:25},(_,i)=><circle key={i} cx={32+(i*97)%596} cy={18+(i*73)%390} r={i%5===0?2.1:1} fill={palette[i%2]} opacity={.22+(i%4)*.1}/>)}
  {step===0&&<g filter={'url(#'+id+'-shadow)'}>
   <g transform="translate(90 72) skewY(-5)">
    <rect width="420" height="268" rx="17" fill="#0d253f" stroke={palette[1]} strokeWidth="1.3"/>
    <rect x="12" y="12" width="396" height="244" rx="10" fill={glass} opacity=".6"/><path d="M0 44H420" stroke={palette[1]} strokeOpacity=".35"/>
    {[0,1,2].map(i=><circle key={i} cx={19+i*13} cy="22" r="3.3" fill={palette[0]} opacity={.8-i*.2}/>)}
    <text x="63" y="27" fill="#d7e9ff" fontSize="12" fontWeight="600">课程编辑</text>
    <rect x="14" y="57" width="106" height="196" rx="8" fill="#163650"/>
    <text x="25" y="77" fill="#aac9e9" fontSize="10">课程目录</text>
    {['01 基础概念','02 控制流程','03 数组实践','04 单元考核'].map((v,i)=><g key={v}><rect x="22" y={88+i*32} width="90" height="24" rx="5" fill={i===1?'#315d77':'#1b3e57'}/><circle cx="30" cy={100+i*32} r="2.5" fill={palette[0]}/><text x="38" y={104+i*32} fill="#c9e2f7" fontSize="8.7">{v}</text></g>)}
    <text x="139" y="76" fill="#d7edf8" fontSize="14" fontWeight="600">循环与条件判断</text><rect x="137" y="91" width="268" height="56" rx="8" fill="#264a64" stroke={palette[1]} strokeOpacity=".35"/><path d="M151 106h121m-121 12h225m-225 11h174" stroke="#8db7d9" strokeWidth="4" strokeOpacity=".64" strokeLinecap="round"/>
    {['课程视频','配套文档','课堂练习'].map((v,i)=><g key={v}><rect x={137+i*90} y="161" width="84" height="81" rx="7" fill="#163951" stroke={palette[1]} strokeOpacity=".35"/><rect x={150+i*90} y="172" width="58" height="39" rx="6" fill={glass}/><path d={'M'+(171+i*90)+' 184l15 8-15 8Z'} fill={palette[0]}/><text x={179+i*90} y="230" textAnchor="middle" fontSize="9.5" fill="#d1e8fa">{v}</text></g>)}
   </g>
   <g transform="translate(404 223) rotate(6)"><rect width="181" height="108" rx="12" fill="#203d5c" stroke={palette[0]} strokeOpacity=".84"/><path d="M15 24h150" stroke={palette[0]} strokeOpacity=".32"/><text x="15" y="17" fill="#adf7e7" fontSize="10">教学草稿</text><path d="M16 41h121m-121 12h148m-148 12h104" stroke="#9ebbd7" strokeWidth="3.5" strokeOpacity=".58" strokeLinecap="round"/><rect x="16" y="79" width="65" height="16" rx="4" fill="#7be8d3" fillOpacity=".85"/><text x="48" y="90" textAnchor="middle" fill="#133b4b" fontSize="8.5" fontWeight="600">教师审核</text></g>
  </g>}
  {step===1&&<g filter={'url(#'+id+'-shadow)'}>
   <g transform="translate(69 91) skewY(-4)"><rect width="419" height="250" rx="16" fill="#0f2942" stroke={palette[1]}/><path d="M0 39H419" stroke={palette[1]} strokeOpacity=".35"/><text x="16" y="25" fill="#d3e9ff" fontSize="12" fontWeight="600">课程学习</text><rect x="14" y="51" width="278" height="151" rx="9" fill={glass} stroke={palette[1]} strokeOpacity=".5"/><g stroke={palette[1]} strokeOpacity=".18">{[72,100,128,156,184].map(y=><path key={y} d={'M14 '+y+'H292'}/>)}{[42,84,126,168,210,252].map(x=><path key={x} d={'M'+x+' 51V202'}/>)}</g><text x="153" y="104" textAnchor="middle" fontSize="12" letterSpacing="2" fill="#b9d9ef">PROGRAMMING</text><text x="153" y="146" textAnchor="middle" fontSize="35" fontWeight="600" fill={palette[0]}>for ( )</text><circle cx="153" cy="171" r="15" fill="#163a57" stroke={palette[0]}/><path d="m149 164 10 7-10 7Z" fill={palette[0]}/>
    <rect x="303" y="51" width="102" height="151" rx="9" fill="#183952"/><text x="313" y="70" fontSize="10" fill="#c4d9f4">课程章节</text>{['基础概念','控制流程','数组实践','课程总结'].map((v,i)=><g key={v}><rect x="311" y={81+i*28} width="87" height="21" rx="4" fill={i===1?'#335777':'#214360'}/><text x="319" y={95+i*28} fontSize="9" fill="#cce2fb">{v}</text></g>)}
    <rect x="14" y="218" width="390" height="6" rx="3" fill="#355373"/><rect x="14" y="218" width="231" height="6" rx="3" fill={palette[0]}/><text x="14" y="239" fontSize="9" fill="#b7cde5">学习进度 · 示例</text>
   </g>
   <g transform="translate(409 54) rotate(7)"><rect width="175" height="105" rx="12" fill="#2a3c61" stroke={palette[1]}/><circle cx="23" cy="22" r="10" fill="#5d75ac"/><path d="m23 15 2 5 5 2-5 2-2 5-2-5-5-2 5-2Z" fill="#e1d9ff"/><text x="40" y="26" fontSize="10" fill="#d5dfff">课程 AI 助教</text><rect x="11" y="40" width="151" height="53" rx="7" fill="#203450"/><path d="M21 55h118m-118 12h102m-102 12h72" stroke="#c0d2ec" strokeOpacity=".72" strokeWidth="3" strokeLinecap="round"/></g>
   <g transform="translate(426 250) rotate(5)"><rect width="158" height="69" rx="12" fill="#1d3d58" stroke={palette[0]} strokeOpacity=".8"/><text x="13" y="21" fontSize="11" fill="#cce6f6">课堂讨论</text><path d="M13 35h132m-132 12h106m-106 11h63" stroke={palette[0]} strokeWidth="3" strokeOpacity=".5" strokeLinecap="round"/></g>
  </g>}
  {step===2&&<g filter={'url(#'+id+'-shadow)'}>
   <g transform="translate(71 78) skewY(-5)"><rect width="445" height="268" rx="17" fill="#0c2239" stroke={palette[1]}/><rect x="13" y="13" width="419" height="242" rx="10" fill="#0e2b43"/><path d="M0 42H445" stroke={palette[1]} strokeOpacity=".34"/><text x="17" y="27" fill="#bfe0f8" fontSize="11" fontFamily="monospace">Main.java · JAVA 21</text><rect x="17" y="52" width="267" height="186" rx="7" fill="#091d31"/><g fontFamily="monospace" fontSize="10" fill="#a8d9ec">{['public class Main {','  public static void main(...) {','    int[] data = {2, 4, 6};','    int sum = 0;','    for (int n : data) {','      sum += n;','    }','    System.out.println(sum);','  }','}'].map((line,i)=><g key={i}><text x="27" y={70+i*15} fill="#6e89a4" fontSize="8">{i+1}</text><text x="45" y={70+i*15} fill={i%3===0?palette[0]:'#a6cae7'} xmlSpace="preserve">{line}</text></g>)}</g>
    <rect x="295" y="52" width="135" height="186" rx="8" fill="#193a54"/><text x="307" y="73" fill="#d1e9fa" fontSize="12" fontWeight="600">实验任务</text><text x="307" y="93" fill="#b9d4ef" fontSize="10">数组求和</text><rect x="307" y="105" width="110" height="34" rx="6" fill="#102d45"/><text x="316" y="120" fontSize="8" fill="#9dc0dc">预期输出</text><text x="316" y="132" fontSize="11" fill={palette[0]} fontFamily="monospace">12</text><rect x="307" y="155" width="110" height="22" rx="5" fill="#356f86"/><text x="362" y="169" textAnchor="middle" fontSize="9" fill="#e5f9ff">提交评测</text>
   </g>
   <g transform="translate(423 209) rotate(7)"><rect width="164" height="107" rx="12" fill="#173c48" stroke={palette[0]}/><circle cx="28" cy="28" r="13" fill="#255d5a" stroke={palette[0]}/><path d="m21 28 5 5 9-11" fill="none" stroke={palette[0]} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/><text x="49" y="27" fontSize="11" fill="#d3fff3" fontWeight="600">示例测试通过</text><text x="14" y="54" fontSize="10" fill="#b4e5df">实际输出：12</text><rect x="14" y="67" width="136" height="24" rx="5" fill="#112f3b"/><path d="M25 79h108" stroke={palette[0]} strokeOpacity=".8" strokeWidth="3" strokeLinecap="round"/></g>
  </g>}
  {step===3&&<g filter={'url(#'+id+'-shadow)'}>
   <g transform="translate(73 75) skewY(-5)"><rect width="443" height="263" rx="17" fill="#122c46" stroke={palette[1]}/><path d="M0 39H443" stroke={palette[1]} strokeOpacity=".37"/><text x="15" y="25" fill="#dceaff" fontSize="12" fontWeight="600">班级学情 · 示例</text>{[{l:'完成率',v:'82%'},{l:'作业得分率',v:'86%'},{l:'待关注任务',v:'2'}].map((m,i)=><g key={m.l} transform={'translate('+(14+i*140)+' 51)'}><rect width="134" height="64" rx="8" fill="#213f5b" stroke={palette[1]} strokeOpacity=".27"/><text x="11" y="20" fill="#b3cee9" fontSize="10">{m.l}</text><text x="11" y="46" fill={i===1?palette[0]:palette[1]} fontSize="22" fontWeight="600">{m.v}</text></g>)}
    <rect x="14" y="127" width="415" height="122" rx="8" fill="#102b43"/>{[150,174,198,222].map(y=><path key={y} d={'M26 '+y+'H417'} stroke={palette[1]} strokeOpacity=".18" strokeDasharray="3 5"/>)}<path d="M26 225 81 208 135 218 190 183 245 191 300 160 354 173 417 143V237H26Z" fill={glass}/><path d="M26 225 81 208 135 218 190 183 245 191 300 160 354 173 417 143" fill="none" stroke={palette[1]} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>{[[26,225],[81,208],[135,218],[190,183],[245,191],[300,160],[354,173],[417,143]].map(([x,y],i)=><circle key={i} cx={x} cy={y} r="3.5" fill="#193b54" stroke={palette[1]} strokeWidth="1.5"/>)}
   </g>
   <g transform="translate(408 227) rotate(6)"><rect width="175" height="99" rx="11" fill="#293e60" stroke={palette[0]}/><text x="13" y="21" fontSize="11" fill="#d6e8ff">教学反馈</text><path d="M13 30h149" stroke={palette[0]} strokeOpacity=".3"/><circle cx="23" cy="47" r="6" fill={palette[1]}/><path d="M37 44h112m-112 10h83" stroke="#a9c5e4" strokeWidth="3" strokeOpacity=".7" strokeLinecap="round"/><circle cx="23" cy="73" r="6" fill={palette[0]}/><path d="M37 70h108m-108 10h65" stroke="#a9c5e4" strokeWidth="3" strokeOpacity=".6" strokeLinecap="round"/></g>
  </g>}
  <g stroke={palette[0]} strokeOpacity=".42" fill="none"><path d="M34 36v-12h22M604 24h22v12M34 409v12h22m548 0h22v-12"/></g>
 </svg>;
}
export default function LearningStory({motion}:{motion:boolean}){
 const [active,setActive]=useState(0);
 const root=useRef<HTMLElement>(null);
 const items=useRef<Array<HTMLElement|null>>([]);
 const [wide,setWide]=useState(()=>window.matchMedia('(min-width: 901px) and (min-height: 660px)').matches);
 const scrollDriven=motion&&wide;
 useEffect(()=>{
  const query=window.matchMedia('(min-width: 901px) and (min-height: 660px)');
  const change=()=>setWide(query.matches);
  query.addEventListener('change',change);return()=>query.removeEventListener('change',change);
 },[]);
 useEffect(()=>{
  if(!scrollDriven)return;
  let frame=0,visible=false;
  function update(){
   frame=0;if(!visible)return;
   const target=window.innerHeight*.55;
   let nearest=0,distance=Infinity;
   items.current.forEach((el,i)=>{if(!el)return;const rect=el.getBoundingClientRect();const d=Math.abs(rect.top+rect.height/2-target);if(d<distance){distance=d;nearest=i;}});
   setActive(nearest);
  }
  const schedule=()=>{if(visible&&!frame)frame=requestAnimationFrame(update);};
  const observer=typeof IntersectionObserver==='undefined'?null:new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;if(visible)schedule();});
  if(observer&&root.current)observer.observe(root.current);else visible=true;
  window.addEventListener('scroll',schedule,{passive:true});window.addEventListener('resize',schedule,{passive:true});schedule();
  return()=>{observer?.disconnect();if(frame)cancelAnimationFrame(frame);window.removeEventListener('scroll',schedule);window.removeEventListener('resize',schedule);};
 },[scrollDriven]);
 function select(index:number){
  setActive(index);
  if(scrollDriven)items.current[index]?.scrollIntoView({block:'center',behavior:'smooth'});
 }
 const stage=stages[active];
 return <section ref={root} id="journey" className="hs-journey hs-story landing-section" aria-labelledby="hs-journey-title" data-scroll-driven={scrollDriven} data-stage={active}>
  <div className="landing-section-heading"><span className="landing-eyebrow"><i/> THE LEARNING JOURNEY</span><h2 id="hs-journey-title">从课程建设到持续改进，<span>完整的教学过程。</span></h2><p>教师与学生在同一空间中完成相互关联的教学任务，让学习与反馈持续发生。</p></div>
  <div className="hs-story-layout">
   <div className="hs-story-visual"><div className="hs-story-window"><div className="hs-story-window-top"><span><i/> SMART LEARNING</span><span>教学场景示意</span></div><div className="hs-story-art" key={active}><StoryScene step={active}/></div><div className="hs-story-caption"><span className="hs-story-count">0{active+1}<small>/ 04</small></span><div><small>{stage.en}</small><strong>{stage.name}</strong></div></div><div className="hs-story-controls" role="group" aria-label="教学过程预览">{stages.map((item,index)=><button key={item.name} type="button" aria-label={'预览'+item.name} aria-pressed={active===index} onClick={()=>select(index)}><span>0{index+1}</span><small>{item.name}</small></button>)}</div></div><p className="hs-story-hint">{scrollDriven?'继续滚动，探索各个教学阶段':'选择阶段，切换教学场景示例'}</p></div>
   <div className="hs-story-steps">{stages.map(({icon:Icon,name,en,text,detail,tags},i)=><article key={name} ref={el=>{items.current[i]=el;}} className="hs-stage hs-story-step" data-current={i===active}>
    <div className="hs-stage-node"><Icon size={27}/><span>0{i+1}</span></div><div className="hs-story-step-text"><small>{en}</small><h3>{name}</h3><p>{text}</p><p className="hs-story-detail">{detail}</p><div className="hs-story-tags">{tags.map(t=><span key={t}>{t}</span>)}</div></div>
   </article>)}</div>
  </div>
  <div className="hs-journey-return"><span className="hs-return-line"/><span><Activity size={16}/> 根据学习反馈持续完善课程与教学安排</span><span className="hs-return-line"/></div>
 </section>;
}
