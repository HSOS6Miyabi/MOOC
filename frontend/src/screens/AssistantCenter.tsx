import {UserIdentity} from '../components/UserAvatar';
import {useContext,useEffect,useMemo,useRef,useState} from 'react';
import {Download,RefreshCw} from 'lucide-react';
import {request} from '../lib/api';
import {NavigationGuardContext} from '../lib/navigationGuard';
import {csv} from '../lib/export';
import {Panel,ErrorMessage,Empty,Tabs} from '../components/ui';
import Chart from '../components/Chart';
import {PageSizeSelect} from '../components/AdminTableTools';
import {usePersistentPageSize} from '../lib/usePersistentPageSize';

type Settings={name:string;welcome:string;instructions:string;enabled:boolean;configured:boolean;dify_mode:string|null};
type Usage={days:number;questions:number;users:number;conversations:number;answered:number;refused:number;failed:number;pending:number;with_context:number;daily:{date:string;questions:number;users:number}[];contexts:{course:number;assessment:number;class:number};members:{user_id:string;display_name:string;username?:string|null;avatar_asset_id?:string|null;questions:number;conversations:number;answered:number}[]};
export default function AssistantCenter({classId,onDirtyChange,readOnly=false}:{classId:string;onDirtyChange?:(value:boolean)=>void;readOnly?:boolean}){
 const [tab,setTab]=useState('usage'),[days,setDays]=useState(30),[data,setData]=useState<Usage|null>(null),[settings,setSettings]=useState<Settings|null>(null),[saved,setSaved]=useState<Settings|null>(null),[usageError,setUsageError]=useState(''),[settingsError,setSettingsError]=useState(''),[notice,setNotice]=useState(''),[loadingUsage,setLoadingUsage]=useState(true),[loadingSettings,setLoadingSettings]=useState(true),[reload,setReload]=useState(0),[saving,setSaving]=useState(false),[filter,setFilter]=useState(''),[page,setPage]=useState(0);
 const [pageSize,setPageSize]=usePersistentPageSize('assistant-center-members',20);
 const base=`/classes/${classId}` as const;
 const navigation=useContext(NavigationGuardContext),saveLock=useRef(false);
 useEffect(()=>navigation.register(()=>!saveLock.current),[navigation]);
 useEffect(()=>{
  const controller=new AbortController();
  setLoadingUsage(true);setUsageError('');setData(null);setPage(0);
  void request<Usage>(`${base}/assistant-usage?days=${days}`,'GET',undefined,controller.signal).then(value=>{if(!controller.signal.aborted)setData(value);}).catch(e=>{if(!controller.signal.aborted)setUsageError((e as Error).message);}).finally(()=>{if(!controller.signal.aborted)setLoadingUsage(false);});
  return()=>controller.abort();
 },[base,days,reload]);
 useEffect(()=>{
  const controller=new AbortController();
  setLoadingSettings(true);setSettingsError('');setSettings(null);setSaved(null);
  void request<Settings>(`${base}/assistant`,'GET',undefined,controller.signal).then(value=>{if(!controller.signal.aborted){setSaved(value);setSettings(value);}}).catch(e=>{if(!controller.signal.aborted)setSettingsError((e as Error).message);}).finally(()=>{if(!controller.signal.aborted)setLoadingSettings(false);});
  return()=>controller.abort();
 },[base,reload]);
 const dirty=!!settings&&!!saved&&['name','welcome','instructions','enabled'].some(k=>settings[k as keyof Settings]!==saved[k as keyof Settings]);
 useEffect(()=>{onDirtyChange?.(dirty);return()=>onDirtyChange?.(false);},[dirty,onDirtyChange]);
 const members=useMemo(()=>data?.members.filter(m=>m.display_name.toLowerCase().includes(filter.toLowerCase()))||[],[data,filter]);
 const option=useMemo(()=>({grid:{left:46,right:16,top:42,bottom:32},legend:{data:['提问次数','使用人数']},xAxis:{type:'category',data:data?.daily.map(d=>d.date.slice(5))||[],axisLabel:{hideOverlap:true}},yAxis:{type:'value',minInterval:1},series:[{name:'提问次数',type:'bar',data:data?.daily.map(d=>d.questions)||[],itemStyle:{color:'#2563eb',borderRadius:[4,4,0,0]}},{name:'使用人数',type:'line',data:data?.daily.map(d=>d.users)||[],itemStyle:{color:'#059669'},smooth:false}]}),[data]);
 const update=(patch:Partial<Settings>)=>{setSettings(value=>value?{...value,...patch}:value);setNotice('');};
 async function save(){
  if(readOnly||!settings||loadingSettings||saveLock.current)return;saveLock.current=true;setSaving(true);setSettingsError('');setNotice('');
  try{const config=await request<Settings>(`${base}/assistant`,'PATCH',settings);setSettings(config);setSaved(config);setNotice('课程助教设置已保存。');window.dispatchEvent(new Event('course-assistant-settings-changed'));}
  catch(e){setSettingsError((e as Error).message);}finally{saveLock.current=false;setSaving(false);}
 }
 return <div className="assistant-center"><div className="section-actions"><div><h2>课程 AI 助教</h2><p className="muted">管理本教学班的助教及使用情况。统计仅包含使用次数，不展示个人对话正文。</p></div><button className="secondary" disabled={loadingUsage||loadingSettings||saving||dirty} onClick={()=>setReload(n=>n+1)}><RefreshCw size={16}/>刷新</button></div>
 <Tabs value={tab} disabled={saving} onChange={value=>{if(value===tab)return true;if(saveLock.current||dirty&&!window.confirm('助教设置有未保存的修改，是否放弃？'))return false;if(dirty)setSettings(saved);setTab(value);setNotice('');}} tabs={[{id:'usage',label:'使用统计'},{id:'settings',label:'助教设置'}]}/>
 <ErrorMessage message={tab==='usage'?usageError:settingsError}/>{notice&&<p className="notice" role="status">{notice}</p>}
 {tab==='settings'&&settings&&<Panel title="助教基本设置"><form onSubmit={e=>{e.preventDefault();void save();}}><fieldset className="course-feature-fieldset" disabled={saving||readOnly}>
 <div className="assistant-status-row"><span className="pill">{saved?.enabled?'已启用':'已暂停'} · {settings.configured?'模型已配置':'模型未配置'}</span><span className="muted">{settings.dify_mode==='dataset'?'Dify 知识库检索':settings.dify_mode==='chat'?'Dify 对话应用':'本班课程资料检索'}</span></div>
 <label className="checkbox"><input type="checkbox" checked={settings.enabled} onChange={e=>update({enabled:e.target.checked})}/>启用本教学班 AI 助教</label>
 <label>助教名称<input required maxLength={80} value={settings.name} onChange={e=>update({name:e.target.value})}/></label>
 <label>欢迎语<textarea rows={3} maxLength={500} value={settings.welcome} onChange={e=>update({welcome:e.target.value})} placeholder="例如：欢迎学习 Java 程序设计，告诉我你遇到的困难。"/></label>
 <label>课程教学要求<textarea rows={5} maxLength={2000} value={settings.instructions} onChange={e=>update({instructions:e.target.value})} placeholder="指定课程术语、讲解风格和学习目标。"/></label>
 <p className="muted">助教遵守学术诚信规则。Dify 服务连接可在教学班设置中配置；考试作答期间自动暂停辅导。</p>
 {!readOnly&&<div className="actions"><button type="submit" disabled={!dirty||!settings.name.trim()}>{saving?'正在保存…':'保存助教设置'}</button>{dirty&&<button type="button" className="secondary" onClick={()=>setSettings(saved)}>取消修改</button>}</div>}
 </fieldset></form></Panel>}
 {tab==='usage'&&<><Panel><div className="section-actions"><label className="course-inline-label">统计时段<select aria-label="统计时段" value={days} onChange={e=>{setDays(Number(e.target.value));setPage(0);}}><option value={7}>最近 7 天</option><option value={30}>最近 30 天</option><option value={90}>最近 90 天</option></select></label><span className="muted">按 UTC 自然日统计，含当日</span></div></Panel>
 {data&&<><div className="course-metric-grid">{[['提问次数',data.questions],['使用人数',data.users],['使用会话',data.conversations],['带上下文的提问',data.with_context]].map(([label,value])=><div className="course-metric" key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
 <div className="course-feature-grid"><Panel title="每日使用趋势"><Chart label="每日提问次数与使用人数" height={280} option={option}/></Panel><Panel title="问答处理结果"><div className="course-breakdown">{[['正常回答',data.answered],['学术诚信提示',data.refused],['失败或中断',data.failed],['正在处理',data.pending]].map(([label,value])=><div key={label}><div><span>{label}</span><strong>{value}</strong></div><progress max={Math.max(data.questions,1)} value={Number(value)}/></div>)}</div><h3>提问场景</h3><div className="course-breakdown">{[['课程内容',data.contexts.course],['作业或实验',data.contexts.assessment],['教学班通用',data.contexts.class]].map(([label,value])=><div key={label}><div><span>{label}</span><strong>{value}</strong></div><progress max={Math.max(data.questions,1)} value={Number(value)}/></div>)}</div></Panel></div>
 <Panel title="成员使用情况"><div className="section-actions"><input aria-label="搜索成员" placeholder="按姓名搜索" value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}/><button className="secondary" onClick={()=>csv('课程助教使用统计',['成员','提问次数','会话数','正常回答'],members.map(m=>[m.display_name,m.questions,m.conversations,m.answered]))}><Download size={16}/>导出 CSV</button></div>{members.length?<><div className="table-scroll"><table className="responsive-record-table"><thead><tr><th>成员</th><th>提问次数</th><th>会话数</th><th>正常回答</th></tr></thead><tbody>{members.slice(page*pageSize,(page+1)*pageSize).map(m=><tr key={m.user_id}><td data-label="成员"><UserIdentity name={m.display_name} username={m.username} assetId={m.avatar_asset_id} size={32}/></td><td data-label="提问次数">{m.questions}</td><td data-label="会话数">{m.conversations}</td><td data-label="正常回答">{m.answered}</td></tr>)}</tbody></table></div><div className="workspace-pagination" role="navigation" aria-label="助教使用成员分页"><button type="button" className="secondary" disabled={page===0} onClick={()=>setPage(p=>p-1)}>上一页</button><span className="muted" aria-live="polite">{page+1} / {Math.ceil(members.length/pageSize)}</span><button type="button" className="secondary" disabled={(page+1)*pageSize>=members.length} onClick={()=>setPage(p=>p+1)}>下一页</button><PageSizeSelect pageSize={pageSize} onPageSize={size=>{setPageSize(size);setPage(0);}}/></div></>:<Empty>{filter?'没有匹配的成员。':'该时段内还没有使用记录。'}</Empty>}</Panel></>}
 </>}
 {tab==='usage'&&loadingUsage&&<p role="status" className="muted">正在读取使用情况…</p>}{tab==='settings'&&loadingSettings&&<p role="status" className="muted">正在读取助教设置…</p>}
 </div>;
}
