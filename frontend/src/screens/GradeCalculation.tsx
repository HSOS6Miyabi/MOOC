import {useEffect,useState} from 'react';
import {request,type ApiRequestPath} from '../lib/api';
import {Panel,Empty,ErrorMessage} from '../components/ui';
import {csv} from '../lib/export';

type Rules={weights:number[];absence:'zero'|'exclude';levels:{minimum:number;label:string}[]};
type Category={mode:string;average:number|null;graded:number;absent:number;pending:number};
type Student={id:string;name:string;student_no:string;categories:Category[];score:number|null;level:string|null;provisional:boolean};
const modes=['作业','实验','考试'];
const format=(n:number|null)=>n===null?'—':n.toFixed(2);

export default function GradeCalculation({classId}:{classId:string}){
 const [rules,setRules]=useState<Rules|null>(null),[saved,setSaved]=useState<Rules|null>(null),[items,setItems]=useState<Student[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[search,setSearch]=useState('');
 const path=('/classes/'+classId+'/grade-calculation') as ApiRequestPath;
 const dirty=JSON.stringify(rules)!==JSON.stringify(saved);
 async function load(signal?:AbortSignal){
  setBusy(true);setError('');
  try{const value=await request<{rules:Rules;items:Student[]}>(path,'GET',undefined,signal);if(signal?.aborted)return;setRules(value.rules);setSaved(value.rules);setItems(value.items);}
  catch(e){if(!signal?.aborted)setError((e as Error).message);}
  finally{if(!signal?.aborted)setBusy(false);}
 }
 useEffect(()=>{const controller=new AbortController();void load(controller.signal);return()=>controller.abort();},[classId]);
 const rows=items.filter(v=>(v.name+' '+v.student_no).toLowerCase().includes(search.trim().toLowerCase()));
 const valid=rules&&rules.weights.every(v=>Number.isFinite(v)&&v>=0&&v<=100)&&Math.abs(rules.weights.reduce((a,b)=>a+b,0)-100)<0.000001&&rules.levels.length>0&&rules.levels.at(-1)?.minimum===0&&rules.levels.every((v,i)=>v.label.trim()&&v.minimum>=0&&v.minimum<=100&&(i===0||rules.levels[i-1].minimum>v.minimum));
 async function save(){
  if(!rules||!valid)return;setBusy(true);setError('');setNotice('');
  try{await request(path,'PATCH',rules);await load();setNotice('成绩计算规则已保存。');}catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 return <><ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}
 <Panel title="成绩计算规则">{rules?<form onSubmit={e=>{e.preventDefault();void save();}}><fieldset className="settings-fields" disabled={busy}><div className="form-grid">{modes.map((name,i)=><label key={name}>{name}权重（%）<input type="number" min="0" max="100" step="0.01" required value={rules.weights[i]} onChange={e=>setRules({...rules,weights:rules.weights.map((v,j)=>i===j?Number(e.target.value):v)})}/></label>)}<label>缺交、缺考处理<select value={rules.absence} onChange={e=>setRules({...rules,absence:e.target.value as Rules['absence']})}><option value="zero">截止后按零分计算</option><option value="exclude">不计入平均成绩</option></select></label></div>
 <p className="muted">权重合计 {rules.weights.reduce((a,b)=>a+b,0).toFixed(2)}%。每类考核先按百分制计算平均成绩，再按权重汇总。有待评分或尚未截止的考核时，综合成绩标为暂定。</p>
 <h3>等级转换</h3><div className="table-scroll"><table><thead><tr><th>等级</th><th>最低分数（含）</th><th>操作</th></tr></thead><tbody>{rules.levels.map((level,i)=><tr key={i}><td><input aria-label={'等级 '+(i+1)} required maxLength={20} value={level.label} onChange={e=>setRules({...rules,levels:rules.levels.map((v,j)=>i===j?{...v,label:e.target.value}:v)})}/></td><td><input aria-label={'等级下限 '+(i+1)} type="number" min={0} max={100} step="0.01" value={level.minimum} onChange={e=>setRules({...rules,levels:rules.levels.map((v,j)=>i===j?{...v,minimum:Number(e.target.value)}:v)})}/></td><td><button type="button" className="text-button" disabled={rules.levels.length===1} onClick={()=>setRules({...rules,levels:rules.levels.filter((_,j)=>i!==j)})}>移除</button></td></tr>)}</tbody></table></div><button type="button" className="secondary" disabled={rules.levels.length>=20} onClick={()=>setRules({...rules,levels:[{label:'新等级',minimum:100},...rules.levels]})}>添加等级</button><p className="muted">等级下限须从高到低排列，最低等级下限为 0。</p></fieldset>
 <div className="actions"><button type="button" className="secondary" disabled={busy||!dirty} onClick={()=>setRules(saved)}>取消修改</button><button disabled={busy||!dirty||!valid}>保存成绩规则</button></div></form>:<p className="muted">{busy?'正在加载…':'暂无成绩规则'}</p>}</Panel>
 <Panel title="综合成绩"><div className="section-actions"><input aria-label="搜索学生" placeholder="搜索姓名或学号" value={search} onChange={e=>setSearch(e.target.value)}/><button className="secondary" disabled={busy} onClick={()=>{if(!dirty||window.confirm('放弃未保存的成绩规则？'))void load();}}>刷新</button><button className="secondary" disabled={!rows.length} onClick={()=>csv('综合成绩',['姓名','学号',...modes,'综合成绩','等级','状态'],rows.map(v=>[v.name,v.student_no,...v.categories.map(c=>format(c.average)),format(v.score),v.level||'',v.provisional?'暂定':'已计算']))}>导出 CSV</button></div>
 {!rows.length?<Empty>暂无学生成绩。</Empty>:<div className="table-scroll"><table><thead><tr><th>学生 / 学号</th>{modes.map(v=><th key={v}>{v}</th>)}<th>综合成绩</th><th>等级</th><th>状态</th></tr></thead><tbody>{rows.map(v=><tr key={v.id}><td><strong>{v.name}</strong><small>{v.student_no}</small></td>{v.categories.map(c=><td key={c.mode}>{format(c.average)}<small>已评 {c.graded} · 缺考 {c.absent} · 待定 {c.pending}</small></td>)}<td>{format(v.score)}</td><td>{v.level||'—'}</td><td>{v.provisional?'暂定':v.score===null?'暂无成绩':'已计算'}</td></tr>)}</tbody></table></div>}</Panel></>;
}
