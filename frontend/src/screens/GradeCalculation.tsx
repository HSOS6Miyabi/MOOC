import {UserIdentity} from '../components/UserAvatar';
import {PageSizeSelect} from '../components/AdminTableTools';
import {usePersistentPageSize} from '../lib/usePersistentPageSize';
import {useContext,useEffect,useRef,useState} from 'react';
import {request,type ApiRequestPath} from '../lib/api';
import {Panel,Empty,ErrorMessage} from '../components/ui';
import {csv} from '../lib/export';
import {NavigationGuardContext} from '../lib/navigationGuard';

type Rules={weights:number[];absence:'zero'|'exclude';levels:{minimum:number;label:string}[]};
type Category={mode:string;average:number|null;graded:number;absent:number;pending:number};
type Student={attendance_expected?:number;attendance_present?:number;attendance_absent?:number;attendance_pct?:number|null;id:string;name:string;username?:string|null;avatar_asset_id?:string|null;student_no:string;categories:Category[];score:number|null;level:string|null;provisional:boolean};
const modes=['作业','实验','考试'];
const format=(n:number|null)=>n===null?'—':n.toFixed(2);

export default function GradeCalculation({classId,onDirtyChange,readOnly=false}:{classId:string;onDirtyChange:(dirty:boolean)=>void;readOnly?:boolean}){
 const [rules,setRules]=useState<Rules|null>(null),[saved,setSaved]=useState<Rules|null>(null),[items,setItems]=useState<Student[]>([]),[busy,setBusy]=useState(true),[dataReady,setDataReady]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[search,setSearch]=useState(''),[page,setPage]=useState(1),[total,setTotal]=useState(0),[exporting,setExporting]=useState(false);
 const [pageSize,setPageSize]=usePersistentPageSize('grade-calculation',50);
 const path=('/classes/'+classId+'/grade-calculation') as ApiRequestPath;
 const navigation=useContext(NavigationGuardContext),saveLock=useRef(false),activeRead=useRef<AbortController|null>(null),loadedClass=useRef(''),exportRequest=useRef<AbortController|null>(null);
 const pagePath=(targetPage=page,keyword=search)=>`${path}?view=page&limit=${pageSize}&offset=${(targetPage-1)*pageSize}&search=${encodeURIComponent(keyword.trim())}` as ApiRequestPath;
 type PageData={rules:Rules;items:Student[];total:number};
 useEffect(()=>navigation.register(()=>!saveLock.current),[navigation]);
 const dirty=JSON.stringify(rules)!==JSON.stringify(saved);
 useEffect(()=>{onDirtyChange(dirty);return()=>onDirtyChange(false);},[dirty,onDirtyChange]);
 useEffect(()=>{if(!dirty)return;const guard=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',guard);return()=>window.removeEventListener('beforeunload',guard);},[dirty]);
 async function load(refreshRules=false){
  activeRead.current?.abort();const controller=new AbortController();activeRead.current=controller;
  setBusy(true);setDataReady(false);setError('');
  try{const value=await request<PageData>(pagePath(),'GET',undefined,controller.signal);if(controller.signal.aborted)return;
   if(refreshRules||loadedClass.current!==classId){setRules(value.rules);setSaved(value.rules);loadedClass.current=classId;}
   setItems(value.items);setTotal(value.total);setDataReady(true);
   const last=Math.max(1,Math.ceil(value.total/pageSize));if(page>last)setPage(last);
  }catch(e){if(!controller.signal.aborted)setError((e as Error).message);}
  finally{if(!controller.signal.aborted)setBusy(false);}
 }
 useEffect(()=>{setRules(null);setSaved(null);setItems([]);setTotal(0);setPage(1);setSearch('');setNotice('');loadedClass.current='';setExporting(false);return()=>{activeRead.current?.abort();exportRequest.current?.abort();exportRequest.current=null;};},[classId]);
 useEffect(()=>{setDataReady(false);setBusy(true);const timer=window.setTimeout(()=>void load(),search?200:0);return()=>{window.clearTimeout(timer);activeRead.current?.abort();};},[classId,page,pageSize,search]);
 const rows=items;
 const pageCount=Math.max(1,Math.ceil(total/pageSize)),currentPage=Math.min(page,pageCount);
 async function exportGrades(){
  if(exporting||busy||!dataReady)return;const controller=new AbortController();exportRequest.current=controller;setExporting(true);setError('');
  try{const result=await request<PageData>(`${path}?view=export&search=${encodeURIComponent(search.trim())}` as ApiRequestPath,'GET',undefined,controller.signal);if(controller.signal.aborted)return;
   csv('综合成绩',['姓名','学号','考勤应到','出勤','缺勤','出勤率%',...modes,'综合成绩','等级','状态'],result.items.map(v=>[v.name,v.student_no,v.attendance_expected,v.attendance_present,v.attendance_absent,v.attendance_pct,...v.categories.map(c=>format(c.average)),format(v.score),v.level||'',v.provisional?'暂定':v.score===null?'暂无成绩':'已计算']));
  }catch(e){if(!controller.signal.aborted)setError((e as Error).message);}finally{if(exportRequest.current===controller){exportRequest.current=null;setExporting(false);}}
 }
 const valid=rules&&rules.weights.every(v=>Number.isFinite(v)&&v>=0&&v<=100)&&Math.abs(rules.weights.reduce((a,b)=>a+b,0)-100)<0.000001&&rules.levels.length>0&&rules.levels.at(-1)?.minimum===0&&rules.levels.every((v,i)=>v.label.trim()&&v.minimum>=0&&v.minimum<=100&&(i===0||rules.levels[i-1].minimum>v.minimum));
 async function save(){
  if(readOnly||!rules||!valid||busy||exporting||saveLock.current)return;saveLock.current=true;setBusy(true);setError('');setNotice('');
  try{
   await request(path,'PATCH',rules);setSaved(rules);setDataReady(false);
   try{const value=await request<PageData>(pagePath());setRules(value.rules);setSaved(value.rules);setItems(value.items);setTotal(value.total);setDataReady(true);}
   catch(e){setError('成绩规则已保存，但综合成绩刷新失败：'+(e as Error).message);}
   setNotice('成绩计算规则已保存。');
  }catch(e){setError((e as Error).message);}finally{saveLock.current=false;setBusy(false);}
 }
 return <><ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}
 <Panel title="成绩计算规则">{rules?<form onSubmit={e=>{e.preventDefault();void save();}}><fieldset className="settings-fields" disabled={busy||readOnly||exporting}><div className="form-grid">{modes.map((name,i)=><label key={name}>{name}权重（%）<input type="number" min="0" max="100" step="0.01" required value={rules.weights[i]} onChange={e=>setRules({...rules,weights:rules.weights.map((v,j)=>i===j?Number(e.target.value):v)})}/></label>)}<label>缺交、缺考处理<select value={rules.absence} onChange={e=>setRules({...rules,absence:e.target.value as Rules['absence']})}><option value="zero">截止后按零分计算</option><option value="exclude">不计入平均成绩</option></select></label></div>
 <p className="muted">权重合计 {rules.weights.reduce((a,b)=>a+b,0).toFixed(2)}%。每类考核先按百分制计算平均成绩，再按权重汇总。有待评分或尚未截止的考核时，综合成绩标为暂定。</p>
 <h3>等级转换</h3><div className="grade-level-editor">{rules.levels.map((level,i)=><div key={i} className="grade-level-row"><label>等级<input aria-label={'等级 '+(i+1)} required maxLength={20} value={level.label} onChange={e=>setRules({...rules,levels:rules.levels.map((v,j)=>i===j?{...v,label:e.target.value}:v)})}/></label><label>最低分数（含）<input aria-label={'等级下限 '+(i+1)} type="number" min={0} max={100} step="0.01" required value={level.minimum} onChange={e=>setRules({...rules,levels:rules.levels.map((v,j)=>i===j?{...v,minimum:Number(e.target.value)}:v)})}/></label><button type="button" className="text-button" aria-label={'移除等级 '+(i+1)} disabled={rules.levels.length===1} onClick={()=>setRules({...rules,levels:rules.levels.filter((_,j)=>i!==j)})}>移除</button></div>)}</div><button type="button" className="secondary" disabled={rules.levels.length>=20} onClick={()=>setRules({...rules,levels:[{label:'新等级',minimum:100},...rules.levels]})}>添加等级</button><p className="muted">等级下限须从高到低排列，最低等级下限为 0。</p></fieldset>
 {!readOnly&&<div className="actions"><button type="button" className="secondary" disabled={busy||exporting||!dirty} onClick={()=>setRules(saved)}>取消修改</button><button disabled={busy||exporting||!dirty||!valid}>保存成绩规则</button></div>}</form>:<p className="muted">{busy?'正在加载…':'未能读取成绩规则，请点击刷新重试。'}</p>}</Panel>
 <Panel title="综合成绩"><div className="admin-filter-form grade-calculation-filters"><label>搜索学生<input aria-label="搜索学生" placeholder="姓名、学号或账号" value={search} onChange={e=>{setSearch(e.target.value);setPage(1);}} maxLength={200} disabled={saveLock.current||exporting}/></label><button className="secondary" disabled={busy||exporting} onClick={()=>{if(!dirty||window.confirm('放弃未保存的成绩规则？'))void load(true);}}>刷新</button><button className="secondary" disabled={busy||exporting||!dataReady||!total} onClick={()=>void exportGrades()}>{exporting?'正在导出…':'导出 CSV'}</button></div>
 {!dataReady?<p className="muted" role="status">{busy?'正在读取综合成绩…':'综合成绩尚未读取，请点击刷新重试。'}</p>:!rows.length?<Empty>{search?'没有符合搜索条件的学生。':'暂无学生成绩。'}</Empty>:<div className="table-scroll" role="region" aria-label="综合成绩表" tabIndex={0}><table className="responsive-record-table" role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">学生 / 学号</th><th role="columnheader" scope="col">出勤率</th>{modes.map(v=><th role="columnheader" scope="col" key={v}>{v}</th>)}<th role="columnheader" scope="col">综合成绩</th><th role="columnheader" scope="col">等级</th><th role="columnheader" scope="col">状态</th></tr></thead><tbody role="rowgroup">{rows.map(v=><tr key={v.id} role="row"><td role="cell" data-label="学生 / 学号"><UserIdentity name={v.name} username={v.username} assetId={v.avatar_asset_id} size={32} detail={v.student_no}/></td><td role="cell" data-label="出勤率">{v.attendance_pct==null?'—':format(v.attendance_pct)+'%'}{v.attendance_expected?<small>{v.attendance_present} / {v.attendance_expected}</small>:null}</td>{v.categories.map((c,i)=><td key={c.mode} role="cell" data-label={modes[i]??c.mode}>{format(c.average)}<small>已评 {c.graded} · 缺考 {c.absent} · 待定 {c.pending}</small></td>)}<td role="cell" data-label="综合成绩">{format(v.score)}</td><td role="cell" data-label="等级">{v.level||'—'}</td><td role="cell" data-label="状态">{v.provisional?'暂定':v.score===null?'暂无成绩':'已计算'}</td></tr>)}</tbody></table></div>}<div className="workspace-pagination" role="navigation" aria-label="综合成绩分页"><button type="button" className="secondary" disabled={!dataReady||busy||exporting||currentPage<=1} onClick={()=>setPage(currentPage-1)}>上一页</button><span aria-live="polite">{currentPage} / {pageCount} 页 · {total} 人</span><button type="button" className="secondary" disabled={!dataReady||busy||exporting||currentPage>=pageCount} onClick={()=>setPage(currentPage+1)}>下一页</button><PageSizeSelect pageSize={pageSize} onPageSize={size=>{setPageSize(size);setPage(1);}} disabled={saveLock.current||exporting}/></div></Panel></>;
}
