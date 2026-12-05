import UserAvatar from '../components/UserAvatar';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {request} from '../lib/api';
import {csv} from '../lib/export';
import Chart from '../components/Chart';
import GradeCalculation from './GradeCalculation';
import {Panel,Tabs,ErrorMessage,Empty} from '../components/ui';

const axis=(labels:string[],values:number[],name:string)=>({
 grid:{left:50,right:20,bottom:80,top:30},
 xAxis:{type:'category',data:labels,axisLabel:{rotate:25,width:100,overflow:'truncate'}},
 yAxis:{type:'value'},
 series:[{name,type:'bar',data:values,itemStyle:{color:'#2563eb',borderRadius:[5,5,0,0]}}]
});

export default function Statistics({classId,manage,onDirtyChange}:{classId:string;manage:boolean;onDirtyChange:(dirty:boolean)=>void}){
 const [gradeDirty,setGradeDirty]=useState(false);
 const changeGradeDirty=useCallback((value:boolean)=>{setGradeDirty(value);onDirtyChange(value);},[onDirtyChange]);
 const [tab,setTab]=useState('learning'),[learning,setLearning]=useState<any>(null),[exams,setExams]=useState<any>(null),[error,setError]=useState(''),[search,setSearch]=useState(''),[collection,setCollection]=useState(''),[chapter,setChapter]=useState(''),[course,setCourse]=useState(''),[assessment,setAssessment]=useState(''),[student,setStudent]=useState(''),[from,setFrom]=useState(''),[until,setUntil]=useState(''),[selectedOnly,setSelectedOnly]=useState(true),[questionType,setQuestionType]=useState(''),[onlyIncomplete,setOnlyIncomplete]=useState(false);

 const [filtersOpen,setFiltersOpen]=useState(()=>window.matchMedia("(min-width: 761px)").matches);
 useEffect(()=>{const desktop=window.matchMedia("(min-width: 761px)");const resize=()=>setFiltersOpen(desktop.matches);desktop.addEventListener("change",resize);return()=>desktop.removeEventListener("change",resize);},[]);
 const activeFilters=[search,student,from,until,...(tab==="learning"?[collection,chapter,course,onlyIncomplete]:[assessment,questionType,!selectedOnly])].filter(Boolean).length;
 function clearFilters(){setSearch("");setStudent("");setFrom("");setUntil("");setCollection("");setChapter("");setCourse("");setAssessment("");setQuestionType("");setOnlyIncomplete(false);setSelectedOnly(true);}
 const [loading,setLoading]=useState(false),[filterSearch,setFilterSearch]=useState('');
 const activeLoad=useRef<AbortController|null>(null);
 useEffect(()=>{const timer=setTimeout(()=>setFilterSearch(search),200);return()=>clearTimeout(timer);},[search]);
 async function load(){
  if(tab==='grades')return;
  activeLoad.current?.abort();
  const controller=new AbortController();activeLoad.current=controller;
  setError('');setLoading(true);
  try{
   if(tab==='learning'){
    const params=new URLSearchParams({summary:'true'});
    if(collection)params.set('collection_id',collection);
    if(chapter)params.set('chapter',chapter);
    if(filterSearch.trim())params.set('search',filterSearch.trim());
    if(course)params.set('item_id',course);
    if(student)params.set('student_id',student);
    if(from)params.set('from',new Date(from+'T00:00:00').toISOString());
    if(until)params.set('until',new Date(until+'T23:59:59.999').toISOString());
    const value=await request(`/classes/${classId}/statistics?${params}`,'GET',undefined,controller.signal);
    if(!controller.signal.aborted)setLearning(value);
   }else{
    const params=new URLSearchParams();
    if(assessment)params.set('assessment_id',assessment);
    if(student)params.set('student_id',student);
    if(from)params.set('from',new Date(from+'T00:00:00').toISOString());
    if(until)params.set('until',new Date(until+'T23:59:59.999').toISOString());
    const value=await request(`/classes/${classId}/assessment-statistics?${params}`,'GET',undefined,controller.signal);
    if(!controller.signal.aborted)setExams(value);
   }
  }catch(e){if(!controller.signal.aborted)setError((e as Error).message);}
  finally{if(activeLoad.current===controller)setLoading(false);}
 }
 useEffect(()=>{void load();return()=>activeLoad.current?.abort();},[classId,tab,collection,chapter,course,assessment,student,from,until,filterSearch]);

 const collections=useMemo(()=>Array.from(new Map<string,string>((learning?.course_choices||[]).map((c:any)=>[String(c.collection_id),String(c.collection_name)] as [string,string])).entries()).map(([id,name])=>({id,name})),[learning]);
 const courses=learning?.courses||[];
 const students=learning?.students||[];
 const courseStats=courses;
 const incompleteStudents=students.filter((item:any)=>courses.length>0&&item.completed<courses.length);
 const participatingStudents=students.filter((item:any)=>item.started>0||item.active_seconds>0);
 const completionSlots=students.length*courses.length;
 const completionRate=completionSlots?students.reduce((sum:number,item:any)=>sum+item.completed,0)/completionSlots*100:0;
 const displayedStudents=onlyIncomplete?incompleteStudents:students;

 const allAttempts=exams?.attempts||[];
 const summaryAttempts=allAttempts.filter((a:any)=>!selectedOnly||a.selected);
 const attempts=summaryAttempts.filter((a:any)=>(a.name+' '+a.student_no+' '+a.title).toLowerCase().includes(search.toLowerCase()));
 const scored=summaryAttempts.filter((a:any)=>a.score!==null&&a.max_score>0);
 const percents=scored.map((a:any)=>a.score/a.max_score*100);
 const distribution=[0,0,0,0,0];
 for(const score of percents)distribution[score<60?0:score<70?1:score<80?2:score<90?3:4]++;

 const questionStats=new Map<string,any>();
 for(const attempt of summaryAttempts){
  for(const q of attempt.questions||[]){
   const grade=attempt.grading?.[q.id];
   if(!grade||grade.status!=='graded')continue;
   const current=questionStats.get(q.id)||{...q,count:0,rateTotal:0,accepted:0};
   current.count++;
   current.rateTotal+=(grade.score||0)/(grade.max_score||q.points||1)*100;
   if(q.type==='java'&&grade.verdict==='accepted')current.accepted++;
   questionStats.set(q.id,current);
  }
 }
 const allQuestionRows=Array.from(questionStats.values()).map(q=>({...q,rate:q.rateTotal/q.count,passRate:q.type==='java'&&q.count?q.accepted/q.count*100:null}));
 const questionRows=allQuestionRows.filter(q=>!questionType||q.type===questionType);
 const topicStats=new Map<string,{count:number;weightedRate:number}>();
 for(const q of allQuestionRows){
  for(const topic of q.topics||[]){
   const current=topicStats.get(topic)||{count:0,weightedRate:0};
   current.count+=q.count;current.weightedRate+=q.rate*q.count;topicStats.set(topic,current);
  }
 }
 const topicRows=Array.from(topicStats.entries()).map(([topic,value])=>({topic,rate:value.count?value.weightedRate/value.count:0,count:value.count}));
 const javaRows=allQuestionRows.filter(q=>q.type==='java');

 const assessmentChoices=(exams?.assessments||[]) as any[];
 const attemptsByAssessment=useMemo(()=>{
  const groups=new Map<string,any[]>();
  for(const attempt of summaryAttempts){const group=groups.get(attempt.assessment_id);if(group)group.push(attempt);else groups.set(attempt.assessment_id,[attempt]);}
  return groups;
 },[summaryAttempts]);
 const assessmentRows=assessmentChoices.map(meta=>{
  const records=attemptsByAssessment.get(meta.id)||[];
  const submitted=new Set(records.map((a:any)=>a.student_id)).size;
  const expected=Number(meta.expected_students||0);
  const scores=records.filter((a:any)=>a.score!==null&&a.max_score>0).map((a:any)=>a.score/a.max_score*100);
  return {
   ...meta,
   submitted,
   absent:Math.max(0,expected-submitted),
   submissionRate:expected?submitted/expected*100:0,
   average:scores.length?scores.reduce((sum:number,value:number)=>sum+value,0)/scores.length:null,
   passRate:scores.length?scores.filter((value:number)=>value>=60).length/scores.length*100:null
  };
 });
 const expectedTotal=assessmentRows.reduce((sum,row)=>sum+Number(row.expected_students||0),0);
 const submittedTotal=assessmentRows.reduce((sum,row)=>sum+row.submitted,0);
 const absentTotal=assessmentRows.reduce((sum,row)=>sum+row.absent,0);

 const navigation=<Tabs value={tab} onChange={value=>{if(value===tab||gradeDirty&&!window.confirm('当前页面有未保存的修改或正在保存，是否离开？'))return;setTab(value);setSearch('');}} tabs={[{id:'learning',label:'学习统计'},...(manage?[{id:'exams',label:'作业、实验与考试统计'},{id:'grades',label:'综合成绩'}]:[])]}/>;
 if(tab==='grades'&&manage)return <>{navigation}<GradeCalculation classId={classId} onDirtyChange={changeGradeDirty}/></>;
 return <>
  {navigation}
  <ErrorMessage message={error}/>
  <div className="section-actions"><h2>{tab==='learning'?'学习情况':'作答与评分情况'}</h2><button className="secondary" onClick={()=>void load()}>刷新数据</button></div>
  <section className="panel statistics-filters"><div className="section-actions"><button type="button" className="secondary filter-toggle" aria-expanded={filtersOpen} aria-controls="statistics-filter-fields" onClick={()=>setFiltersOpen(value=>!value)}>筛选条件{activeFilters?`（${activeFilters} 项）`:""} <span aria-hidden="true">{filtersOpen?"▴":"▾"}</span></button>{activeFilters>0&&<button type="button" className="text-button" onClick={clearFilters}>清除筛选</button>}</div><div id="statistics-filter-fields" hidden={!filtersOpen}>
   <div className="form-grid">
    <label>姓名或学号<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="搜索学生"/></label>
    {tab==='learning'?<>
     <label>集合<select value={collection} onChange={e=>{setCollection(e.target.value);setChapter('');setCourse('');}}><option value="">全部集合</option>{collections.map(value=><option key={value.id} value={value.id}>{value.name}</option>)}</select></label>
     <label>章节<select value={chapter} onChange={e=>{setChapter(e.target.value);setCourse('');}}><option value="">全部章节</option>{Array.from(new Set<string>((learning?.course_choices||[]).filter((c:any)=>!collection||c.collection_id===collection).map((c:any)=>c.chapter))).map(value=><option key={value} value={value}>{value||'未分章节'}</option>)}</select></label>
     <label>课程<select value={course} onChange={e=>setCourse(e.target.value)}><option value="">全部课程</option>{(learning?.course_choices||[]).filter((c:any)=>(!collection||c.collection_id===collection)&&(!chapter||c.chapter===chapter)).map((c:any)=><option key={c.id} value={c.id}>{c.title}</option>)}</select></label>
     <label>学生<select value={student} onChange={e=>setStudent(e.target.value)}><option value="">全部学生</option>{(learning?.student_choices||[]).map((s:any)=><option key={s.id} value={s.id}>{s.name} {s.student_no}</option>)}</select></label>
     <label>学习活动开始日期<input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label>
     <label>学习活动结束日期<input type="date" value={until} onChange={e=>setUntil(e.target.value)}/></label>
     <label className="checkbox"><input type="checkbox" checked={onlyIncomplete} onChange={e=>setOnlyIncomplete(e.target.checked)}/>仅显示未完成学生</label>
    </>:<>
     <label>作业、实验或考试<select value={assessment} onChange={e=>setAssessment(e.target.value)}><option value="">全部</option>{assessmentChoices.map(a=><option key={a.id} value={a.id}>{a.title}</option>)}</select></label>
     <label>学生<select value={student} onChange={e=>setStudent(e.target.value)}><option value="">全部学生</option>{learning?.student_choices.map((s:any)=><option key={s.id} value={s.id}>{s.name} {s.student_no}</option>)}</select></label>
     <label>开始日期<input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label>
     <label>结束日期<input type="date" value={until} onChange={e=>setUntil(e.target.value)}/></label>
     <label>题型<select value={questionType} onChange={e=>setQuestionType(e.target.value)}><option value="">全部题型</option>{[['single','单项选择'],['multiple','多项选择'],['fill','填空'],['open','开放性答题'],['java','Java 编程']].map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
    </>}
   </div>
   {tab==='exams'&&<label className="checkbox"><input type="checkbox" checked={selectedOnly} onChange={e=>setSelectedOnly(e.target.checked)}/>按每项活动配置的最高成绩或最近一次成绩汇总</label>}
  </div></section>

  {loading&&<Panel><p role="status">正在计算统计数据…</p></Panel>}
  {tab==='learning'&&learning&&!loading&&!error&&<>
   <div className="summary"><div><strong>{courses.length}</strong><span>课程与资料</span></div><div><strong>{participatingStudents.length}</strong><span>参与人数</span></div><div><strong>{completionRate.toFixed(1)}</strong><span>完成率 %</span></div><div><strong>{incompleteStudents.length}</strong><span>未完成学生</span></div><div><strong>{Math.round(students.reduce((n:number,s:any)=>n+s.active_seconds,0)/60)}</strong><span>有效学习分钟</span></div></div>
   <div className="chart-grid"><Panel title="课程完成人数"><Chart label="每项课程的完成人数" option={axis(courseStats.map((c:any)=>c.title),courseStats.map((c:any)=>c.completed),'完成人数')}/></Panel><Panel title={from||until?"筛选时间内学习活动":"最近三十天学习活动"}><Chart label="每日有效学习分钟" option={{grid:{left:50,right:20,bottom:50},xAxis:{type:'category',data:learning.daily.map((d:any)=>d.date)},yAxis:{type:'value',name:'分钟'},series:[{name:'有效学习分钟',type:'line',smooth:true,data:learning.daily.map((d:any)=>Math.round(d.active_seconds/60)),areaStyle:{color:'#dbeafe'},itemStyle:{color:'#2563eb'}}]}}/></Panel></div>
   <Panel title={onlyIncomplete?"未完成名单":"学生学习明细"}><div className="section-actions"><span className="muted">{onlyIncomplete?'当前筛选下仍有学习项目未完成的学生':'按当前课程和学生筛选汇总'}</span><button className="secondary" onClick={()=>csv(onlyIncomplete?'未完成名单':'学习统计',['姓名','学号','已完成','课程总数','有效分钟','最近活动'],displayedStudents.map((s:any)=>[s.name,s.student_no,s.completed,courses.length,(s.active_seconds/60).toFixed(1),s.last_active]))}>导出 CSV</button></div><div className="table-scroll"><table><thead><tr><th>姓名</th><th>学号</th><th>完成情况</th><th>有效分钟</th><th>最近活动</th></tr></thead><tbody>{displayedStudents.map((s:any)=><tr key={s.id}><td><span className="user-identity"><UserAvatar name={s.name} assetId={s.avatar_asset_id} size={32}/><span>{s.name}</span></span></td><td>{s.student_no}</td><td>{s.completed} / {courses.length}</td><td>{(s.active_seconds/60).toFixed(1)}</td><td>{s.last_active?new Date(s.last_active).toLocaleString():'尚未学习'}</td></tr>)}</tbody></table></div>{!displayedStudents.length&&<Empty>{onlyIncomplete?'当前筛选下没有未完成学生。':'暂无学习记录。'}</Empty>}</Panel>
  </>}

  {tab==='exams'&&exams&&!loading&&!error&&<>
   <div className="summary">
    <div><strong>{expectedTotal}</strong><span>预计提交</span></div>
    <div><strong>{expectedTotal?(submittedTotal/expectedTotal*100).toFixed(1):'—'}</strong><span>提交率 %</span></div>
    <div><strong>{absentTotal}</strong><span>缺交或缺考</span></div>
    <div><strong>{percents.length?(percents.reduce((a:number,b:number)=>a+b,0)/percents.length).toFixed(1):'—'}</strong><span>平均得分率 %</span></div>
    <div><strong>{percents.length?(percents.filter((p:number)=>p>=60).length/percents.length*100).toFixed(1):'—'}</strong><span>及格率 %</span></div>
   </div>
   <div className="chart-grid">
    <Panel title="提交与缺交"><Chart label="各项活动提交和缺交人数" option={{grid:{left:50,right:20,bottom:80,top:30},legend:{data:['已提交','缺交或缺考']},xAxis:{type:'category',data:assessmentRows.map(row=>row.title),axisLabel:{rotate:25,width:100,overflow:'truncate'}},yAxis:{type:'value'},series:[{name:'已提交',type:'bar',stack:'total',data:assessmentRows.map(row=>row.submitted)},{name:'缺交或缺考',type:'bar',stack:'total',data:assessmentRows.map(row=>row.absent)}]}}/></Panel>
    <Panel title="得分率分布"><Chart label="得分率区间分布" option={axis(['低于60%','60–69%','70–79%','80–89%','90–100%'],distribution,'作答数')}/></Panel>
    <Panel title="考试行为记录"><Chart label="考试行为事件次数" option={axis(exams.events.map((e:any)=>({visibility_hidden:'切换至后台',visibility_visible:'返回页面',fullscreen_exit:'退出全屏',fullscreen_enter:'进入全屏',copy_blocked:'复制被阻止',paste_blocked:'粘贴被阻止',reconnected:'重新连接',device_conflict:'多会话冲突'} as any)[e.kind]||e.kind),exams.events.map((e:any)=>e.count),'次数')}/></Panel>
    <Panel title="题目平均得分率"><Chart label="每道题的平均得分率" option={axis(questionRows.map(q=>q.prompt),questionRows.map(q=>Math.round(q.rate*10)/10),'平均得分率 %')}/></Panel>
    <Panel title="知识点平均得分率"><Chart label="各知识点平均得分率" option={axis(topicRows.map(row=>row.topic),topicRows.map(row=>Math.round(row.rate*10)/10),'平均得分率 %')}/></Panel>
    <Panel title="Java 编程题通过率"><Chart label="Java 编程题通过率" option={axis(javaRows.map(row=>row.prompt),javaRows.map(row=>Math.round(Number(row.passRate||0)*10)/10),'通过率 %')}/></Panel>
    <Panel title="用时与成绩"><Chart label="作答分钟与得分率散点图" option={{grid:{left:50,right:25,bottom:45},xAxis:{name:'分钟',type:'value'},yAxis:{name:'得分率 %',type:'value',max:100},tooltip:{trigger:'item'},series:[{type:'scatter',symbolSize:10,data:scored.map((a:any)=>[Math.round(a.duration_seconds/60*10)/10,Math.round(a.score/a.max_score*1000)/10]),itemStyle:{color:'#2563eb'}}]}}/></Panel>
   </div>
   <Panel title="活动汇总"><button className="secondary" onClick={()=>csv('活动统计',['活动','类型','预计提交','已提交','缺交或缺考','提交率','平均得分率','及格率'],assessmentRows.map(row=>[row.title,row.mode,row.expected_students,row.submitted,row.absent,row.submissionRate.toFixed(1),row.average?.toFixed(1)??'',row.passRate?.toFixed(1)??'']))}>导出活动 CSV</button><div className="table-scroll"><table><thead><tr><th>活动</th><th>预计提交</th><th>已提交</th><th>缺交或缺考</th><th>提交率</th><th>平均得分率</th><th>及格率</th></tr></thead><tbody>{assessmentRows.map(row=><tr key={row.id}><td>{row.title}</td><td>{row.expected_students}</td><td>{row.submitted}</td><td>{row.absent}</td><td>{row.submissionRate.toFixed(1)}%</td><td>{row.average===null?'—':row.average.toFixed(1)+'%'}</td><td>{row.passRate===null?'—':row.passRate.toFixed(1)+'%'}</td></tr>)}</tbody></table></div></Panel>
   <Panel title="作答明细"><button className="secondary" onClick={()=>csv('作答统计',['作业、实验或考试','姓名','学号','状态','迟交','分数','满分','用时分钟','提交时间'],attempts.map((a:any)=>[a.title,a.name,a.student_no,a.status,a.late?'是':'否',a.score,a.max_score,(a.duration_seconds/60).toFixed(1),a.submitted_at]))}>导出 CSV</button><div className="table-scroll"><table><thead><tr><th>作业、实验或考试</th><th>学生</th><th>状态</th><th>分数</th><th>用时</th><th>提交时间</th></tr></thead><tbody>{attempts.map((a:any)=><tr key={a.id}><td>{a.title}</td><td><span className="user-identity"><UserAvatar name={a.name} assetId={a.avatar_asset_id} size={32}/><span>{a.name}<small>{a.student_no}</small></span></span></td><td>{a.late?'迟交':({working:'作答中',submitted:'待评分',graded:'已评分'} as Record<string,string>)[a.status]||a.status}</td><td>{a.score??'待评分'} / {a.max_score}</td><td>{(a.duration_seconds/60).toFixed(1)} 分钟</td><td>{new Date(a.submitted_at).toLocaleString()}</td></tr>)}</tbody></table></div></Panel>
   <Panel title="题目明细"><button className="secondary" onClick={()=>csv('题目统计',['题目','题型','知识点','已评分份数','平均得分率'],questionRows.map(q=>[q.prompt,q.type,(q.topics||[]).join('、'),q.count,q.rate.toFixed(1)]))}>导出题目 CSV</button><div className="table-scroll"><table><thead><tr><th>题目</th><th>题型</th><th>知识点</th><th>已评分份数</th><th>平均得分率</th></tr></thead><tbody>{questionRows.map(q=><tr key={q.id}><td>{q.prompt}</td><td>{({single:'单项选择',multiple:'多项选择',fill:'填空',open:'开放性答题',java:'Java 编程'} as Record<string,string>)[q.type]||q.type}</td><td>{(q.topics||[]).join('、')}</td><td>{q.count}</td><td>{q.rate.toFixed(1)}%</td></tr>)}</tbody></table></div></Panel>
  </>}
 </>;
}
