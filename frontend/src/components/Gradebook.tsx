import {UserIdentity} from './UserAvatar';
import {PageSizeSelect} from './AdminTableTools';
import {usePersistentPageSize} from '../lib/usePersistentPageSize';
import {useEffect,useRef,useState} from 'react';
import {request,type ApiRequestPath} from '../lib/api';
import {csv} from '../lib/export';
import {Panel,ErrorMessage,Empty} from '../components/ui';
type Activity={id:string;title:string;mode:'homework'|'lab'|'exam';max_score:number};
type Grade={score:number|null;max_score:number;status:string;evaluation_score?:number|null};
type Student={attendance_expected?:number;attendance_present?:number;attendance_absent?:number;attendance_pct?:number|null;id:string;username:string;display_name:string;avatar_asset_id?:string|null;student_no:string;grades:Record<string,Grade>;total_score:number|null;graded_max_score:number|null;graded_count:number;learning_completed:number};
type Data={activities:Activity[];students:Student[];learning_total:number;total:number};
type CalculatedStudent={id:string;score:number|null;level:string|null;provisional:boolean};
const modes={homework:'作业',lab:'实验',exam:'考试'};
const number=(n:number)=>Number(n.toFixed(2));
function gradeText(grade?:Grade){return !grade?'未提交':grade.status!=='graded'||grade.score===null?'待评分':number(grade.score)+' / '+number(grade.max_score);}
function evaluationText(grade?:Grade){return grade?.evaluation_score==null?'':'综合评价 '+number(grade.evaluation_score)+' / 100';}
export default function Gradebook({classId,permissions}:{classId:string;permissions?:string[]}){
 const canCalculate=!permissions||permissions.includes('class.grade_rules.read');
 const [weightedError,setWeightedError]=useState('');
 const [data,setData]=useState<Data|null>(null),[calculated,setCalculated]=useState<Record<string,CalculatedStudent>>({}),[error,setError]=useState(''),[loading,setLoading]=useState(true),[revision,setRevision]=useState(0),[search,setSearch]=useState(''),[mode,setMode]=useState(''),[page,setPage]=useState(1),[exporting,setExporting]=useState(false);
 const [pageSize,setPageSize]=usePersistentPageSize('gradebook',50);
 const exportRequest=useRef<AbortController|null>(null);
 const query=(view:'page'|'export')=>`?view=${view}&search=${encodeURIComponent(search.trim())}`+(view==='page'?`&offset=${(page-1)*pageSize}&limit=${pageSize}`:'');
 useEffect(()=>{setPage(1);setSearch('');setExporting(false);return()=>{exportRequest.current?.abort();exportRequest.current=null;};},[classId]);
 useEffect(()=>{
  const abort=new AbortController();
  setLoading(true);setError('');setWeightedError('');setData(null);setCalculated({});
  const timer=window.setTimeout(()=>{
   const suffix=query('page');
   const loadGrades=request<Data>(`/classes/${classId}/gradebook${suffix}` as ApiRequestPath,'GET',undefined,abort.signal);
   const loadWeighted=canCalculate?request<{items:CalculatedStudent[]}>(`/classes/${classId}/grade-calculation${suffix}` as ApiRequestPath,'GET',undefined,abort.signal):Promise.resolve({items:[] as CalculatedStudent[]});
   void Promise.allSettled([loadGrades,loadWeighted]).then(([grades,weighted])=>{
    if(abort.signal.aborted)return;
    if(grades.status==='fulfilled'){
     setData(grades.value);const last=Math.max(1,Math.ceil(grades.value.total/pageSize));if(page>last)setPage(last);
    }else setError((grades.reason as Error).message);
    if(weighted.status==='fulfilled')setCalculated(Object.fromEntries(weighted.value.items.map(item=>[item.id,item])));
    else setWeightedError('综合成绩读取失败：'+(weighted.reason as Error).message);
    setLoading(false);
   });
  },search?200:0);
  return()=>{window.clearTimeout(timer);abort.abort();};
 },[classId,revision,canCalculate,page,pageSize,search]);
 const activities=data?.activities.filter(x=>!mode||x.mode===mode)||[];
 const students=data?.students||[];
 const pageCount=Math.max(1,Math.ceil((data?.total||0)/pageSize)),visiblePage=Math.min(page,pageCount);
 const total=(student:Student)=>student.total_score===null?'未评分':number(student.total_score)+' / '+number(student.graded_max_score??0);
 const weightedScore=(student:Student)=>calculated[student.id]?.score==null?'—':number(calculated[student.id].score!);
 const weightedStatus=(student:Student)=>weightedError?'暂时无法读取':calculated[student.id]?.score==null?'暂无成绩':calculated[student.id].provisional?'暂定':'已确定';
 async function exportCsv(){
  if(exporting||loading||!data)return;
  const controller=new AbortController();exportRequest.current?.abort();exportRequest.current=controller;setExporting(true);
  try{
   const suffix=query('export');
   const [grades,weighted]=await Promise.allSettled([
    request<Data>(`/classes/${classId}/gradebook${suffix}` as ApiRequestPath,'GET',undefined,controller.signal),
    canCalculate?request<{items:CalculatedStudent[]}>(`/classes/${classId}/grade-calculation${suffix}` as ApiRequestPath,'GET',undefined,controller.signal):Promise.resolve({items:[] as CalculatedStudent[]})
   ]);
   if(controller.signal.aborted)return;
   if(grades.status==='rejected')throw grades.reason;
   const result=grades.value,columns=result.activities.filter(a=>!mode||a.mode===mode);
   const weightedRows:Record<string,CalculatedStudent>=weighted.status==='fulfilled'?Object.fromEntries(weighted.value.items.map(item=>[item.id,item])):{};
   if(weighted.status==='rejected')setWeightedError('综合成绩导出失败：'+(weighted.reason as Error).message);
   csv('综合成绩册',['姓名','学号','账号','学习完成情况','考勤应到','出勤','缺勤','出勤率%',...columns.map(a=>modes[a.mode]+'：'+a.title),'已评分总分（全部活动）','已评分活动数',...(canCalculate?['加权综合成绩','等级','综合成绩状态']:[])],result.students.map(s=>{
    const value=weightedRows[s.id];
    return [s.display_name,s.student_no,s.username,s.learning_completed+'/'+result.learning_total,s.attendance_expected,s.attendance_present,s.attendance_absent,s.attendance_pct,...columns.map(a=>[gradeText(s.grades[a.id]),evaluationText(s.grades[a.id])].filter(Boolean).join('；')),total(s),s.graded_count,...(canCalculate?[value?.score==null?'—':number(value.score),value?.level??'',weighted.status==='rejected'?'暂时无法读取':value?.score==null?'暂无成绩':value.provisional?'暂定':'已确定']:[])];
   }));
  }catch(e){if(!controller.signal.aborted)setError('成绩导出失败：'+(e as Error).message);}
  finally{if(exportRequest.current===controller){exportRequest.current=null;setExporting(false);}}
 }
 return <Panel title="综合成绩册">
  <p className="muted">按活动设置选取有效作答成绩；总分仅汇总已评分的活动，学习完成情况与已结束考勤的出勤率单独显示。{canCalculate?'加权综合成绩采用教学班的成绩计算规则。':''}</p>
  <div className="admin-filter-form"><label>搜索学生<input value={search} onChange={e=>{setSearch(e.target.value);setPage(1);}} maxLength={200} disabled={exporting} placeholder="姓名、学号或账号"/></label><label>活动类型<select aria-label="活动类型" disabled={exporting} value={mode} onChange={e=>setMode(e.target.value)}><option value="">全部</option>{Object.entries(modes).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label><button type="button" className="secondary" disabled={loading||exporting} onClick={()=>setRevision(v=>v+1)}>刷新</button><button type="button" className="secondary" disabled={!data||loading||exporting||!data.total} onClick={()=>void exportCsv()}>{exporting?'正在导出…':'导出 CSV'}</button></div>
  <ErrorMessage message={error}/>{canCalculate&&<ErrorMessage message={weightedError}/>} {loading&&!data?<p role="status">正在读取成绩…</p>:!students.length?<Empty>{error?'暂时无法读取成绩，请刷新重试。':'暂无学生成绩。'}</Empty>:<div className="table-scroll academic-gradebook" tabIndex={0} role="region" aria-label="综合成绩表"><table><thead><tr><th>学生</th><th>学习完成</th><th>出勤 / 应到</th><th>出勤率</th>{activities.map(a=><th key={a.id}><small>{modes[a.mode]}</small><div>{a.title}</div></th>)}<th>已评分总分（全部活动）</th><th>已评分活动数</th>{canCalculate&&<><th>加权综合成绩</th><th>等级</th></>}</tr></thead><tbody>{students.map(s=><tr key={s.id}><td><UserIdentity name={s.display_name} username={s.username} assetId={s.avatar_asset_id} size={32} detail={s.student_no}/></td><td>{s.learning_completed} / {data?.learning_total}</td><td>{s.attendance_expected?`${s.attendance_present} / ${s.attendance_expected}`:'—'}</td><td>{s.attendance_pct==null?'—':number(s.attendance_pct)+'%'}</td>{activities.map(a=><td key={a.id}>{gradeText(s.grades[a.id])}{evaluationText(s.grades[a.id])&&<small>{evaluationText(s.grades[a.id])}</small>}</td>)}<td>{total(s)}</td><td>{s.graded_count} / {data?.activities.length}</td>{canCalculate&&<><td><strong>{weightedScore(s)}</strong><small>{weightedStatus(s)}</small></td><td>{calculated[s.id]?.level||'—'}</td></>}</tr>)}</tbody></table></div>}
  <div className="workspace-pagination" role="navigation" aria-label="综合成绩册分页"><button type="button" className="secondary" disabled={visiblePage<=1||loading||exporting} onClick={()=>setPage(visiblePage-1)}>上一页</button><span aria-live="polite">{visiblePage} / {pageCount} 页 · {data?.total??0} 名学生</span><button type="button" className="secondary" disabled={visiblePage>=pageCount||loading||exporting} onClick={()=>setPage(visiblePage+1)}>下一页</button><PageSizeSelect pageSize={pageSize} onPageSize={size=>{setPageSize(size);setPage(1);}} disabled={exporting}/></div>
 </Panel>;
}
