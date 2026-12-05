import {useEffect,useState} from 'react';
import {RefreshCw,RotateCcw,Trash2} from 'lucide-react';
import {request,type ApiRequestPath} from '../lib/api';
import {Empty,ErrorMessage,PageHeading,Panel} from '../components/ui';

const kinds={
 class:'教学班',
 collection:'课程集 / 资料集',
 item:'课程 / 资料',
 comment:'评论',
 assessment:'作业 / 实验 / 考试',
 question:'题库题目',
 faq:'常见问答',
 draft:'备课草稿',
 conversation:'AI 会话',
 asset:'附件 / 文件',
} as const;
type Kind=keyof typeof kinds;
type Entry={kind:Kind;id:string;title:string;scope:string;deleted_at:string;purge_after:string;restorable:boolean};
type Response={items:Entry[];has_more:boolean;retention_days:number};
const dateFormat=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function timeLabel(value:string){return dateFormat.format(new Date(value));}

export default function RecycleBin(){
 const [kind,setKind]=useState(''),[offset,setOffset]=useState(0),[revision,setRevision]=useState(0);
 const [data,setData]=useState<Response|null>(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState('');
 const [error,setError]=useState(''),[notice,setNotice]=useState('');
 useEffect(()=>{
  const controller=new AbortController();
  setLoading(true);setError('');
  const params=new URLSearchParams({offset:String(offset)});
  if(kind)params.set('kind',kind);
  void request<Response>(('/recycle-bin?'+params.toString()) as ApiRequestPath,'GET',undefined,controller.signal)
   .then(value=>{if(!controller.signal.aborted)setData(value);})
   .catch(e=>{if(!controller.signal.aborted){setData(null);setError((e as Error).message);}})
   .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return ()=>controller.abort();
 },[kind,offset,revision]);
 async function restore(entry:Entry){
  setBusy(entry.id);setError('');setNotice('');
  try{
   await request(('/recycle-bin/'+entry.kind+'/'+entry.id+'/restore') as ApiRequestPath,'POST',{});
   setNotice('已恢复：'+entry.title);
   if(offset>0&&data?.items.length===1)setOffset(Math.max(0,offset-50));
   setRevision(value=>value+1);
  }catch(e){setError((e as Error).message);}
  finally{setBusy('');}
 }
 return <>
  <PageHeading eyebrow="RECYCLE BIN" title="回收站" description="管理已删除的教学班、教学内容、讨论、会话和无引用的文件。">
   <button type="button" className="secondary" disabled={loading||!!busy} onClick={()=>setRevision(value=>value+1)}><RefreshCw size={16}/>刷新</button>
  </PageHeading>
  <ErrorMessage message={error}/>
  {notice&&<p className="notice" role="status">{notice}</p>}
  <Panel>
   <div className="section-actions">
    <div>
     <h2>可恢复内容</h2>
     <p className="muted">{data?'内容在回收站保留 '+data.retention_days+' 天，期满自动清理。':'正在读取自动清理设置。'}仍被其他内容或历史作答引用的文件会保留。</p>
    </div>
    <label>内容类型<select aria-label="内容类型" value={kind} disabled={!!busy} onChange={e=>{setKind(e.target.value);setOffset(0);setNotice('');}}>
     <option value="">全部类型</option>{Object.entries(kinds).map(([key,label])=><option value={key} key={key}>{label}</option>)}
    </select></label>
   </div>
   {loading?<p role="status" className="muted">正在读取回收站…</p>:!data?.items.length?<Empty><Trash2 size={24}/><span>{error?'暂时无法读取回收站。':'回收站没有符合条件的内容。'}</span></Empty>:
    <div className="table-scroll admin-records" role="region" aria-label="回收站内容" tabIndex={0}>
     <table className="responsive-record-table" role="table">
      <thead role="rowgroup"><tr role="row"><th role="columnheader">名称 / 类型</th><th role="columnheader">所属位置</th><th role="columnheader">删除时间</th><th role="columnheader">预计清理时间</th><th role="columnheader">操作</th></tr></thead>
      <tbody role="rowgroup">{data.items.map(entry=><tr role="row" key={entry.kind+':'+entry.id}>
       <td role="cell" data-label="名称 / 类型"><strong style={{overflowWrap:'anywhere'}}>{entry.title}</strong><small>{kinds[entry.kind]}</small></td>
       <td role="cell" data-label="所属位置">{entry.scope}</td>
       <td role="cell" data-label="删除时间"><time dateTime={entry.deleted_at}>{timeLabel(entry.deleted_at)}</time></td>
       <td role="cell" data-label="预计清理时间"><time dateTime={entry.purge_after}>{timeLabel(entry.purge_after)}</time></td>
       <td role="cell" data-label="操作">{entry.restorable?<button type="button" className="secondary" aria-label={'恢复 '+entry.title} disabled={!!busy} onClick={()=>void restore(entry)}><RotateCcw size={15}/>{busy===entry.id?'恢复中…':'恢复'}</button>:<span className="muted">先恢复所属内容</span>}</td>
      </tr>)}</tbody>
     </table>
    </div>}
   <div className="section-actions">
    <span className="muted">第 {Math.floor(offset/50)+1} 页</span>
    <div className="actions"><button type="button" className="secondary" disabled={loading||!!busy||offset===0} onClick={()=>setOffset(Math.max(0,offset-50))}>上一页</button><button type="button" className="secondary" disabled={loading||!!busy||!data?.has_more} onClick={()=>setOffset(offset+50)}>下一页</button></div>
   </div>
  </Panel>
 </>;
}
