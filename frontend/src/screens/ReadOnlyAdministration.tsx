import type {ReactNode} from 'react';
import {useState} from 'react';
import {Empty} from '../components/ui';
import SettingsNavigation from '../components/SettingsNavigation';
import './read-only-administration.css';

type Config=Record<string,unknown>;
type Field=[string,string,( (value:unknown)=>ReactNode)?];
const record=(value:unknown):Config=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Config:{};
const roles:Record<string,string>={admin:'管理员',teacher:'教师',student:'学生'};
const scalar=(value:unknown):ReactNode=>value==null||value===''?'未设置':typeof value==='boolean'?(value?'是':'否'):typeof value==='number'?value.toLocaleString('zh-CN'):typeof value==='string'?value:Array.isArray(value)?value.length?value.map(v=>typeof v==='string'||typeof v==='number'?String(v):'').filter(Boolean).join('、'):'无':'无法显示';
const enabled=(value:unknown)=>value===true?'已启用':value===false?'已停用':'未知';
const configured=(value:unknown)=>value===true?'已配置':value===false?'未配置':'未知';
const roleList=(value:unknown)=>Array.isArray(value)?value.length?value.map(v=>roles[String(v)]??String(v)).join('、'):'无':scalar(value);
const maintenanceModes:Record<string,string>={off:'正常运行',read_only:'只读维护（限制写入）',blocked:'暂停业务访问'};
const maintenance=(value:unknown)=>maintenanceModes[String(value)]??scalar(value);
function Fields({data,fields}:{data:Config;fields:Field[]}){
 return <dl className="read-only-fields">{fields.map(([key,label,format])=><div key={key}><dt>{label}</dt><dd>{format?format(data[key]):scalar(data[key])}</dd></div>)}</dl>;
}
function Group({title,data,fields}:{title:string;data:Config;fields:Field[]}){
 return <section className="read-only-group"><h3>{title}</h3><Fields data={data} fields={fields}/></section>;
}
const securityGroups:{title:string;fields:Field[]}[]=[
 {title:'登录与会话',fields:[['login_window_seconds','登录频率统计周期（秒）'],['login_ip_limit','每个来源地址的尝试次数'],['login_account_limit','每个账号的尝试次数'],['session_hours','新登录会话有效期（小时）'],['confirm_all_roles','所有角色变更均需确认'],['trusted_proxies','可信代理']]},
 {title:'API 令牌策略',fields:[['tokens_enabled','API 令牌',enabled],['token_max_days','最长有效期（天）'],['token_max_per_user','每个账号最多有效令牌']]},
 {title:'系统维护',fields:[['maintenance_mode','维护模式',maintenance],['maintenance_roles','受维护限制的角色',roleList],['maintenance_message','维护说明'],['maintenance_allow_active_exams','允许进行中的考试继续作答']]},
 {title:'文件上传策略',fields:[['upload_max_mib','单个文件最大大小（MiB）'],['upload_roles','允许上传的角色',roleList],['upload_extensions','允许的文件扩展名']]},
 {title:'异常告警',fields:[['alerts_enabled','异常告警',enabled],['alert_login_blocked','登录频率异常',enabled],['alert_server_errors','服务器异常',enabled],['alert_failed_jobs','后台任务失败',enabled]]},
 {title:'日志保留与自动清理',fields:[['audit_retention_days','操作日志保留（天）'],['login_retention_days','登录日志保留（天）'],['alert_retention_days','告警保留（天）'],['job_log_retention_days','任务日志保留（天）'],['cleanup_interval_hours','自动清理间隔（小时）']]}
];
type RuntimeField={key:string;group:string;label:string;kind:string;help?:string;source?:string;value:unknown;configured?:boolean;options?:{value:string;label:string}[]};
const runtimeGroups:Record<string,string>={identity:'身份认证',branding:'站点与品牌',integrations:'外部服务',ai:'AI 策略',workers:'任务与并发',retention:'资源保留',deployment:'基础部署'};
const sources:Record<string,string>={saved:'已保存',environment:'部署环境',default:'程序默认'};
const attributes:Record<string,string>={displayName:'姓名',mail:'电子邮箱',employeeNumber:'学号或工号',departmentNumber:'院系或部门',phone:'联系电话'};
function CasSummary({value}:{value:unknown}){
 let items:unknown;
 try{items=typeof value==='string'?JSON.parse(value||'[]'):value;}catch{return <span>无法读取认证源配置</span>;}
 if(!Array.isArray(items)||!items.length)return <span>未配置独立认证源</span>;
 return <div className="read-only-cas">{items.map((item,i)=>{const s=record(item);return <section key={String(s.id??i)}><strong>{scalar(s.label)}</strong><Fields data={s} fields={[['id','认证源标识'],['url','服务地址'],['validation_path','验证协议'],['enabled','状态',enabled]]}/>{Object.entries(record(s.attributes)).map(([key,v])=><small key={key}>{attributes[key]??key}：{scalar(v)}</small>)}</section>;})}</div>;
}
function RuntimeValue({field}:{field:RuntimeField}){
 if(field.kind==='secret')return <>{configured(field.configured)}</>;
 if(field.kind==='brand_image')return typeof field.value==='string'&&field.value?<span className="read-only-brand-image"><img src={field.value} alt={field.label+'预览'}/><small>已配置自定义图像</small></span>:<>使用默认图像</>;
 if(field.kind==='cas_sources')return <CasSummary value={field.value}/>;
 if(field.kind==='boolean')return <>{enabled(field.value)}</>;
 if(field.kind==='choice')return <>{field.options?.find(option=>option.value===String(field.value??''))?.label??scalar(field.value)}</>;
 return <>{scalar(field.value)}</>;
}
function RuntimeConfiguration({data}:{data:Config}){
 const fields=Array.isArray(data.fields)?data.fields.filter((v):v is RuntimeField=>!!v&&typeof v==='object'&&typeof v.key==='string'&&typeof v.group==='string'&&typeof v.label==='string'):[];
 const groups=Array.from(new Set(fields.map(f=>f.group))).map(id=>({id,label:runtimeGroups[id]??id}));
 const [group,setGroup]=useState('');
 const current=groups.some(g=>g.id===group)?group:groups[0]?.id;
 return <><Group title="公开访问地址" data={data} fields={[[ 'public_url','站点地址' ]]}/>{groups.length?<><SettingsNavigation label="运行配置分类" items={groups} value={current??''} onChange={setGroup}/><section className="read-only-group"><h3>{groups.find(g=>g.id===current)?.label}</h3><dl className="read-only-fields">{fields.filter(f=>f.group===current).map(f=><div key={f.key}><dt>{f.label}{f.source&&<small className="read-only-source">{sources[f.source]??f.source}</small>}</dt><dd><RuntimeValue field={f}/>{f.help&&<small>{f.help}</small>}</dd></div>)}</dl></section></>:<Empty>暂无运行配置。</Empty>}</>;
}
export default function ReadOnlyAdministration({section,value}:{section:string;value:unknown}){
 const data=record(value);
 return <div className="read-only-administration" role="region" aria-label="只读配置">
  <p className="muted">当前页面用于查看配置及其生效状态。</p>
  {section==='security'?securityGroups.map(group=><Group key={group.title} {...group} data={data}/>):section==='runtime'?<RuntimeConfiguration data={data}/>:section==='smtp'?<Group title="SMTP 邮件服务" data={data} fields={[['enabled','邮件服务',enabled],['url','SMTP 服务地址'],['username','认证账号'],['from','发件地址'],['password_configured','认证密码',configured]]}/>:section==='ai'?<Group title="默认 AI 服务" data={data} fields={[['base_url','兼容接口地址'],['model','模型名称'],['api_key_configured','API 密钥',configured],['timeout_seconds','请求超时（秒）'],['assistant_rate_limit_per_minute','助教每分钟请求上限'],['quality_max_calls_per_job','单次代码审阅任务调用上限']]}/>:<Empty>暂无可显示的配置。</Empty>}
 </div>;
}
