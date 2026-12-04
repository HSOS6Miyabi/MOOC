import {useEffect,useRef,useState} from 'react';
import {MessageCircle,Send,X} from 'lucide-react';
import {request,streamAssistant} from '../lib/api';
import {ErrorMessage} from './ui';
import CodeEditor from './CodeEditor';

type ClassOption={id:string;name:string};
export default function AskAI({classId:fixedClassId,classOptions,itemId,assessmentId,userId}:{classId?:string;classOptions?:ClassOption[];itemId?:string;assessmentId?:string;userId:string}){
 const [chosenClass,setChosenClass]=useState('');
 const classId=fixedClassId??(classOptions?.some(option=>option.id===chosenClass)?chosenClass:classOptions?.length===1?classOptions[0].id:'');
 const [open,setOpen]=useState(false);
 const [available,setAvailable]=useState(false);
 const [configured,setConfigured]=useState(false);
 const [conversation,setConversation]=useState<string|null>(null);
 const [messages,setMessages]=useState<any[]>([]);
 const [text,setText]=useState('');
 const [selectedText,setSelectedText]=useState('');
 const [errorText,setErrorText]=useState('');
 const [codeText,setCodeText]=useState('');
 const [showContext,setShowContext]=useState(false);
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const canAsk=available&&Boolean(classId);
 const generation=useRef(0),bottom=useRef<HTMLDivElement>(null),streamController=useRef<AbortController|null>(null);

 useEffect(()=>{
  const check=()=>void request('/assistant/options').then(value=>{setAvailable(value.available);setConfigured(value.configured);}).catch(()=>setAvailable(false));
  check();
  const timer=setInterval(check,15000);
  return()=>clearInterval(timer);
 },[classId]);
 useEffect(()=>()=>{generation.current++;streamController.current?.abort();streamController.current=null;},[]);
 useEffect(()=>{
  streamController.current?.abort();streamController.current=null;
  generation.current++;
  setConversation(null);setMessages([]);setError('');setBusy(false);setText('');
  setSelectedText('');setErrorText('');setCodeText('');setShowContext(false);
  if(!classId)return;
  const key=`smartcourse-ai:${userId}:${classId}:${itemId||assessmentId||'class'}`;
  const id=localStorage.getItem(key);
  if(id){
   const current=generation.current;
   void request(`/assistant/conversations/${id}`).then(value=>{
    if(current===generation.current){setConversation(id);setMessages(value.messages);}
   }).catch(()=>localStorage.removeItem(key));
  }
 },[classId,itemId,assessmentId,userId]);
 useEffect(()=>{bottom.current?.scrollIntoView({behavior:'smooth',block:'nearest'});},[messages,open]);

 function captureSelection(){
  const value=window.getSelection()?.toString().trim()||'';
  if(!value){setError('请先在课程正文、题目或其他可选文本中选中需要附带的内容。');return;}
  setSelectedText(value.slice(0,8000));
  setShowContext(true);
  setError('');
 }
 async function send(){
  if(!text.trim()||busy||!canAsk)return;
  if(codeText.length>30000){setError('附带的代码最多 30000 个字符，请缩短后发送。');return;}
  setBusy(true);setError('');
  const current=generation.current,content=text.trim();
  const controller=new AbortController();
  streamController.current?.abort();
  streamController.current=controller;
  const context={selected_text:selectedText.trim(),error:errorText.trim(),code:codeText.trim()};
  setText('');
  try{
   let id=conversation;
   if(!id){
    id=(await request('/assistant/conversations','POST',{class_id:classId,item_id:itemId||null,assessment_id:assessmentId||null})).id;
    if(current!==generation.current)return;
    setConversation(id);
    localStorage.setItem(`smartcourse-ai:${userId}:${classId}:${itemId||assessmentId||'class'}`,id!);
   }
   const contextCount=[context.selected_text,context.error,context.code].filter(Boolean).length;
   const pendingId='pending-ai-'+crypto.randomUUID();
   setMessages(previous=>[...previous,{role:'user',content,context_count:contextCount},{id:pendingId,role:'assistant',content:'',sources:[]}]);
   await streamAssistant(`/assistant/conversations/${id}/messages/stream`,{content,context},(event,data)=>{
    if(current!==generation.current)return;
    if(event==='meta'){
     setMessages(previous=>previous.map(message=>message.id===pendingId?{...message,server_id:data.id||null,sources:data.sources||[]}:message));
    }else if(event==='delta'){
     const delta=String(data?.content||'');
     setMessages(previous=>previous.map(message=>message.id===pendingId?{...message,content:(message.content||'')+delta}:message));
    }else if(event==='done'){
     setMessages(previous=>previous.map(message=>message.id===pendingId?{...message,id:message.server_id||data?.id||pendingId,server_id:undefined}:message));
    }
   },controller.signal);
   if(current===generation.current){
    setSelectedText('');setErrorText('');setCodeText('');setShowContext(false);
   }
  }catch(e){
   if((e as Error).name==='AbortError')return;
   if(current===generation.current){
    setMessages(previous=>previous.filter(message=>!String(message.id||'').startsWith('pending-ai-')||message.content));
    setError((e as Error).message);setText(content);
   }
  }finally{
   if(streamController.current===controller)streamController.current=null;
   if(current===generation.current)setBusy(false);
  }
 }

 return <div className={`ai-widget${open?' ai-open':''}`}>
  {open&&<section className="ai-window" aria-label="问 AI">
   <div className="ai-heading">
    <div><strong>问 AI</strong><small>{itemId?'当前课程辅导':assessmentId?'当前作业或实验辅导':'教学班学习辅导'}</small></div>
    <button className="icon" aria-label="关闭 AI" onClick={()=>setOpen(false)}><X size={18}/></button>
   </div>
   {classOptions&&<div className="ai-class-picker"><label>辅导教学班<select aria-label="辅导教学班" value={classId} disabled={busy} onChange={event=>setChosenClass(event.target.value)}><option value="">请选择教学班</option>{classOptions.map(option=><option key={option.id} value={option.id}>{option.name}</option>)}</select></label></div>}
   <div className="ai-messages" aria-live="polite">
    <p className="ai-intro">可以提问知识点、学习思路或调试方法，也可以附带选中的文本、报错和自己的代码。请独立完成作业，助教会给出提示。</p>
    {messages.map((message,index)=><div key={message.id||index} className={'ai-message '+message.role}>
     <small>{message.role==='user'?'我':'AI 助教'}</small>
     <p>{message.content}</p>
     {message.context_count>0&&<small className="muted">已附带 {message.context_count} 项上下文</small>}
     {message.sources?.length>0&&<div className="ai-sources">参考：{message.sources.map((source:any)=><span key={source.item_id||source.assessment_id}><strong>{source.title}</strong>{source.location&&<> · {source.location}</>}{source.excerpt&&<small className="muted">{source.excerpt}</small>}</span>)}</div>}
    </div>)}
    {busy&&<p className="muted">正在思考…</p>}
    <div ref={bottom}/>
   </div>
   <div className="ai-compose">
    <ErrorMessage message={error}/>
    {!classId&&<p className="muted">{classOptions?.length?'请选择需要辅导的教学班。':'加入教学班后即可使用课程辅导。'}</p>}
    {!available&&<p className="muted">{configured?'考试作答期间暂停 AI 辅导。':'机构尚未配置 AI 服务。'}</p>}
    <div className="section-actions">
     <button type="button" className="text-button" disabled={!canAsk||busy} onClick={captureSelection}>附带选中文本</button>
     <button type="button" className="text-button" disabled={!canAsk||busy} onClick={()=>setShowContext(value=>!value)}>{showContext?'收起附加内容':'附加报错或代码'}</button>
    </div>
    {(showContext||selectedText)&&<div className="ai-context" aria-label="附加内容">
     <label>选中文本<textarea rows={3} maxLength={8000} value={selectedText} disabled={!canAsk||busy} onChange={e=>setSelectedText(e.target.value)} placeholder="可通过“附带选中文本”自动填入，也可以手动粘贴。"/></label>
     <label>报错信息<textarea rows={3} maxLength={12000} value={errorText} disabled={!canAsk||busy} onChange={e=>setErrorText(e.target.value)} placeholder="粘贴编译错误、运行错误或其他提示。"/></label>
     <div className="ai-code-context"><div className="section-actions"><strong>我的代码</strong><small className={codeText.length>30000?'error':'muted'}>{codeText.length} / 30000</small></div><CodeEditor label="我的代码" value={codeText} onChange={setCodeText} height={160} readOnly={!canAsk||busy}/></div>
    </div>}
    <form onSubmit={e=>{e.preventDefault();void send();}}>
     <textarea aria-label="向 AI 提问" rows={3} maxLength={8000} value={text} disabled={!canAsk||busy} onChange={e=>setText(e.target.value)} placeholder="你遇到了什么具体问题？"/>
     <button type="submit" aria-label="发送问题" disabled={!canAsk||busy||!text.trim()||codeText.length>30000}><Send size={17}/></button>
    </form>
    <button className="text-button" disabled={!canAsk||busy} onClick={()=>{generation.current++;setMessages([]);setConversation(null);setSelectedText('');setErrorText('');setCodeText('');setShowContext(false);localStorage.removeItem(`smartcourse-ai:${userId}:${classId}:${itemId||assessmentId||'class'}`);}}>开始新对话</button>
   </div>
  </section>}
  {!open&&<button className="ai-toggle" onClick={()=>setOpen(true)} aria-expanded={false}><MessageCircle size={20}/>问 AI</button>}
 </div>;
}
