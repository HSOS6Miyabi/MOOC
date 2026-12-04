import {useEffect,useState} from 'react';
import {request} from '../lib/api';
import {Panel,ErrorMessage} from './ui';
type Config={enabled:boolean;base_url:string;mode:'dataset'|'chat';dataset_id:string|null;api_key_configured:boolean;inputs:Record<string,unknown>;allowed_base_urls:string[]};
export default function DifySettings({classId}:{classId:string}){
 const [config,setConfig]=useState<Config|null>(null),[key,setKey]=useState(''),[inputs,setInputs]=useState('{}'),[clearKey,setClearKey]=useState(false),[query,setQuery]=useState('请介绍本课程的主要内容'),[result,setResult]=useState<any>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const path=`/classes/${classId}/dify` as const;
 useEffect(()=>{let alive=true;request<Config>(path).then(value=>{if(alive){setConfig(value);setInputs(JSON.stringify(value.inputs,null,2));}}).catch(e=>{if(alive)setError(e.message);});return()=>{alive=false;};},[classId,path]);
 async function save(){
  if(!config)return;
  setBusy(true);setError('');setNotice('');setResult(null);
  try{const value=await request<Config>(path,'PATCH',{...config,api_key:key,clear_api_key:clearKey,inputs:JSON.parse(inputs)});setConfig(value);setKey('');setClearKey(false);setNotice('Dify 配置已保存。');}catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 async function test(){
  setBusy(true);setError('');setResult(null);setNotice('');
  try{setResult(await request(`${path}/test`,'POST',{query}));}catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 return <Panel title="Dify 智能知识库与助教"><ErrorMessage message={error}/>{notice&&<p role="status" className="notice">{notice}</p>}
 {!config?<p className="muted">正在读取配置…</p>:<><p className="muted">连接已有 Dify 知识库或对话应用。请使用仅包含本班学生可访问资料的知识库或教学应用。AI 助教继续使用系统模型进行学术诚信检查。</p>
 {config.allowed_base_urls.length===0&&<p className="notice">请联系管理员配置 DIFY_ALLOWED_BASE_URLS。</p>}
 <form onSubmit={e=>{e.preventDefault();void save();}}>
 <label className="checkbox"><input type="checkbox" checked={config.enabled} onChange={e=>setConfig({...config,enabled:e.target.checked})}/>启用 Dify</label>
 <div className="form-grid">
 <label>API 地址<select aria-label="API 地址" required={config.enabled} value={config.base_url} onChange={e=>setConfig({...config,base_url:e.target.value})}><option value="">选择 Dify 服务</option>{config.base_url&&!config.allowed_base_urls.includes(config.base_url)&&<option value={config.base_url}>{config.base_url}（未获批准）</option>}{config.allowed_base_urls.map(url=><option key={url} value={url}>{url}</option>)}</select></label>
 <label>接入方式<select aria-label="接入方式" value={config.mode} onChange={e=>setConfig({...config,mode:e.target.value as Config['mode']})}><option value="dataset">知识库检索（Dataset API）</option><option value="chat">对话应用（Chat API）</option></select></label>
 {config.mode==='dataset'&&<label>知识库 UUID<input required={config.enabled} value={config.dataset_id||''} onChange={e=>setConfig({...config,dataset_id:e.target.value||null})} placeholder="Dify 知识库 ID"/></label>}
 <label>API Key<input type="password" autoComplete="new-password" value={key} onChange={e=>setKey(e.target.value)} placeholder={config.api_key_configured?'已配置，留空保留':'填写对应 API Key'}/></label>
 </div>
 {config.mode==='chat'&&<label>对话应用固定输入（JSON）<textarea rows={4} value={inputs} onChange={e=>setInputs(e.target.value)}/></label>}
 <label className="checkbox"><input type="checkbox" checked={clearKey} onChange={e=>setClearKey(e.target.checked)}/>清除已有密钥（须停用）</label>
 <button disabled={busy||(config.enabled&&!config.allowed_base_urls.includes(config.base_url))} type="submit">保存 Dify 配置</button>
 </form>
 <div className="section-actions"><h3>连接测试</h3></div><div className="inline-form"><input aria-label="Dify 测试问题" value={query} onChange={e=>setQuery(e.target.value)}/><button className="secondary" disabled={busy||!query.trim()||!config.api_key_configured} onClick={()=>void test()}>测试已保存配置</button></div>
 {result&&<div role="status"><p>连接成功{typeof result.count==='number'?'，检索到 '+result.count+' 个分段':''}。</p>{result.answer&&<p>{result.answer}</p>}{result.sources?.map((source:any,index:number)=><p key={index}><strong>{source.title}</strong><br/>{source.excerpt}</p>)}</div>}
 </>}
 </Panel>;
}
