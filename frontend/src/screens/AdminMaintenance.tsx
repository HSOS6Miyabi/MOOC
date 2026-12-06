import {useEffect,useState} from 'react';
import {request} from '../lib/api';
import {Panel,ErrorMessage} from '../components/ui';
export default function AdminMaintenance(){
 const [url,setUrl]=useState<string|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState('');
 useEffect(()=>{const controller=new AbortController();void request<{url:string|null}>('/admin/maintenance','GET',undefined,controller.signal).then(r=>{if(!controller.signal.aborted)setUrl(r.url);}).catch(e=>{if(!controller.signal.aborted)setError(e.message);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});return()=>controller.abort();},[]);
 return <><ErrorMessage message={error}/><Panel title="备份与恢复"><p>使用独立维护控制台创建数据库备份或完整备份，查看备份历史、执行状态和完整性校验结果，并选择需要恢复的数据。</p>{loading?<p role="status">正在读取维护服务配置…</p>:url?<div className="actions"><a href={url} target="_blank" rel="noopener noreferrer" className="secondary">打开独立维护控制台</a></div>:<p className="muted">尚未配置维护控制台地址。请由部署人员启用 compose.maintenance.yaml，并在 API 的 MAINTENANCE_URL 环境变量中设置可访问的地址。</p>}</Panel><Panel title="维护与数据保护"><p>数据库备份支持在线执行。完整备份前请停止 API 和所有 Worker。恢复操作使用独立维护凭据，目标为新数据库和新文件目录，现有教学数据保持不变。</p><p>恢复后，请根据维护记录中的数据库名称、文件目录及所选数据范围配置独立实例。</p></Panel></>;
}
