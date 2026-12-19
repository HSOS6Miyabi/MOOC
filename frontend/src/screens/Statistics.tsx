import {UserIdentity} from '../components/UserAvatar';
import {useCallback,useContext,useEffect,useMemo,useRef,useState} from 'react';
import {request} from '../lib/api';
import {usePersistentPageSize} from '../lib/usePersistentPageSize';
import {PageSizeSelect} from '../components/AdminTableTools';
import {csv} from '../lib/export';
import {localDateStart,localDateEnd} from '../lib/reportDate';
import {NavigationGuardContext} from '../lib/navigationGuard';
import Chart from '../components/Chart';
import GradeCalculation from './GradeCalculation';
import Gradebook from '../components/Gradebook';
import {AttendanceStatistics} from './Attendance';
import {allows,useModuleFeatures} from '../lib/features';
import './statistics.css';
import {Panel,Tabs,ErrorMessage,Empty} from '../components/ui';

const axis=(labels:string[],values:number[],name:string)=>({
 grid:{left:50,right:20,bottom:80,top:30},
 xAxis:{type:'category',data:labels,axisLabel:{rotate:25,width:100,overflow:'truncate'}},
 yAxis:{type:'value'},
 series:[{name,type:'bar',data:values,itemStyle:{color:'#2563eb',borderRadius:[5,5,0,0]}}]
});

export default function Statistics({classId,manage,onDirtyChange,permissions}:{classId:string;manage:boolean;onDirtyChange:(dirty:boolean)=>void;permissions?:string[]}){
 const navigationGuard=useContext(NavigationGuardContext);
 const [gradeDirty,setGradeDirty]=useState(false);
 const changeGradeDirty=useCallback((value:boolean)=>{setGradeDirty(value);onDirtyChange(value);},[onDirtyChange]);
 const featureData=useModuleFeatures(classId).data;
 const attendanceEnabled=allows(featureData,'attendance');
 const [tab,setTab]=useState('learning'),[learning,setLearning]=useState<any>(null),[exams,setExams]=useState<any>(null),[error,setError]=useState(''),[search,setSearch]=useState(''),[collection,setCollection]=useState(''),[chapter,setChapter]=useState<string|null>(null),[course,setCourse]=useState(''),[assessment,setAssessment]=useState(''),[student,setStudent]=useState(''),[from,setFrom]=useState(''),[until,setUntil]=useState(''),[selectedOnly,setSelectedOnly]=useState(true),[questionType,setQuestionType]=useState(''),[onlyIncomplete,setOnlyIncomplete]=useState(false);

 useEffect(()=>{if(tab==='attendance'&&featureData&&!attendanceEnabled)setTab('learning');},[tab,featureData,attendanceEnabled]);
 const [filtersOpen,setFiltersOpen]=useState(()=>window.matchMedia("(min-width: 761px)").matches);
 useEffect(()=>{const desktop=window.matchMedia("(min-width: 761px)");const resize=()=>setFiltersOpen(desktop.matches);desktop.addEventListener("change",resize);return()=>desktop.removeEventListener("change",resize);},[]);
 const activeFilters=[search,student,from,until,...(tab==="learning"?[collection,chapter!==null,course,onlyIncomplete]:[assessment,questionType,!selectedOnly])].filter(Boolean).length;
 function clearFilters(){setSearch("");setStudent("");setFrom("");setUntil("");setCollection("");setChapter(null);setCourse("");setAssessment("");setQuestionType("");setOnlyIncomplete(false);setSelectedOnly(true);}
 const [loading,setLoading]=useState(false),[filterSearch,setFilterSearch]=useState('');
 const activeLoad=useRef<AbortController|null>(null);
 const pageLoad=useRef<AbortController|null>(null),exportLoad=useRef<AbortController|null>(null);
 const [attemptPage,setAttemptPage]=useState(0),[pageBusy,setPageBusy]=useState(false),[exportBusy,setExportBusy]=useState(false),[exportError,setExportError]=useState('');
 const [studentPage,setStudentPage]=useState(0);
 const [studentPageSize,setStudentPageSize]=usePersistentPageSize('classroom-statistics-learning',50);
 const [attemptPageSize,setAttemptPageSize]=usePersistentPageSize('classroom-statistics-attempts',50);
 function examParams(view='overview',offset=0,limit=attemptPageSize){
  const params=new URLSearchParams({summary:'true',view,selected_only:String(selectedOnly),offset:String(offset),limit:String(limit)});
  if(assessment)params.set('assessment_id',assessment);
  if(student)params.set('student_id',student);
  if(filterSearch.trim())params.set('search',filterSearch.trim());
  if(from)params.set('from',localDateStart(from));
  if(until)params.set('until',localDateEnd(until));
  return params;
 }
 function cancelDetails(){pageLoad.current?.abort();pageLoad.current=null;exportLoad.current?.abort();exportLoad.current=null;}
 function changeAttemptPageSize(size:number){
  if(size===attemptPageSize)return;
  setAttemptPage(0);setAttemptPageSize(size);
  setExams((current:any)=>current?{...current,attempts:[]}:current);
  void showAttemptPage(0,size);
 }
 async function showAttemptPage(page:number,size=attemptPageSize){
  pageLoad.current?.abort();
  const controller=new AbortController();pageLoad.current=controller;
  setPageBusy(true);setExportError('');
  try{
   const value=await request(`/classes/${classId}/assessment-statistics?${examParams('attempts',page*size,size)}`,'GET',undefined,controller.signal);
   if(!controller.signal.aborted){setExams((current:any)=>current?{...current,attempts:value.attempts,attempt_count:value.attempt_count}:current);setAttemptPage(page);}
  }catch(e){if(!controller.signal.aborted)setExportError((e as Error).message);}
  finally{if(pageLoad.current===controller)setPageBusy(false);}
 }
 async function exportAttempts(){
  exportLoad.current?.abort();
  const controller=new AbortController();exportLoad.current=controller;
  setExportBusy(true);setExportError('');
  try{
   const value=await request(`/classes/${classId}/assessment-statistics?${examParams('export',0,50)}`,'GET',undefined,controller.signal);
   if(!controller.signal.aborted)csv('作答统计',['作业、实验或考试','姓名','学号','状态','迟交','分数','满分','用时分钟','提交时间'],value.attempts.map((a:any)=>[a.title,a.name,a.student_no,a.status,a.late?'是':'否',a.score,a.max_score,(a.duration_seconds/60).toFixed(1),a.submitted_at]));
  }catch(e){if(!controller.signal.aborted)setExportError((e as Error).message);}
  finally{if(exportLoad.current===controller)setExportBusy(false);}
 }
 useEffect(()=>{const timer=setTimeout(()=>setFilterSearch(search),200);return()=>clearTimeout(timer);},[search]);
 async function load(){
  if(tab==='grades'||tab==='gradebook'||tab==='attendance')return;
  activeLoad.current?.abort();cancelDetails();
  const controller=new AbortController();activeLoad.current=controller;
  setError('');setExportError('');setPageBusy(false);setExportBusy(false);setAttemptPage(0);setStudentPage(0);setLoading(true);
  try{
   if(tab==='learning'){
    const params=new URLSearchParams({summary:'true',timezone:Intl.DateTimeFormat().resolvedOptions().timeZone});
    if(collection)params.set('collection_id',collection);
    if(chapter!==null)params.set('chapter',chapter);
    if(filterSearch.trim())params.set('search',filterSearch.trim());
    if(course)params.set('item_id',course);
    if(student)params.set('student_id',student);
    if(from)params.set('from',localDateStart(from));
    if(until)params.set('until',localDateEnd(until));
    const value=await request(`/classes/${classId}/statistics?${params}`,'GET',undefined,controller.signal);
    if(!controller.signal.aborted)setLearning(value);
   }else{
    const value=await request(`/classes/${classId}/assessment-statistics?${examParams()}`,'GET',undefined,controller.signal);
    if(!controller.signal.aborted)setExams(value);
   }
  }catch(e){if(!controller.signal.aborted)setError((e as Error).message);}
  finally{if(activeLoad.current===controller)setLoading(false);}
 }
 useEffect(()=>{void load();return()=>{activeLoad.current?.abort();cancelDetails();};},[classId,tab,collection,chapter,course,assessment,student,from,until,filterSearch,selectedOnly]);

 const collections=useMemo(()=>Array.from(new Map<string,string>((learning?.course_choices||[]).map((c:any)=>[String(c.collection_id),String(c.collection_name)] as [string,string])).entries()).map(([id,name])=>({id,name})),[learning]);
 const courses=learning?.courses||[];
 const students=learning?.students||[];
 const courseStats=courses;
 const incompleteStudents=students.filter((item:any)=>courses.length>0&&item.completed<courses.length);
 const participatingStudents=students.filter((item:any)=>item.started>0||item.active_seconds>0);
 const completionSlots=students.length*courses.length;
 const completionRate=completionSlots?students.reduce((sum:number,item:any)=>sum+item.completed,0)/completionSlots*100:0;
 const displayedStudents=onlyIncomplete?incompleteStudents:students;

 const attempts=exams?.attempts||[];
 const scoreSummary=exams?.scores;
 const distribution=scoreSummary?.distribution||[0,0,0,0,0];
 const allQuestionRows=(exams?.questions||[]) as any[];
 const questionRows=allQuestionRows.filter(q=>!questionType||q.type===questionType);
 const topicRows=(exams?.topics||[]) as any[];
 const javaRows=allQuestionRows.filter(q=>q.type==='java');
 const assessmentChoices=(exams?.assessment_choices||[]) as any[];
 const assessmentRows=((exams?.assessments||[]) as any[]).map(meta=>({
  ...meta,
  absent:Math.max(0,meta.expected_students-meta.submitted),
  submissionRate:meta.expected_students?meta.submitted/meta.expected_students*100:0,
  passRate:meta.pass_rate,
 }));
 const attemptCount=Number(exams?.attempt_count||0),attemptPages=Math.max(1,Math.ceil(attemptCount/attemptPageSize));
 const studentPages=Math.max(1,Math.ceil(displayedStudents.length/studentPageSize));
 const currentStudentPage=Math.min(studentPage,studentPages-1);

 const expectedTotal=assessmentRows.reduce((sum,row)=>sum+Number(row.expected_students||0),0);
 const submittedTotal=assessmentRows.reduce((sum,row)=>sum+row.submitted,0);
 const absentTotal=assessmentRows.reduce((sum,row)=>sum+row.absent,0);

 const navigation=<Tabs label="统计分类" value={tab} onChange={value=>{if(value===tab)return true;if(!navigationGuard.check()||gradeDirty&&!window.confirm('当前页面有未保存的修改，是否离开？'))return false;setTab(value);setSearch('');}} tabs={[{id:'learning',label:'学习统计'},...(manage?[{id:'exams',label:'作业、实验与考试统计'},...(!permissions||permissions.includes('class.grade_rules.read')?[{id:'grades',label:'综合成绩'}]:[]),...(!permissions||permissions.includes('class.gradebook.read')?[{id:'gradebook',label:'综合成绩册'}]:[])]:[]),...(attendanceEnabled?[{id:'attendance',label:'考勤统计'}]:[])]}/>;
 if(tab==='attendance')return <>{navigation}{attendanceEnabled&&<AttendanceStatistics classId={classId} manage={manage}/>}</>;
 if(tab==='grades'&&manage)return <>{navigation}<GradeCalculation classId={classId} onDirtyChange={changeGradeDirty} readOnly={!!permissions&&!permissions.includes('class.grade_rules.write')}/></>;
 if(tab==='gradebook'&&manage)return <>{navigation}<Gradebook classId={classId} permissions={permissions}/></>;
 return <>
  {navigation}
  <ErrorMessage message={error}/>
  <div className="section-actions"><h2>{tab==='learning'?'学习情况':'作答与评分情况'}</h2><button className="secondary" onClick={()=>void load()}>刷新数据</button></div>
  <section className="panel statistics-filters"><div className="section-actions"><button type="button" className="secondary filter-toggle" aria-expanded={filtersOpen} aria-controls="statistics-filter-fields" onClick={()=>setFiltersOpen(value=>!value)}>筛选条件{activeFilters?`（${activeFilters} 项）`:""} <span aria-hidden="true">{filtersOpen?"▴":"▾"}</span></button>{activeFilters>0&&<button type="button" className="text-button" onClick={clearFilters}>清除筛选</button>}</div><div id="statistics-filter-fields" hidden={!filtersOpen}>
   <div className="form-grid">
    <label>姓名或学号<input aria-label="姓名或学号" value={search} onChange={e=>{cancelDetails();setPageBusy(false);setExportBusy(false);setSearch(e.target.value);}} placeholder="搜索学生"/></label>
    {tab==='learning'?<>
     <label className="statistics-wide-filter">集合<select value={collection} onChange={e=>{setCollection(e.target.value);setChapter(null);setCourse('');}}><option value="">全部集合</option>{collections.map(value=><option key={value.id} value={value.id}>{value.name}</option>)}</select></label>
     <label>章节<select aria-label="章节" value={chapter===null?'':'chapter:'+chapter} onChange={e=>{setChapter(e.target.value===''?null:e.target.value.slice('chapter:'.length));setCourse('');}}><option value="">全部章节</option>{Array.from(new Set<string>((learning?.course_choices||[]).filter((c:any)=>!collection||c.collection_id===collection).map((c:any)=>c.chapter))).map(value=><option key={value} value={'chapter:'+value}>{value||'未分章节'}</option>)}</select></label>
     <label className="statistics-wide-filter">课程<select value={course} onChange={e=>setCourse(e.target.value)}><option value="">全部课程</option>{(learning?.course_choices||[]).filter((c:any)=>(!collection||c.collection_id===collection)&&(chapter===null||c.chapter===chapter)).map((c:any)=><option key={c.id} value={c.id}>{c.title}</option>)}</select></label>
     <label>学生<select aria-label="学生" value={student} onChange={e=>setStudent(e.target.value)}><option value="">全部学生</option>{(learning?.student_choices||[]).map((s:any)=><option key={s.id} value={s.id}>{s.name} {s.student_no}</option>)}</select></label>
     <label>学习活动开始日期<input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label>
     <label>学习活动结束日期<input type="date" value={until} onChange={e=>setUntil(e.target.value)}/></label>
     <label className="checkbox"><input type="checkbox" checked={onlyIncomplete} onChange={e=>{setOnlyIncomplete(e.target.checked);setStudentPage(0);}}/>仅显示未完成学生</label>
    </>:<>
     <label className="statistics-wide-filter">作业、实验或考试<select aria-label="作业、实验或考试" value={assessment} onChange={e=>setAssessment(e.target.value)}><option value="">全部</option>{assessmentChoices.map(a=><option key={a.id} value={a.id}>{a.title}</option>)}</select></label>
     <label>学生<select aria-label="学生" value={student} onChange={e=>setStudent(e.target.value)}><option value="">全部学生</option>{(exams?.student_choices||[]).map((s:any)=><option key={s.id} value={s.id}>{s.name} {s.student_no}</option>)}</select></label>
     <label>开始日期<input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label>
     <label>结束日期<input type="date" value={until} onChange={e=>setUntil(e.target.value)}/></label>
     <label>题型<select value={questionType} onChange={e=>setQuestionType(e.target.value)}><option value="">全部题型</option>{[['single','单项选择'],['multiple','多项选择'],['fill','填空'],['open','开放性答题'],['java','Java 编程']].map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
    </>}
   </div>
   {tab==='exams'&&<label className="checkbox"><input type="checkbox" checked={selectedOnly} onChange={e=>setSelectedOnly(e.target.checked)}/>按每项活动配置的最高成绩或最近一次成绩汇总</label>}
  </div></section>

  {(loading||search!==filterSearch)&&<Panel><p role="status">正在计算统计数据…</p></Panel>}
  {tab==='learning'&&learning&&!loading&&search===filterSearch&&!error&&<>
   <div className="summary statistics-summary"><div><strong>{courses.length}</strong><span>课程与资料</span></div><div><strong>{participatingStudents.length}</strong><span>参与人数</span></div><div><strong>{completionRate.toFixed(1)}</strong><span>完成率 %</span></div><div><strong>{incompleteStudents.length}</strong><span>未完成学生</span></div><div><strong>{Math.round(students.reduce((n:number,s:any)=>n+s.active_seconds,0)/60)}</strong><span>有效学习分钟</span></div></div>
   <div className="chart-grid"><Panel title="课程完成人数"><Chart label="每项课程的完成人数" option={axis(courseStats.map((c:any)=>c.title),courseStats.map((c:any)=>c.completed),'完成人数')}/></Panel><Panel title={from||until?"筛选时间内学习活动":"最近三十天学习活动"}><Chart label="每日有效学习分钟" option={{grid:{left:50,right:20,bottom:50},xAxis:{type:'category',data:learning.daily.map((d:any)=>d.date)},yAxis:{type:'value',name:'分钟'},series:[{name:'有效学习分钟',type:'line',smooth:true,data:learning.daily.map((d:any)=>Math.round(d.active_seconds/60)),areaStyle:{color:'#dbeafe'},itemStyle:{color:'#2563eb'}}]}}/></Panel></div>
   <Panel title={onlyIncomplete?"未完成名单":"学生学习明细"} actions={<button className="secondary" onClick={()=>csv(onlyIncomplete?'未完成名单':'学习统计',['姓名','学号','已完成','课程总数','有效分钟','最近活动'],displayedStudents.map((s:any)=>[s.name,s.student_no,s.completed,courses.length,(s.active_seconds/60).toFixed(1),s.last_active]))}>导出 CSV</button>}><p className="muted">{onlyIncomplete?'当前筛选下仍有学习项目未完成的学生':'按当前课程和学生筛选汇总'}</p><div className="table-scroll statistics-records"><table role="table" aria-label="学生学习明细"><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">姓名</th><th scope="col" role="columnheader">学号</th><th scope="col" role="columnheader">完成情况</th><th scope="col" role="columnheader">有效分钟</th><th scope="col" role="columnheader">最近活动</th></tr></thead><tbody role="rowgroup">{displayedStudents.slice(currentStudentPage*studentPageSize,(currentStudentPage+1)*studentPageSize).map((s:any)=><tr role="row" key={s.id}><td role="cell" data-label="姓名"><span aria-hidden="true" className="statistics-cell-label">姓名</span><UserIdentity name={s.name} username={s.username} assetId={s.avatar_asset_id} size={32}/></td><td role="cell" data-label="学号"><span aria-hidden="true" className="statistics-cell-label">学号</span>{s.student_no}</td><td role="cell" data-label="完成情况"><span aria-hidden="true" className="statistics-cell-label">完成情况</span>{s.completed} / {courses.length}</td><td role="cell" data-label="有效分钟"><span aria-hidden="true" className="statistics-cell-label">有效分钟</span>{(s.active_seconds/60).toFixed(1)}</td><td role="cell" data-label="最近活动"><span aria-hidden="true" className="statistics-cell-label">最近活动</span>{s.last_active?new Date(s.last_active).toLocaleString():'尚未学习'}</td></tr>)}</tbody></table></div><Pagination page={currentStudentPage} pages={studentPages} total={displayedStudents.length} pageSize={studentPageSize} onChange={setStudentPage} onPageSize={size=>{setStudentPageSize(size);setStudentPage(0);}}/>{!displayedStudents.length&&<Empty>{onlyIncomplete?'当前筛选下没有未完成学生。':'暂无学习记录。'}</Empty>}</Panel>
  </>}

  {tab==='exams'&&exams&&!loading&&search===filterSearch&&!error&&<>
   <div className="summary statistics-summary">
    <div><strong>{expectedTotal}</strong><span>预计提交</span></div>
    <div><strong>{expectedTotal?(submittedTotal/expectedTotal*100).toFixed(1):'—'}</strong><span>提交率 %</span></div>
    <div><strong>{absentTotal}</strong><span>缺交或缺考</span></div>
    <div><strong>{scoreSummary?.average!=null?Number(scoreSummary.average).toFixed(1):'—'}</strong><span>平均得分率 %</span></div>
    <div><strong>{scoreSummary?.pass_rate!=null?Number(scoreSummary.pass_rate).toFixed(1):'—'}</strong><span>及格率 %</span></div>
   </div>
   <div className="chart-grid">
    <Panel title="提交与缺交"><Chart label="各项活动提交和缺交人数" option={{grid:{left:50,right:20,bottom:80,top:30},legend:{data:['已提交','缺交或缺考']},xAxis:{type:'category',data:assessmentRows.map(row=>row.title),axisLabel:{rotate:25,width:100,overflow:'truncate'}},yAxis:{type:'value'},series:[{name:'已提交',type:'bar',stack:'total',data:assessmentRows.map(row=>row.submitted)},{name:'缺交或缺考',type:'bar',stack:'total',data:assessmentRows.map(row=>row.absent)}]}}/></Panel>
    <Panel title="得分率分布"><Chart label="得分率区间分布" option={axis(['低于60%','60–69%','70–79%','80–89%','90–100%'],distribution,'作答数')}/></Panel>
    <Panel title="考试行为记录"><Chart label="考试行为事件次数" option={axis(exams.events.map((e:any)=>({visibility_hidden:'切换至后台',visibility_visible:'返回页面',fullscreen_exit:'退出全屏',fullscreen_enter:'进入全屏',copy_blocked:'复制被阻止',paste_blocked:'粘贴被阻止',reconnected:'重新连接',device_conflict:'多会话冲突'} as any)[e.kind]||e.kind),exams.events.map((e:any)=>e.count),'次数')}/></Panel>
    <Panel title="题目平均得分率"><Chart label="每道题的平均得分率" option={axis(questionRows.map(q=>q.assessment_title+' · '+q.prompt),questionRows.map(q=>Math.round(q.rate*10)/10),'平均得分率 %')}/></Panel>
    <Panel title="知识点平均得分率"><Chart label="各知识点平均得分率" option={axis(topicRows.map(row=>row.topic),topicRows.map(row=>Math.round(row.rate*10)/10),'平均得分率 %')}/></Panel>
    <Panel title="Java 编程题通过率"><Chart label="Java 编程题通过率" option={axis(javaRows.map(row=>row.assessment_title+' · '+row.prompt),javaRows.map(row=>Math.round(Number(row.pass_rate||0)*10)/10),'通过率 %')}/></Panel>
    <Panel title="用时与成绩">{scoreSummary?.scored_count>(exams.scatter?.length||0)&&<p className="muted">显示 {exams.scatter.length} 份等距抽样作答，共 {scoreSummary.scored_count} 份已评分作答。</p>}<Chart label="作答分钟与得分率散点图" option={{grid:{left:50,right:25,bottom:45},xAxis:{name:'分钟',type:'value'},yAxis:{name:'得分率 %',type:'value',max:100},tooltip:{trigger:'item'},series:[{type:'scatter',symbolSize:10,data:exams.scatter||[],itemStyle:{color:'#2563eb'}}]}}/></Panel>
   </div>
   <Panel title="活动汇总" actions={<button className="secondary" onClick={()=>csv('活动统计',['活动','类型','预计提交','已提交','缺交或缺考','提交率','平均得分率','及格率'],assessmentRows.map(row=>[row.title,row.mode,row.expected_students,row.submitted,row.absent,row.submissionRate.toFixed(1),row.average?.toFixed(1)??'',row.passRate?.toFixed(1)??'']))}>导出活动 CSV</button>}><div className="table-scroll statistics-records"><table role="table" aria-label="活动汇总"><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">活动</th><th scope="col" role="columnheader">预计提交</th><th scope="col" role="columnheader">已提交</th><th scope="col" role="columnheader">缺交或缺考</th><th scope="col" role="columnheader">提交率</th><th scope="col" role="columnheader">平均得分率</th><th scope="col" role="columnheader">及格率</th></tr></thead><tbody role="rowgroup">{assessmentRows.map(row=><tr role="row" key={row.id}><td role="cell" data-label="活动"><span aria-hidden="true" className="statistics-cell-label">活动</span>{row.title}</td><td role="cell" data-label="预计提交"><span aria-hidden="true" className="statistics-cell-label">预计提交</span>{row.expected_students}</td><td role="cell" data-label="已提交"><span aria-hidden="true" className="statistics-cell-label">已提交</span>{row.submitted}</td><td role="cell" data-label="缺交或缺考"><span aria-hidden="true" className="statistics-cell-label">缺交或缺考</span>{row.absent}</td><td role="cell" data-label="提交率"><span aria-hidden="true" className="statistics-cell-label">提交率</span>{row.submissionRate.toFixed(1)}%</td><td role="cell" data-label="平均得分率"><span aria-hidden="true" className="statistics-cell-label">平均得分率</span>{row.average===null?'—':row.average.toFixed(1)+'%'}</td><td role="cell" data-label="及格率"><span aria-hidden="true" className="statistics-cell-label">及格率</span>{row.passRate===null?'—':row.passRate.toFixed(1)+'%'}</td></tr>)}</tbody></table></div></Panel>
   <Panel title="作答明细" actions={<button className="secondary" disabled={exportBusy||!attemptCount} onClick={()=>void exportAttempts()}>{exportBusy?'正在导出…':'导出 CSV'}</button>}><p className="muted">共 {attemptCount} 份作答</p><ErrorMessage message={exportError}/><div className="table-scroll statistics-records"><table role="table" aria-label="作答明细"><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">作业、实验或考试</th><th scope="col" role="columnheader">学生</th><th scope="col" role="columnheader">状态</th><th scope="col" role="columnheader">分数</th><th scope="col" role="columnheader">用时</th><th scope="col" role="columnheader">提交时间</th></tr></thead><tbody role="rowgroup">{attempts.map((a:any)=><tr role="row" key={a.id}><td role="cell" data-label="作业、实验或考试"><span aria-hidden="true" className="statistics-cell-label">作业、实验或考试</span>{a.title}</td><td role="cell" data-label="学生"><span aria-hidden="true" className="statistics-cell-label">学生</span><UserIdentity name={a.name} username={a.username} assetId={a.avatar_asset_id} size={32} detail={a.student_no}/></td><td role="cell" data-label="状态"><span aria-hidden="true" className="statistics-cell-label">状态</span>{({working:'作答中',submitted:'待评分',graded:'已评分'} as Record<string,string>)[a.status]||a.status}{a.late&&<small>迟交</small>}</td><td role="cell" data-label="分数"><span aria-hidden="true" className="statistics-cell-label">分数</span>{a.score??'待评分'} / {a.max_score}</td><td role="cell" data-label="用时"><span aria-hidden="true" className="statistics-cell-label">用时</span>{(a.duration_seconds/60).toFixed(1)} 分钟</td><td role="cell" data-label="提交时间"><span aria-hidden="true" className="statistics-cell-label">提交时间</span>{new Date(a.submitted_at).toLocaleString()}</td></tr>)}</tbody></table></div><Pagination page={attemptPage} pages={attemptPages} total={attemptCount} busy={pageBusy} pageSize={attemptPageSize} onChange={page=>void showAttemptPage(page)} onPageSize={changeAttemptPageSize}/>{pageBusy?<p role="status">正在读取作答明细…</p>:!attempts.length&&!exportError&&<Empty>当前筛选条件下暂无作答记录。</Empty>}</Panel>
   <Panel title="题目明细" actions={<button className="secondary" onClick={()=>csv('题目统计',['作业、实验或考试','题目','题型','知识点','已评分份数','平均得分率'],questionRows.map(q=>[q.assessment_title,q.prompt,q.type,(q.topics||[]).join('、'),q.count,q.rate.toFixed(1)]))}>导出题目 CSV</button>}><div className="table-scroll statistics-records"><table role="table" aria-label="题目明细"><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">作业、实验或考试 / 题目</th><th scope="col" role="columnheader">题型</th><th scope="col" role="columnheader">知识点</th><th scope="col" role="columnheader">已评分份数</th><th scope="col" role="columnheader">平均得分率</th></tr></thead><tbody role="rowgroup">{questionRows.map((q,index)=><tr role="row" key={q.assessment_id+':'+q.id+':'+index}><td role="cell" data-label="作业、实验或考试 / 题目"><span aria-hidden="true" className="statistics-cell-label">作业、实验或考试 / 题目</span>{q.prompt}<small>{q.assessment_title}</small></td><td role="cell" data-label="题型"><span aria-hidden="true" className="statistics-cell-label">题型</span>{({single:'单项选择',multiple:'多项选择',fill:'填空',open:'开放性答题',java:'Java 编程'} as Record<string,string>)[q.type]||q.type}</td><td role="cell" data-label="知识点"><span aria-hidden="true" className="statistics-cell-label">知识点</span>{(q.topics||[]).join('、')}</td><td role="cell" data-label="已评分份数"><span aria-hidden="true" className="statistics-cell-label">已评分份数</span>{q.count}</td><td role="cell" data-label="平均得分率"><span aria-hidden="true" className="statistics-cell-label">平均得分率</span>{q.rate.toFixed(1)}%</td></tr>)}</tbody></table></div></Panel>
  </>}
 </>;
}

function Pagination({page,pages,total,pageSize,busy=false,onChange,onPageSize}:{page:number;pages:number;total:number;pageSize:number;busy?:boolean;onChange:(page:number)=>void;onPageSize:(size:number)=>void}){
 return <nav className="workspace-pagination" aria-label="明细分页"><button type="button" className="secondary" disabled={busy||page<=0} onClick={()=>onChange(page-1)}>上一页</button><span className="muted" aria-live="polite">第 {page+1} / {pages} 页 · 共 {total} 条记录</span><button type="button" className="secondary" disabled={busy||page+1>=pages} onClick={()=>onChange(page+1)}>下一页</button><PageSizeSelect pageSize={pageSize} onPageSize={onPageSize}/></nav>;
}
