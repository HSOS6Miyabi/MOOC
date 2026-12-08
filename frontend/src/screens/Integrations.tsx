import {useEffect,useRef,useState,type FormEvent} from 'react';
import {useNavigationProtection} from '../lib/navigationGuard';
import {Copy,Download,KeyRound,RefreshCw,Trash2} from 'lucide-react';
import {PageHeading,Panel,ErrorMessage} from '../components/ui';
import {ApiError,authorizedFetch,readApiError} from '../lib/api';
import {useBranding} from '../lib/branding';
import {LatestRequest} from '../lib/latestRequest';

type Token={id:string;name:string;created_at:string;expires_at:string;revoked_at:string|null;active:boolean;read_only?:boolean};
type TokenPolicy={enabled:boolean;max_days:number;max_per_user:number};
type NewToken={id:string;token:string;expires_at:string};
const apiRoot=window.location.origin+'/api/v1';
const tokenPath='/api/v1/integrations/tokens';
const date=(value:string)=>new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'short'}).format(new Date(value));

async function integrationRequest<T>(path:string,method='GET',body?:object,signal?:AbortSignal):Promise<T>{
 const response=await authorizedFetch(path.slice('/api/v1'.length),{method,signal,credentials:'same-origin',cache:'no-store',headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined});
 if(!response.ok)throw await readApiError(response,'接入服务暂不可用');
 return response.status===204?undefined as T:await response.json() as T;
}

export default function Integrations({mfaProtected=false}:{mfaProtected?:boolean}){
 const {branding}=useBranding();
 const [tokens,setTokens]=useState<Token[]>([]),[name,setName]=useState(''),[days,setDays]=useState('30');
 const [issued,setIssued]=useState<NewToken|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(true);
 const [available,setAvailable]=useState(true),[loaded,setLoaded]=useState(false),[policy,setPolicy]=useState<TokenPolicy>({enabled:false,max_days:90,max_per_user:20});
 const requests=useRef(new LatestRequest()).current;
 const mutation=useRef(false),[mutating,setMutating]=useState(false);
 useNavigationProtection(!!issued,'新令牌尚未确认保存，离开后将无法再次查看。是否离开？',mutating);
 const config=JSON.stringify({mcpServers:{smartcourse:{url:apiRoot+'/mcp',headers:{Authorization:'Bearer YOUR_TOKEN'}}}},null,2);
 async function load(){
  const controller=requests.begin();setBusy(true);setError('');
  try{const result=await integrationRequest<{items:Token[];policy:TokenPolicy}>(tokenPath,'GET',undefined,controller.signal);if(!requests.isCurrent(controller))return;setTokens(result.items);setPolicy(result.policy);setDays(current=>String(Math.min(Number(current)||1,result.policy.max_days)));setAvailable(true);setLoaded(true);}
  catch(e){if(!requests.isCurrent(controller))return;setLoaded(false);if(e instanceof ApiError&&[401,403,423].includes(e.status)){setAvailable(false);setIssued(null);setTokens([]);}setError((e as Error).message);}
  finally{if(requests.isCurrent(controller))setBusy(false);}
 }
 useEffect(()=>{void load();return()=>requests.cancel();},[requests]);
 useEffect(()=>{if(mfaProtected)setIssued(null);},[mfaProtected]);
 async function create(event:FormEvent){
  event.preventDefault();if(mutation.current||busy||!loaded||issued||mfaProtected||!policy.enabled||tokens.filter(t=>t.active).length>=policy.max_per_user)return;mutation.current=true;setMutating(true);setError('');setNotice('');setIssued(null);setBusy(true);
  try{const value=await integrationRequest<NewToken>(tokenPath,'POST',{name:name.trim(),days:Number(days)});setIssued(value);setName('');await load();}
  catch(e){setError((e as Error).message);}finally{mutation.current=false;setMutating(false);setBusy(false);}
 }
 async function revoke(token:Token){
  if(mutation.current||busy||!loaded)return;
  if(!window.confirm('确定撤销接入令牌“'+token.name+'”？使用此令牌的客户端将无法继续访问。'))return;
  mutation.current=true;setMutating(true);setBusy(true);setError('');setNotice('');
  try{await integrationRequest(tokenPath+'/'+token.id,'DELETE');if(issued?.id===token.id)setIssued(null);await load();setNotice('已撤销接入令牌。');}
  catch(e){setError((e as Error).message);}finally{mutation.current=false;setMutating(false);setBusy(false);}
 }
 async function copy(text:string,label:string){
  try{await navigator.clipboard.writeText(text);setNotice('已复制'+label+'。');}
  catch{setError('无法访问剪贴板，请手动选择并复制。');}
 }
 if(!available)return <><PageHeading title="外部接入"/><ErrorMessage message={error}/><button type="button" className="secondary" disabled={busy} onClick={()=>void load()}>重新加载</button></>;
 return <>
  <PageHeading eyebrow="开发者工具" title="外部接入" description="将教学空间连接至支持 MCP 或 OpenAPI 的 AI 助手与自动化应用。每次访问均按当前账号权限授权。"/>
  <ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}
  <div className="integration-page">
  <Panel title="接入令牌">
   <p className="muted">每个客户端使用独立令牌。令牌明文仅在创建时显示，请妥善保存。</p>
   <p className="muted">{!loaded?'暂未读取令牌使用策略。':policy.enabled?`最长有效期 ${policy.max_days} 天，每个账号最多 ${policy.max_per_user} 个有效令牌。`:"系统已暂停 API 令牌的使用和创建。"}</p>
   {mfaProtected?<p className="notice" role="status">当前账号受多因素认证保护，不能签发或使用外部接入令牌。仍可查看及撤销已有令牌。</p>:<form onSubmit={create} className="integration-token-form">
    <label>令牌名称<input required maxLength={100} disabled={mutating||!!issued} value={name} onChange={e=>setName(e.target.value)} placeholder="例如：教学助手"/></label>
    <label>有效期（天）<input type="number" min="1" max={policy.max_days} required disabled={mutating||!!issued} value={days} onChange={e=>setDays(e.target.value)}/></label>
    <button type="submit" disabled={busy||!loaded||!!issued||!name.trim()||!policy.enabled||tokens.filter(t=>t.active).length>=policy.max_per_user}><KeyRound size={16}/>创建令牌</button>
   </form>}
   {!mfaProtected&&issued&&<section className="integration-issued" aria-label="新建令牌"><h3>请保存新令牌</h3><p className="muted">有效期至 {date(issued.expires_at)}。离开此页面后无法再次查看完整令牌。</p><label>令牌<input readOnly value={issued.token} autoComplete="off" spellCheck={false} onFocus={e=>e.target.select()}/></label><div className="integration-actions"><button type="button" onClick={()=>void copy(issued.token,'令牌')}><Copy size={15}/>复制令牌</button><button type="button" className="secondary" onClick={()=>setIssued(null)}>已保存</button></div></section>}
  </Panel>
  {!mfaProtected&&<div className="integration-grid">
   <Panel title={branding.mcp_name+" · MCP"}>
    <p className="muted">{branding.mcp_description} 使用 Streamable HTTP 连接，自动发现有权调用的工具及操作指南。</p>
    <label>服务器地址<input readOnly value={apiRoot+'/mcp'} onFocus={e=>e.target.select()}/></label>
    <div className="integration-actions"><button type="button" className="secondary" onClick={()=>void copy(apiRoot+'/mcp','服务器地址')}><Copy size={15}/>复制地址</button><button type="button" className="secondary" onClick={()=>void copy(config,'配置示例')}><Copy size={15}/>复制配置</button></div>
    <details className="integration-config"><summary>查看客户端配置示例</summary><label>客户端配置示例<textarea rows={9} readOnly value={config}/></label><p className="muted integration-footnote">将 YOUR_TOKEN 替换为新建令牌。不同客户端的配置字段可能有所不同。</p></details>
   </Panel>
   <Panel title={branding.api_title}>
    <p className="muted">{branding.api_description} 获取当前权限下的接口规范、参数、认证方式及 AI 操作说明。</p>
    <label>规范地址<input readOnly value={apiRoot+'/openapi.json'} onFocus={e=>e.target.select()}/></label>
    <div className="integration-actions"><button type="button" className="secondary" onClick={()=>void copy(apiRoot+'/openapi.json','规范地址')}><Copy size={15}/>复制地址</button><a className="integration-link" href={apiRoot+'/openapi.json'} download="openapi.json"><Download size={15}/>下载规范</a></div>
    <details className="integration-config"><summary>认证与权限说明</summary><p className="muted integration-footnote">请求头：Authorization: Bearer YOUR_TOKEN。系统管理仅限管理员；其他功能遵循账号在相应资源中的权限。安全考试期间暂停外部访问。</p></details>
   </Panel>
  </div>}
  <Panel title="令牌管理">
   <div className="section-actions"><h3>我的令牌</h3><button type="button" className="secondary" disabled={busy} onClick={()=>void load()}><RefreshCw size={15}/>刷新</button></div>
   {tokens.length===0?<p className="integration-empty muted">{busy?'正在加载令牌…':!loaded?'无法读取接入令牌，请刷新重试。':'暂无接入令牌。'}</p>:<div className="table-scroll"><table className="responsive-record-table"><thead><tr><th>名称</th><th>创建时间</th><th>到期时间</th><th>状态</th><th>操作</th></tr></thead><tbody>{tokens.map(token=><tr key={token.id}><td data-label="名称">{token.name}</td><td data-label="创建时间">{date(token.created_at)}</td><td data-label="到期时间">{date(token.expires_at)}</td><td data-label="状态">{token.revoked_at?'已撤销':mfaProtected?'不可用（多因素认证）':token.active?(token.read_only?'有效 · 只读':'有效'):'不可用或已过期'}</td><td data-label="操作">{!token.revoked_at&&<button type="button" className="secondary" disabled={busy||!loaded} onClick={()=>void revoke(token)}><Trash2 size={15}/>撤销</button>}</td></tr>)}</tbody></table></div>}
  </Panel>
  </div>
 </>;
}
