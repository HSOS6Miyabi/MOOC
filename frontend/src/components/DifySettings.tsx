import {effectiveEffort,ReasoningEffortControl,ReasoningDisclosure,ThinkingStatus,type ReasoningEffort} from './AiReasoning';
import {useCallback,useEffect,useState} from 'react';
import {request} from '../lib/api';
import {Panel,ErrorMessage} from './ui';
type Config={enabled:boolean;base_url:string;mode:'dataset'|'chat';dataset_id:string|null;api_key_configured:boolean;inputs:Record<string,unknown>;allowed_base_urls:string[]};
type TestResult={reasoning?:string;ok:boolean;count?:number;answer?:string;sources?:{title:string;excerpt:string}[]};
export default function DifySettings({classId,readOnly=false}:{classId:string;readOnly?:boolean}){
 const [saved,setSaved]=useState<Config|null>(null),[config,setConfig]=useState<Config|null>(null),[key,setKey]=useState(''),[inputs,setInputs]=useState('{}'),[clearKey,setClearKey]=useState(false),[query,setQuery]=useState('请介绍本课程的主要内容'),[result,setResult]=useState<TestResult|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState<'save'|'test'|null>(null),[loading,setLoading]=useState(true);
 const [effort,setEffort]=useState<ReasoningEffort>('off');
 const path=`/classes/${classId}/dify` as const;
 const apply=useCallback((value:Config)=>{setSaved(value);setConfig(value);setInputs(JSON.stringify(value.inputs,null,2));setKey('');setClearKey(false);},[]);
 const load=useCallback(async()=>{setLoading(true);setError('');try{apply(await request<Config>(path));}catch(e){setError((e as Error).message);}finally{setLoading(false);}},[path,apply]);
 useEffect(()=>{void load();},[load]);
 const dirty=!!config&&!!saved&&(config.enabled!==saved.enabled||config.base_url!==saved.base_url||config.mode!==saved.mode||(config.mode==='dataset'?config.dataset_id!==saved.dataset_id:inputs!==JSON.stringify(saved.inputs,null,2))||!!key.trim()||clearKey);
 const sameConnection=!!config&&!!saved&&config.base_url===saved.base_url&&config.mode===saved.mode&&(config.mode!=='dataset'||config.dataset_id===saved.dataset_id);
 const keyConfigured=!!saved?.api_key_configured&&sameConnection&&!clearKey;
 const approved=!!config&&config.allowed_base_urls.includes(config.base_url);
 function change(patch:Partial<Config>){if(config)setConfig({...config,...patch});setResult(null);setNotice('');setError('');}
 async function save(){
  if(readOnly||!config||busy)return;
  setBusy('save');setError('');setNotice('');setResult(null);
  try{
   let parsed:unknown={};
   if(config.mode==='chat'){try{parsed=JSON.parse(inputs);}catch{throw new Error('应用输入必须为有效的 JSON 对象。');}if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error('应用输入必须为 JSON 对象。');}
   if(config.enabled&&(!approved||(!key.trim()&&!keyConfigured)))throw new Error('请选择已批准的服务并配置 API Key。');
   const value=await request<Config>(path,'PATCH',{...config,api_key:key,clear_api_key:clearKey,inputs:parsed});apply(value);setNotice('Dify 配置已保存。');
  }catch(e){setError((e as Error).message);}finally{setBusy(null);}
 }
 async function test(){
  if(readOnly||busy||dirty||!saved?.api_key_configured)return;
  setBusy('test');setError('');setResult(null);setNotice('');
  try{setResult(await request<TestResult>(`${path}/test`,'POST',{query,reasoning_effort:effectiveEffort(effort,saved.mode==='chat'&&Object.prototype.hasOwnProperty.call(saved.inputs,'reasoning_effort')?undefined:['off'])}));}catch(e){setError((e as Error).message);}finally{setBusy(null);}
 }
 return <div className="dify-settings"><Panel title="Dify 智能知识库与助教"><ErrorMessage message={error}/>{notice&&<p role="status" className="notice">{notice}</p>}
 {loading?<p className="muted">正在读取配置…</p>:!config?<button className="secondary" onClick={()=>void load()}>重新加载</button>:<>
 <div className="section-actions"><span className="muted">连接已有 Dify 知识库或对话应用。</span><span className={'insight-status '+(saved?.enabled?'status-resolved':'status-dismissed')}>{saved?.enabled?'已启用':'未启用'}</span></div>
 <p className="muted">仅连接本班学生有权访问的资料。系统模型负责学术诚信检查。</p>
 {config.allowed_base_urls.length===0&&<p className="dify-warning" role="status">暂无可用服务。请联系管理员配置 DIFY_ALLOWED_BASE_URLS。</p>}
 <form onSubmit={e=>{e.preventDefault();void save();}}>
 <fieldset disabled={!!busy||readOnly} style={{border:0,padding:0,margin:0,minWidth:0}}>
 <label className="checkbox"><input type="checkbox" checked={config.enabled} disabled={config.allowed_base_urls.length===0&&!config.enabled} onChange={e=>{if(e.target.checked)setClearKey(false);change({enabled:e.target.checked,base_url:config.base_url||config.allowed_base_urls[0]||''});}}/>启用 Dify</label>
 <div className="form-grid">
 <label>API 地址<select aria-label="API 地址" required={config.enabled} value={config.base_url} onChange={e=>change({base_url:e.target.value})}><option value="">选择 Dify 服务</option>{config.base_url&&!approved&&<option value={config.base_url}>{config.base_url}（未获批准）</option>}{config.allowed_base_urls.map(url=><option key={url} value={url}>{url}</option>)}</select></label>
 <label>接入方式<select aria-label="接入方式" value={config.mode} onChange={e=>change({mode:e.target.value as Config['mode']})}><option value="dataset">知识库检索（Dataset API）</option><option value="chat">对话应用（Chat API）</option></select></label>
 {config.mode==='dataset'&&<label>知识库 UUID<input aria-label="知识库 UUID" required={config.enabled} value={config.dataset_id||''} onChange={e=>change({dataset_id:e.target.value||null})} placeholder="Dify 知识库 ID"/></label>}
 <label>API Key<input aria-label="API Key" type="password" autoComplete="new-password" required={config.enabled&&!keyConfigured} disabled={clearKey} value={key} onChange={e=>{setKey(e.target.value);setResult(null);setNotice('');}} placeholder={keyConfigured?'已配置，留空保留':'填写对应 API Key'}/><small className="dify-help">{keyConfigured?'密钥已保存，仅服务端可读。':'请输入所选接入方式对应的密钥。'}</small></label>
 </div>
 {config.mode==='chat'&&<label>对话应用固定输入（JSON）<textarea aria-label="对话应用固定输入（JSON）" rows={4} value={inputs} onChange={e=>{setInputs(e.target.value);setResult(null);setNotice('');}}/><small className="dify-help">填写应用要求的输入字段，无额外输入时使用空对象。若应用定义了 reasoning_effort 输入变量，请在此配置该字段，客户端将传入所选强度。</small></label>}
 {saved?.api_key_configured&&<label className="checkbox"><input type="checkbox" checked={clearKey} disabled={config.enabled} onChange={e=>{setClearKey(e.target.checked);if(e.target.checked)setKey('');setResult(null);setNotice('');}}/>清除已有密钥（须停用）</label>}
 {!readOnly&&<div className="section-actions"><button disabled={!!busy||(config.enabled&&!approved)} type="submit">{busy==='save'?'正在保存…':'保存 Dify 配置'}</button>{dirty&&<button type="button" className="secondary" onClick={()=>{if(saved)apply(saved);setResult(null);setError('');setNotice('');}}>取消修改</button>}</div>}
 </fieldset>
 </form>
 {!readOnly&&<><div className="section-actions"><h3>连接测试</h3></div>
 {dirty&&<p className="dify-help">请先保存修改，再测试当前配置。</p>}
 {saved?.mode==='chat'&&<><ReasoningEffortControl value={effort} options={Object.prototype.hasOwnProperty.call(saved.inputs,'reasoning_effort')?undefined:['off']} note={Object.prototype.hasOwnProperty.call(saved.inputs,'reasoning_effort')?undefined:'思考模式由 Dify 应用配置决定。'} onChange={setEffort} disabled={!!busy}/><ThinkingStatus active={busy==='test'}/></>}
 <form className="dify-test" onSubmit={e=>{e.preventDefault();void test();}}><label>测试问题<input aria-label="Dify 测试问题" value={query} onChange={e=>{setQuery(e.target.value);setResult(null);}} required disabled={!!busy}/></label><button type="submit" className="secondary" disabled={!!busy||dirty||!query.trim()||!saved?.api_key_configured||!saved.allowed_base_urls.includes(saved.base_url)}>{busy==='test'?'正在测试…':'测试已保存配置'}</button></form>
 {result&&<div role="status" className="dify-result"><strong>连接成功{typeof result.count==='number'?'，检索到 '+result.count+' 个分段':''}。</strong>{result.reasoning&&<ReasoningDisclosure reasoning={result.reasoning}/>}{result.answer&&<p style={{whiteSpace:'pre-wrap'}}>{result.answer}</p>}{result.sources?.map((source,index)=><p key={index}><strong>{source.title}</strong><br/>{source.excerpt}</p>)}{result.count===0&&<p>服务可连接，本次问题未检索到匹配资料。</p>}</div>}</>}
 </>}
 </Panel></div>;
}
