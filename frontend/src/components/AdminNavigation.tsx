export const adminGroups=[
 {label:'工作台',items:[{id:'overview',label:'运行概览'}]},
 {label:'教学与用户',items:[{id:'directory',label:'用户与角色'},{id:'roles',label:'角色与权限'},{id:'academic',label:'组织机构与教学周期'},{id:'classrooms',label:'教学班管理'},{id:'courses',label:'课程与资料管理'},{id:'reports',label:'教学报表'}]},
 {label:'服务与通信',items:[{id:'ai',label:'AI 服务'},{id:'ai-management',label:'AI 模型与用量'},{id:'announcements',label:'公告与邮件'}]},
 {label:'系统运维',items:[{id:'features',label:'功能开关'},{id:'runtime',label:'运行配置'},{id:'storage',label:'文件存储'},{id:'files',label:'全站文件管理'},{id:'maintenance',label:'备份与恢复'},{id:'jobs',label:'后台任务'},{id:'scheduler',label:'定时任务管理'},{id:'recycle',label:'回收站'},{id:'security',label:'安全管理'},{id:'audit',label:'操作日志'}]},
];
export default function AdminNavigation({value,onChange,disabled,groups=adminGroups}:{value:string;onChange:(id:string)=>unknown;disabled:boolean;groups?:typeof adminGroups}){
 const items=groups.flatMap(g=>g.items);
 return <nav aria-label="系统管理导航" className="admin-navigation">
 <div className="settings-navigation-desktop admin-navigation-groups" role="tablist" aria-label="管理功能分组" onKeyDown={e=>{if(disabled||!items.length||!(e.target instanceof HTMLElement)||e.target.getAttribute('role')!=='tab'||!['ArrowDown','ArrowUp','ArrowRight','ArrowLeft','Home','End'].includes(e.key))return;e.preventDefault();const tabs=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]'));const i=Math.max(0,tabs.indexOf(e.target as HTMLButtonElement));const n=e.key==='Home'?0:e.key==='End'?items.length-1:(i+(e.key==='ArrowDown'||e.key==='ArrowRight'?1:-1)+items.length)%items.length;if(onChange(items[n].id)!==false)tabs[n]?.focus();}}>
 {groups.map(g=><div key={g.label} className="admin-navigation-group"><strong>{g.label}</strong>{g.items.map(item=><button key={item.id} type="button" role="tab" aria-selected={value===item.id} tabIndex={value===item.id?0:-1} className={value===item.id?'active':''} disabled={disabled} onClick={e=>{if(onChange(item.id)===false)e.currentTarget.closest('[role=tablist]')?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();}}>{item.label}</button>)}</div>)}
 </div><label className="settings-navigation-mobile"><span>系统管理页面</span><select aria-label="系统管理页面" value={value} disabled={disabled} onChange={e=>{if(onChange(e.currentTarget.value)===false)e.currentTarget.value=value;}}>{groups.map(g=><optgroup key={g.label} label={g.label}>{g.items.map(i=><option key={i.id} value={i.id}>{i.label}</option>)}</optgroup>)}</select></label>
 </nav>;
}
