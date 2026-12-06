import {useState} from 'react';
import type {Settings} from './StorageSettings';
function size(n:number){return (n/1024/1024).toLocaleString('zh-CN',{maximumFractionDigits:2})+' MiB';}
export function StorageTrend({settings}:{settings:Settings}){
 const providers=[{id:'local',name:'内置本地存储'},...settings.providers];
 const [provider,setProvider]=useState('local');
 const rows=settings.history.filter(r=>r.provider_key===provider).sort((a,b)=>a.day.localeCompare(b.day));
 const max=Math.max(1,...rows.map(r=>r.logical_bytes));
 const x=(i:number)=>rows.length===1?320:44+i*566/Math.max(1,rows.length-1);
 const y=(n:number)=>158-n*140/max;
 const points=(field:'stored_bytes'|'logical_bytes')=>rows.map((r,i)=>x(i)+','+y(r[field])).join(' ');
 return <div><label>存储提供商<select value={provider} onChange={e=>setProvider(e.target.value)}>{providers.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>{rows.length?<><div className="storage-trend"><svg viewBox="0 0 640 195" role="img" aria-label="每日主文件占用与逻辑容量变化"><g stroke="currentColor" opacity=".18">{[18,53,88,123,158].map(v=><line key={v} x1="44" x2="610" y1={v} y2={v}/>)}</g><text x="0" y="17" fontSize="10" fill="currentColor">{size(max)}</text><text x="20" y="161" fontSize="10" fill="currentColor">0</text><polyline points={points('logical_bytes')} fill="none" stroke="#64748b" strokeWidth="2" strokeDasharray="5 4"/><polyline points={points('stored_bytes')} fill="none" stroke="#2563eb" strokeWidth="2.5"/>{rows.map((r,i)=><circle key={r.day} cx={x(i)} cy={y(r.stored_bytes)} r="3" fill="#2563eb"><title>{r.day}：{size(r.stored_bytes)}</title></circle>)}<text x="44" y="184" fontSize="11" fill="currentColor">{rows[0].day}</text><text x="610" y="184" textAnchor="end" fontSize="11" fill="currentColor">{rows[rows.length-1]?.day}</text></svg></div><p className="muted">蓝色实线：独立对象容量　灰色虚线：逻辑容量</p><p>最新记录：{size(rows[rows.length-1]!.stored_bytes)} / {size(rows[rows.length-1]!.logical_bytes)}</p></>:<p className="muted">该存储提供商暂无历史记录。</p>}</div>;
}
