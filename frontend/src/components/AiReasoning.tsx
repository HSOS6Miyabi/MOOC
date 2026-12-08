import './ai-reasoning.css';

export type ReasoningEffort = 'off' | 'low' | 'high' | 'xhigh';
export type ModelProtocol = 'chat_completions' | 'responses';
export type ReasoningStyle = 'auto' | 'compatible' | 'openai' | 'deepseek' | 'dashscope' | 'legacy';

const allEfforts:ReasoningEffort[]=['off','low','high','xhigh'];
export function effectiveEffort(value:ReasoningEffort,options?:readonly ReasoningEffort[]):ReasoningEffort {
 const available=options?.length?options:allEfforts;
 return available.includes(value)?value:available[0];
}

export function ReasoningEffortControl({value,onChange,disabled=false,options,note,label='思考强度'}:{value:ReasoningEffort;onChange:(value:ReasoningEffort)=>void;disabled?:boolean;options?:readonly ReasoningEffort[];note?:string;label?:string}) {
 const available=options?.length?options:allEfforts;
 return <label className="ai-effort-control">思考强度<select aria-label={label} value={effectiveEffort(value,available)} disabled={disabled||available.length===1} onChange={e=>onChange(e.target.value as ReasoningEffort)}>
  <option value="off" disabled={!available.includes('off')}>关闭</option><option value="low" disabled={!available.includes('low')}>低</option><option value="high" disabled={!available.includes('high')}>高</option><option value="xhigh" disabled={!available.includes('xhigh')}>极高</option>
 </select><small className="muted">{note||(available.length===1?'当前服务未提供可调节的思考强度。':'实际可用强度由所选模型决定。')}</small></label>;
}

export function ThinkingStatus({active}:{active:boolean}) {
 return active?<p className="ai-thinking-status muted" role="status"><span aria-hidden="true" className="ai-thinking-indicator"/>正在思考…</p>:null;
}

export function ReasoningDisclosure({reasoning}:{reasoning?:string|null}) {
 if(!reasoning?.trim())return null;
 return <details className="ai-reasoning"><summary>思考过程 / 推理摘要</summary><pre>{reasoning}</pre></details>;
}

export function ModelProtocolFields({protocol,style,onProtocolChange,onStyleChange}:{protocol:ModelProtocol;style:ReasoningStyle;onProtocolChange:(value:ModelProtocol)=>void;onStyleChange:(value:ReasoningStyle)=>void}) {
 return <><label>接口协议<select value={protocol} onChange={e=>onProtocolChange(e.target.value as ModelProtocol)}><option value="chat_completions">Chat Completions API</option><option value="responses">Responses API</option></select></label>
 <label>推理参数格式<select value={style} onChange={e=>onStyleChange(e.target.value as ReasoningStyle)}><option value="auto">自动识别</option><option value="compatible">通用兼容格式</option><option value="legacy">不支持推理参数的模型</option><option value="openai">OpenAI</option><option value="deepseek">DeepSeek</option><option value="dashscope">阿里云百炼</option></select></label></>;
}
