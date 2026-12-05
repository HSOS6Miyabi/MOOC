import {useEffect,useId,useRef,useState,type KeyboardEvent,type ReactNode} from 'react';
import {Activity,ArrowDown,ArrowRight,BarChart3,BookOpen,Check,CheckCircle2,ChevronRight,ClipboardCheck,Code2,FileText,GraduationCap,Layers3,Lightbulb,MessageSquare,PlayCircle,Search,ShieldCheck,Sparkles,UsersRound} from 'lucide-react';
import './homepage-showcase.css';
import type {Branding} from '../lib/branding';

const tabs=[
 {id:'courses',title:'沉浸式课程',subtitle:'学习资源与进度',icon:BookOpen,headline:'把知识变成随时可探索的课堂。',description:'以课程章节串联视频、文档、图文与实践资源，按自己的节奏学习。',points:['多种教学资源集中呈现','课程进度与学习记录','教学班内讨论与交流']},
 {id:'assistant',title:'AI 智慧助教',subtitle:'课程知识与智能问答',icon:Sparkles,headline:'让每一个问题，都有探索的方向。',description:'结合已开放的课程知识与配置的 AI 服务开展问答，辅助理解概念与分析学习问题。',points:['课程资料检索与出处定位','学习问题与代码辅导','教学草稿生成与教师审核']},
 {id:'practice',title:'编程实践',subtitle:'作业、实验与考试',icon:Code2,headline:'在真实的实践中检验所学。',description:'组织编程实验、作业与考试，利用 Java 自动评测及教师评分帮助学生获得反馈。',points:['Java 21 编程实验','测试结果与评测反馈','作业考试与教学评价']},
 {id:'insights',title:'智慧学情',subtitle:'学习分析与教学干预',icon:BarChart3,headline:'让教学反馈清晰可见。',description:'汇总课程学习、成绩与活动记录，观察学习变化，辅助教师开展预警与教学干预。',points:['班级学情与学生画像','课程画像和学习变化','预警、学习建议与干预记录']}
] as const;
const lessonData=[
 {title:'01 · 认识程序设计',kind:'图文课程',length:'课程正文',intro:'从程序、算法和数据出发，理解程序设计的基本思想。',body:'算法是解决问题的一组明确步骤。先将问题分解为可处理的子问题，再选择恰当的数据结构和控制流程。',tag:'基础概念'},
 {title:'02 · 循环与条件判断',kind:'视频课程',length:'视频与字幕',intro:'理解条件分支与循环结构，掌握重复执行的基本方法。',body:'使用循环可以减少重复代码；每次迭代都应明确循环变量、终止条件及状态变化。',tag:'控制流程'},
 {title:'03 · 数组与数据处理',kind:'实践课程',length:'实践任务',intro:'用数组存储数据，通过遍历完成统计与查找。',body:'先确定数据范围，再编写遍历逻辑，最后用空数组、单元素数组和一般输入检查程序。',tag:'实践应用'}
];
function CourseDemo(){
 const [lesson,setLesson]=useState(1);
 const item=lessonData[lesson];
 return <div className="hs-course">
  <div className="hs-course-list"><div className="hs-small-label">课程目录</div>{lessonData.map((value,index)=><button type="button" key={value.title} aria-pressed={lesson===index} onClick={()=>setLesson(index)}><span className="hs-lesson-icon">{index===0?<Check size={14}/>:index===1?<PlayCircle size={15}/>:<Code2 size={15}/>}</span><span>{value.title}<small>{value.kind}</small></span>{lesson===index&&<ChevronRight size={13}/>}</button>)}</div>
  <div className="hs-course-body"><div className="hs-demo-visual" key={lesson}><div className="hs-video-grid" aria-hidden="true"/><div className="hs-video-chip"><span>PROGRAMMING</span><strong>{item.tag}</strong></div><div className="hs-video-symbol" aria-hidden="true">{lesson===0?<BookOpen size={58}/>:lesson===1?<span>for ( )</span>:<span>[ 0, 1, 2 ]</span>}</div><div className="hs-video-bottom"><span>{item.kind}示意</span><span>CHAPTER 0{lesson+1}</span></div></div><div className="hs-course-content"><span className="hs-pill">{item.length}</span><h4>{item.title}</h4><p>{item.intro}</p><p className="hs-course-text">{item.body}</p></div></div>
 </div>;
}
const prompts=[
 {question:'for 循环和 while 循环有什么区别？',answer:'for 循环通常适用于迭代次数明确的情况。while 循环在条件成立时持续执行，适用于迭代次数不确定的情况。两者都需要正确设置终止条件。',source:'第 2 章 · 循环与条件判断'},
 {question:'为什么程序出现数组越界？',answer:'数组下标从 0 开始，最大合法下标为 length - 1。请检查循环条件，尤其是使用 i <= array.length 的情况；遍历时通常应使用 i < array.length。',source:'第 3 章 · 数组与数据处理'},
 {question:'怎样检查循环程序是否正确？',answer:'先检查初始条件与终止条件，再验证每次迭代如何更新变量。建议使用空输入、单个元素和边界数据分别测试，观察循环是否正常结束。',source:'第 2 章 · 循环与条件判断'}
];
function AssistantDemo(){
 const [selected,setSelected]=useState(0);
 const prompt=prompts[selected];
 return <div className="hs-assistant"><div className="hs-assistant-head"><span className="hs-assistant-avatar"><Sparkles size={20}/></span><div><strong>课程 AI 助教</strong><small>程序设计基础 · 示例对话</small></div><span className="hs-assistant-context"><BookOpen size={13}/> 课程知识</span></div>
  <div className="hs-prompt-list" role="group" aria-label="示例问题">{prompts.map((p,i)=><button type="button" key={p.question} aria-pressed={selected===i} onClick={()=>setSelected(i)}>{p.question}</button>)}</div>
  <div className="hs-chat" aria-live="polite" key={selected}><div className="hs-user-message">{prompt.question}</div><div className="hs-ai-message"><Sparkles size={16}/><div><strong>课程 AI 助教 · 示例回答</strong><p>{prompt.answer}</p><div className="hs-citation"><FileText size={14}/>{prompt.source}</div></div></div></div>
 </div>;
}
function PracticeDemo(){
 const [results,setResults]=useState(false);
 return <div className="hs-practice"><div className="hs-editor"><div className="hs-editor-title"><Code2 size={15}/> Main.java <span>JAVA 21</span></div><pre aria-label="Java 示例代码"><code>{[
  <><i>public class</i> Main {'{'}</>,
  <>  <i>public static void</i> main(String[] args) {'{'}</>,
  <>    <i>int</i>[] data = {'{'}2, 4, 6{'}'};</>,
  <>    <i>int</i> sum = 0;</>,
  <>    <i>for</i> (<i>int</i> n : data) {'{'}</>,
  <>      sum += n;</>,
  <>    {'}'}</>,
  <>    System.out.println(sum);</>,
  <>  {'}'}</>,
  <>{'}'}</>
 ].map((line,i)=><span key={i}><b>{i+1}</b>{line}</span>)}</code></pre></div>
 <div className="hs-practice-side"><div className="hs-small-label">实验任务</div><h4>数组求和</h4><p>遍历数组并输出元素总和，验证基本循环逻辑。</p><div className="hs-expected"><span>预期输出</span><code>12</code></div><button type="button" className="hs-demo-action" aria-expanded={results} aria-controls="hs-practice-result" onClick={()=>setResults(v=>!v)}><PlayCircle size={16}/>{results?'收起示例评测':'查看示例评测'}</button>{results?<div id="hs-practice-result" className="hs-result" role="status"><CheckCircle2 size={17}/><div><strong>示例测试通过</strong><small>实际输出：12</small></div></div>:<p id="hs-practice-result" className="hs-result-placeholder">查看预设的评测反馈</p>}</div></div>;
}
const chartSets=[
 {name:'学习完成率',values:[38,48,44,62,66,74,82],value:'82%',description:'最新示例完成率'},
 {name:'作业得分率',values:[52,58,67,63,76,81,86],value:'86%',description:'最新示例得分率'}
];
function InsightsDemo(){
 const [selected,setSelected]=useState(0);
 const data=chartSets[selected];
 const points=data.values.map((v,i)=>[35+i*68,144-v*1.17]);
 const coords=points.map(([x,y])=>x+','+y).join(' ');
 const id=useId();
 return <div className="hs-insights"><div className="hs-insights-metrics"><div><span>{data.description}</span><strong>{data.value}</strong><small><Activity size={12}/> 示例趋势</small></div><div><span>已完成课程</span><strong>8 / 10</strong><small>示例进度</small></div><div><span>待关注任务</span><strong>2</strong><small>示例预警</small></div></div>
  <div className="hs-chart"><div className="hs-chart-top"><strong>一周学习变化</strong><div role="group" aria-label="示例指标">{chartSets.map((v,i)=><button type="button" aria-pressed={i===selected} key={v.name} onClick={()=>setSelected(i)}>{v.name}</button>)}</div></div>
   <svg viewBox="0 0 480 174" role="img" aria-label={data.name+'示例趋势：'+data.values.join('%、')+'%'}><defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop stopColor="#5f82f0" stopOpacity=".35"/><stop offset="1" stopColor="#5f82f0" stopOpacity=".02"/></linearGradient></defs>{[30,65,100,135].map(y=><line key={y} x1="25" x2="460" y1={y} y2={y} stroke="#dbe4ef" strokeDasharray="4 4"/>)}<polygon points={'35,144 '+coords+' 443,144'} fill={'url(#'+id+')'}/><polyline points={coords} fill="none" stroke="#4c75d8" strokeWidth="3.5" strokeLinejoin="round" strokeLinecap="round"/>{points.map(([x,y],i)=><g key={i}><circle cx={x} cy={y} r="4.5" fill="#fff" stroke="#4c75d8" strokeWidth="2.5"/><text x={x} y="164" fontSize="11" fill="#667c97" textAnchor="middle">周{['一','二','三','四','五','六','日'][i]}</text></g>)}</svg>
  </div><div className="hs-insights-note"><Lightbulb size={17}/><span>依据学习记录关注进度变化，并结合教师判断开展学习指导。</span></div>
 </div>;
}
const demos=[CourseDemo,AssistantDemo,PracticeDemo,InsightsDemo] as const;
export function ProductShowcase({branding}:{branding:Branding}){
 const [selected,setSelected]=useState(0);
 const tabsRef=useRef<Array<HTMLButtonElement|null>>([]);
 const id=useId();
 const item=tabs[selected],Demo=demos[selected];
 function keyboard(e:KeyboardEvent<HTMLButtonElement>,index:number){
  let next=index;
  if(e.key==='ArrowRight')next=(index+1)%tabs.length;
  else if(e.key==='ArrowLeft')next=(index+tabs.length-1)%tabs.length;
  else if(e.key==='Home')next=0;
  else if(e.key==='End')next=tabs.length-1;
  else return;
  e.preventDefault();setSelected(next);tabsRef.current[next]?.focus();
 }
 return <section className="hs-showcase" id="showcase" aria-labelledby="hs-showcase-title"><div className="hs-showcase-inner">
  <div className="landing-section-heading hs-showcase-heading"><span className="landing-eyebrow"><i/> SEE IT IN ACTION</span><h2 id="hs-showcase-title">从理念到体验，<span>看见智慧教学。</span></h2><p>在互动示例中了解平台如何组织课程、辅助学习、开展实践与分析学情。</p></div>
  <div className="hs-tabs" role="tablist" aria-label="产品体验">{tabs.map((tab,index)=><button type="button" key={tab.id} role="tab" ref={el=>{tabsRef.current[index]=el;}} id={id+'-tab-'+tab.id} aria-controls={id+'-panel'} aria-selected={selected===index} tabIndex={selected===index?0:-1} onClick={()=>setSelected(index)} onKeyDown={e=>keyboard(e,index)}><tab.icon size={23}/><span><strong>{tab.title}</strong><small>{tab.subtitle}</small></span><ChevronRight className="hs-tab-arrow" size={15}/></button>)}</div>
  <div id={id+'-panel'} className="hs-showcase-panel" role="tabpanel" aria-labelledby={id+'-tab-'+item.id} tabIndex={0}>
   <div className="hs-showcase-copy" key={item.id}><span className="hs-showcase-index">0{selected+1} <span>/ 04</span></span><h3>{item.headline}</h3><p>{item.description}</p><ul>{item.points.map(point=><li key={point}><CheckCircle2 size={16}/>{point}</li>)}</ul><a href="#login" className="hs-showcase-link">登录平台体验 <ArrowRight size={17}/></a></div>
   <div className="hs-demo-shell"><div className="hs-window-top"><span className="hs-window-dots" aria-hidden="true"><i/><i/><i/></span><span className="hs-window-name"><GraduationCap size={16}/><span>{branding.name}</span></span><span className="hs-example-badge">功能示例</span></div><div className="hs-window-content" key={item.id}><div className="hs-window-heading"><div><small>{branding.workspace_label} / 程序设计基础</small><h4>{item.title}</h4></div><span className="hs-window-symbol"><item.icon size={20}/></span></div><Demo/></div><div className="hs-window-foot">交互示意 · 使用预设课程与示例数据，实际功能以登录后为准</div></div>
  </div>
 </div></section>;
}

const nodes=[
 {title:'课程正文',icon:BookOpen,position:'source-a'},
 {title:'文档文本',icon:FileText,position:'source-b'},
 {title:'视频字幕',icon:PlayCircle,position:'source-c'},
 {title:'高频问答',icon:MessageSquare,position:'source-d'},
 {title:'智能问答',icon:Sparkles,position:'target-a'},
 {title:'资料检索',icon:Search,position:'target-b'}
] as const;
function useInView(){
 const ref=useRef<HTMLElement>(null);
 const [inView,setInView]=useState(true);
 useEffect(()=>{
  if(typeof IntersectionObserver==='undefined'||!ref.current)return;
  const observer=new IntersectionObserver(([entry])=>setInView(entry.isIntersecting),{threshold:0});
  observer.observe(ref.current);return()=>observer.disconnect();
 },[]);
 return {ref,inView};
}
export function KnowledgeSpotlight(){
 const {ref,inView}=useInView();
 const id=useId();
 return <section ref={ref} data-visible={inView} className="hs-network-section" id="knowledge" aria-labelledby="hs-knowledge-title"><div className="hs-network-inner"><div className="hs-network-copy"><span className="landing-eyebrow"><i/> CONNECTED INTELLIGENCE</span><h2 id="hs-knowledge-title">让课程知识，<br/><span>在问题与答案之间流动。</span></h2><p>课程正文、文档文本、视频字幕和已发布问答共同构成可检索的课程知识。配置 AI 服务后，学生可围绕学习内容开展问答。</p><div className="hs-network-detail"><span><Search size={19} aria-hidden="true"/> 检索课程资料</span><span><FileText size={19} aria-hidden="true"/> 定位原始出处</span><span><Sparkles size={19} aria-hidden="true"/> 辅助理解知识</span></div><a href="#showcase" className="landing-link landing-outline">探索产品体验 <ArrowRight size={17} aria-hidden="true"/></a></div>
 <div className="hs-network-visual"><div className="hs-network-map" role="img" aria-label="课程正文、文档文本、视频字幕、高频问答汇聚至课程知识库，供智能问答和资料检索使用"><div className="hs-network-grid" aria-hidden="true"/><svg className="hs-network-lines" viewBox="0 0 640 420" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id={id}><stop stopColor="#76b0ff" stopOpacity=".35"/><stop offset=".5" stopColor="#80f7e0"/><stop offset="1" stopColor="#a79dff" stopOpacity=".65"/></linearGradient></defs>{[65,162,258,355].map((y,i)=><g key={y}><path d={'M96 '+y+' C210 '+y+' 218 210 320 210'} stroke={'url(#'+id+')'} strokeWidth="1.7" fill="none"/><path className="hs-network-pulse" style={{animationDelay:-(i*.55)+'s'}} d={'M96 '+y+' C210 '+y+' 218 210 320 210'} stroke="#d4fff4" strokeWidth="2.6" fill="none" strokeDasharray="4 125" strokeLinecap="round"/></g>)}{[134,286].map((y,i)=><g key={y}><path d={'M320 210 C420 210 428 '+y+' 544 '+y} stroke={'url(#'+id+')'} strokeWidth="1.7" fill="none"/><path className="hs-network-pulse" style={{animationDelay:-(i*.6)+'s'}} d={'M320 210 C420 210 428 '+y+' 544 '+y} stroke="#c0c5ff" strokeWidth="2.6" fill="none" strokeDasharray="4 125" strokeLinecap="round"/></g>)}</svg>
 <div className="hs-network-core" aria-hidden="true"><span className="hs-core-orbit"/><span className="hs-core-orbit hs-core-orbit-alt"/><div><Layers3 size={33}/><strong>课程知识库</strong><small>COURSE KNOWLEDGE</small></div></div>
 {nodes.map(node=><div className={'hs-network-node hs-node-'+node.position} key={node.title} aria-hidden="true"><node.icon size={19}/><span>{node.title}</span></div>)}
 </div><div className="hs-network-caption"><span><i/> 知识来源</span><span>课程知识检索与应用示意</span><span><i/> 学习应用</span></div></div>
 </div></section>;
}
const stages=[
 {icon:Layers3,name:'课程建设',en:'DESIGN',text:'组织教学资源与课程内容，规划课堂学习和考核安排。'},
 {icon:BookOpen,name:'学习与交流',en:'LEARN',text:'阅读课程、观看视频、参与讨论，获得学习辅导。'},
 {icon:ClipboardCheck,name:'实践与评价',en:'PRACTICE',text:'完成实验、作业与考试，获取评测结果和教师反馈。'},
 {icon:Activity,name:'分析与改进',en:'IMPROVE',text:'观察学习进展和教学反馈，制定后续教学与学习计划。'}
];
export function LearningJourney(){
 const {ref,inView}=useInView();
 return <section ref={ref} data-visible={inView} id="journey" className="hs-journey landing-section" aria-labelledby="hs-journey-title"><div className="landing-section-heading"><span className="landing-eyebrow"><i/> THE LEARNING JOURNEY</span><h2 id="hs-journey-title">从课程建设到持续改进，<span>完整的教学过程。</span></h2><p>教师与学生在同一空间中完成相互关联的教学任务，让学习与反馈持续发生。</p></div><div className="hs-journey-track"><div className="hs-journey-line" aria-hidden="true"><i/></div>{stages.map(({icon:Icon,name,en,text},i)=><article className="hs-stage" key={name}><div className="hs-stage-node"><Icon size={26}/><span>0{i+1}</span></div><div className="hs-stage-body"><small>{en}</small><h3>{name}</h3><p>{text}</p></div>{i<stages.length-1&&<ChevronRight className="hs-stage-arrow" size={20} aria-hidden="true"/>}</article>)}</div><div className="hs-journey-return"><span className="hs-return-line"/><span><Activity size={16}/> 根据学习反馈持续完善课程与教学安排</span><span className="hs-return-line"/></div></section>;
}
export function RoleArtwork({chip}:{chip:string}){
 return <div className="hs-role-artwork" aria-label="教师与学生共同使用教学空间" role="img"><div className="hs-role-connection" aria-hidden="true"/><div className="hs-role-device hs-role-teacher" aria-hidden="true"><div className="hs-role-device-heading"><GraduationCap size={18}/> 教师工作台</div><div className="hs-role-mini-grid"><span><Layers3 size={22}/><small>课程建设</small></span><span><ClipboardCheck size={22}/><small>考核管理</small></span><span><Activity size={22}/><small>学情分析</small></span><span><Sparkles size={22}/><small>AI 教学</small></span></div><div className="hs-role-mini-chart">{[32,46,41,57,51,68,80,73,88].map((v,i)=><i key={i} style={{height:v+'%'}}/>)}</div></div><div className="hs-role-device hs-role-student" aria-hidden="true"><div className="hs-role-device-heading"><BookOpen size={17}/> 学生空间</div><div className="hs-role-mini-course"><PlayCircle size={29}/><span>课程学习<small>PROGRAMMING</small></span></div>{['阅读课程','完成实验','参与讨论'].map((v,i)=><div className="hs-role-mini-task" key={v}><span>{i===0?<CheckCircle2 size={15}/>:i===1?<Code2 size={15}/>:<MessageSquare size={15}/>}</span>{v}</div>)}</div>{chip&&<div className="hs-role-hub" aria-hidden="true"><UsersRound size={21}/><span>{chip}</span></div>}</div>;
}
