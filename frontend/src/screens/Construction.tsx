import {useEffect,useState} from 'react';
import {Download,Plus,RefreshCw} from 'lucide-react';
import {request,type ApiRequestPath} from '../lib/api';
import {csv} from '../lib/export';
import {Panel,ErrorMessage,Empty} from '../components/ui';

const kinds:Record<string,string>={knowledge:'知识点',problem:'基本问题',ability:'能力点',learning_task:'阶梯学习任务',ai_practice:'AI 实践任务',faq:'高频问题与参考答案',scene:'智慧教学场景',simulation:'虚拟仿真实践',digital_video:'数字教师视频',training:'教师培训',resource_task:'团队资源建设任务',research:'公开课与教研活动',case:'典型教学案例',application_case:'典型应用场景案例',syllabus:'教学大纲',teaching_plan:'教案',report:'学情分析报告'};
const levels:Record<string,string>={know:'了解',understand:'理解',master:'掌握',apply:'应用'};
type RecordItem={kind:string;title:string;reference:string;notes:string;level:string;resource_ids:string[]};
type Metric={key:string;label:string;actual:number;target:number;source:string;description:string;met:boolean};
type Snapshot={profile:{credits:number|null;strict:boolean;version:number;records:RecordItem[]};metrics:Metric[];resources:{id:string;title:string;collection:string;kind:string;duration:number|null}[];tags:{topic:string;count:number}[];knowledge:{title:string;question_count:number;resource_count:number;learning_path_registered:boolean}[];unknown_video_count:number};
const blank=(kind='knowledge'):RecordItem=>({kind,title:'',reference:'',notes:'',level:'understand',resource_ids:[]});
const fmt=(n:number)=>Number(n.toFixed(2)).toLocaleString();

export default function Construction({classId}:{classId:string}){
 const endpoint=('/classes/'+classId+'/construction') as ApiRequestPath;
 const [data,setData]=useState<Snapshot|null>(null),[credits,setCredits]=useState(''),[strict,setStrict]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[filter,setFilter]=useState(''),[search,setSearch]=useState(''),[draft,setDraft]=useState<RecordItem|null>(null),[index,setIndex]=useState(-1),[resourceSearch,setResourceSearch]=useState(''),[page,setPage]=useState(1);
 const accept=(value:Snapshot)=>{setData(value);setCredits(value.profile.credits===null?'':String(value.profile.credits));setStrict(value.profile.strict);};
 async function load(){setBusy(true);setError('');try{accept(await request<Snapshot>(endpoint));}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 useEffect(()=>{void load();},[classId]);
 async function save(records:RecordItem[],message:string){
  if(!data)return false;
  const value=Number(credits);
  if(!Number.isFinite(value)||value<=0||value>30){setError('请先填写有效的课程学分。');return false;}
  setBusy(true);setError('');setNotice('');
  try{accept(await request<Snapshot>(endpoint,'PATCH',{version:data.profile.version,credits:value,strict,records}));setNotice(message);return true;}catch(e){setError((e as Error).message);return false;}finally{setBusy(false);}
 }
 function exportMetrics(){if(!data)return;csv('课程建设指标',['指标','已达到数量','目标','数据来源','状态','说明'],data.metrics.map(m=>[m.label,m.actual,m.target,m.source==='automatic'?'平台自动统计':'教师登记',m.target<=0?'待配置':m.met?'数量达到目标':'未达到',m.description]));}
 function exportRecords(){if(!data)return;csv('课程建设记录',['类别','名称','掌握层级','参考位置','说明','关联资源编号','关联试题数'],data.profile.records.map(r=>[kinds[r.kind],r.title,r.kind==='knowledge'?levels[r.level]:'',r.reference,r.notes,r.resource_ids.join('、'),data.knowledge.find(k=>r.kind==='knowledge'&&k.title===r.title)?.question_count??'']));}
 async function importTags(){if(!data)return;const existing=new Set(data.profile.records.filter(r=>r.kind==='knowledge').map(r=>r.title.toLowerCase()));const additions=data.tags.filter(t=>{const key=t.topic.toLowerCase();if(existing.has(key))return false;existing.add(key);return true;}).map(t=>({...blank(),title:t.topic}));if(!additions.length){setNotice('题库标签均已登记。');return;}if(window.confirm('将 '+additions.length+' 个题库标签登记为知识点？请随后补充资源与学习路径。'))await save([...data.profile.records,...additions],'已导入知识点标签。');}
 const filtered=data?.profile.records.map((r,i)=>({...r,index:i})).filter(r=>(!filter||filter===r.kind)&&(r.title+' '+r.reference+' '+r.notes).toLowerCase().includes(search.toLowerCase()))||[];
 const pages=Math.max(1,Math.ceil(filtered.length/30));
 const auto=data?.metrics.filter(m=>m.source==='automatic'&&m.target>0)||[];
 const registry=data?.metrics.filter(m=>m.source==='registry'&&m.target>0)||[];
 return <>
  <ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}
  <Panel title="教学建设指标管理"><p className="muted">按《智慧课程建设方案》设置课程学分、统计课程资源及题库关联，并登记建设成果。每个教学班独立保存建设记录。</p>
   <form onSubmit={e=>{e.preventDefault();if(data)void save(data.profile.records,'建设标准已保存。');}}><div className="form-grid"><label>课程学分<input required type="number" min={0.1} max={30} step="any" value={credits} onChange={e=>setCredits(e.target.value)}/></label><label>知识点建设标准<select value={strict?'strict':'normal'} onChange={e=>setStrict(e.target.value==='strict')}><option value="normal">常规：每学分至少 50 个</option><option value="strict">较高标准：每学分至少 80 个</option></select></label></div><div className="actions workspace-actions"><button type="submit" disabled={busy||!data}>保存建设标准</button><button type="button" className="secondary" disabled={busy} onClick={()=>void load()}><RefreshCw size={15}/>刷新统计</button><button type="button" className="secondary" disabled={!data} onClick={exportMetrics}><Download size={15}/>导出指标</button></div></form>
  </Panel>
  {data&&<>
   <Panel title="建设情况总览">
    <div className="workspace-metrics"><div><small>自动统计达到目标</small><strong>{auto.filter(m=>m.met).length} / {auto.length}</strong></div><div><small>登记数量达到目标</small><strong>{registry.filter(m=>m.met).length} / {registry.length}</strong></div><div><small>已登记知识点</small><strong>{data.knowledge.length}</strong></div><div><small>待获取时长的视频</small><strong>{data.unknown_video_count}</strong></div></div>
    <p className="muted">教师登记的数量需要结合实际教学成果审核；图谱关系、学习任务解锁及虚拟仿真功能需分别检查。课程资源包含已关联的未发布集合。</p>
    <div className="metric-grid">{data.metrics.map(m=><div className="metric-item" key={m.key}><div className="section-actions"><strong>{m.label}</strong><span className={'workspace-status '+(m.target<=0?'neutral':m.met?'success':'warning')}>{m.target<=0?'待配置':m.met?'达到数量':'待建设'}</span></div><div className="metric-number">{fmt(m.actual)} <small>/ {m.target>0?fmt(m.target):'未设置'}</small></div><progress max={m.target||1} value={Math.min(m.actual,m.target||1)} aria-label={m.label}/><small className="muted">{m.source==='automatic'?'平台统计':'教师登记'} · {m.description}</small></div>)}</div>
   </Panel>
   <Panel title="建设记录与资源关联">
    <div className="actions workspace-actions"><button type="button" disabled={busy} onClick={()=>{setIndex(-1);setDraft(blank(filter||'knowledge'));setResourceSearch('');}}><Plus size={16}/>添加建设记录</button><button type="button" className="secondary" disabled={busy} onClick={()=>void importTags()}>从题库标签导入知识点</button><button type="button" className="secondary" onClick={exportRecords}><Download size={16}/>导出建设清单</button></div>
    {draft&&<form className="workspace-apply" onSubmit={async e=>{e.preventDefault();const rows=[...data.profile.records];if(index<0)rows.push(draft);else rows[index]=draft;if(await save(rows,'建设记录已保存。')){setDraft(null);setIndex(-1);setPage(1);}}}>
     <h3>{index<0?'添加建设记录':'编辑建设记录'}</h3><div className="form-grid"><label>类别<select value={draft.kind} onChange={e=>setDraft({...draft,kind:e.target.value})}>{Object.entries(kinds).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label><label>名称<input required maxLength={200} value={draft.title} onChange={e=>setDraft({...draft,title:e.target.value})}/></label></div>
     {draft.kind==='knowledge'&&<label>掌握层级<select value={draft.level} onChange={e=>setDraft({...draft,level:e.target.value})}>{Object.entries(levels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>}
     <label>{draft.kind==='knowledge'?'学习路径位置':'成果位置、参考答案或活动记录'}<textarea rows={3} maxLength={2000} value={draft.reference} onChange={e=>setDraft({...draft,reference:e.target.value})}/></label><label>说明<textarea rows={3} maxLength={4000} value={draft.notes} onChange={e=>setDraft({...draft,notes:e.target.value})}/></label>
     <details className="workspace-details"><summary>关联课程资源（{draft.resource_ids.length} 项）</summary><label>搜索资源<input value={resourceSearch} onChange={e=>setResourceSearch(e.target.value)}/></label><div className="workspace-checklist">{data.resources.filter(r=>(r.title+' '+r.collection).toLowerCase().includes(resourceSearch.toLowerCase())).map(r=><label className="checkbox" key={r.id}><input type="checkbox" checked={draft.resource_ids.includes(r.id)} disabled={!draft.resource_ids.includes(r.id)&&draft.resource_ids.length>=100} onChange={e=>setDraft({...draft,resource_ids:e.target.checked?[...draft.resource_ids,r.id]:draft.resource_ids.filter(id=>id!==r.id)})}/>{r.title} · {r.collection}</label>)}</div></details>
     <div className="actions"><button type="button" className="secondary" disabled={busy} onClick={()=>setDraft(null)}>取消</button><button type="submit" disabled={busy}>保存建设记录</button></div>
    </form>}
    <div className="form-grid"><label>记录类别<select value={filter} onChange={e=>{setFilter(e.target.value);setPage(1);}}><option value="">全部</option>{Object.entries(kinds).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label><label>查找记录<input placeholder="名称或说明" value={search} onChange={e=>{setSearch(e.target.value);setPage(1);}}/></label></div>
    {!filtered.length?<Empty>暂无符合条件的建设记录。</Empty>:<div className="table-scroll" tabIndex={0} role="region" aria-label="建设记录表"><table><thead><tr><th>名称 / 类别</th><th>关联试题</th><th>关联资源</th><th>参考位置</th><th>操作</th></tr></thead><tbody>{filtered.slice((Math.min(page,pages)-1)*30,Math.min(page,pages)*30).map(r=>{const k=r.kind==='knowledge'?data.knowledge.find(k=>k.title===r.title):undefined;return <tr key={r.index}><td><strong>{r.title}</strong><small>{kinds[r.kind]}{r.kind==='knowledge'?' · '+levels[r.level]:''}</small></td><td>{k?k.question_count+' / 3':'—'}</td><td>{k?k.resource_count:r.resource_ids.length}</td><td className="workspace-reference">{r.reference||'待补充'}</td><td><div className="row-actions"><button type="button" className="text-button" disabled={busy} onClick={()=>{setIndex(r.index);setDraft({...data.profile.records[r.index]});setResourceSearch('');}}>编辑</button><button type="button" className="text-button" disabled={busy} onClick={()=>{if(window.confirm('删除建设记录“'+r.title+'”？'))void save(data.profile.records.filter((_,i)=>i!==r.index),'建设记录已删除。');}}>删除</button></div></td></tr>;})}</tbody></table></div>}
    <div className="workspace-pagination"><button type="button" className="secondary" disabled={page<=1} onClick={()=>setPage(p=>p-1)}>上一页</button><span>{Math.min(page,pages)} / {pages} 页 · {filtered.length} 项</span><button type="button" className="secondary" disabled={page>=pages} onClick={()=>setPage(p=>p+1)}>下一页</button></div>
   </Panel>
  </>}
 </>;
}
