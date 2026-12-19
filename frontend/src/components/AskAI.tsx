import Markdown from 'react-markdown';
import {AssistantCode} from './AssistantCode';
import remarkGfm from 'remark-gfm';
import {effectiveEffort,ReasoningDisclosure,ThinkingStatus,type ReasoningEffort} from './AiReasoning';
import {UserIdentity,CurrentAvatarContext} from './UserAvatar';
import {memo,useCallback,useDeferredValue,useContext,useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {MessageCircle,ArrowUp,X,History,SquarePen,Sparkles,Quote,Paperclip,Brain,ChevronDown,GraduationCap} from 'lucide-react';
import {ApiError,request,streamAssistant,type ApiRequestPath} from '../lib/api';
import {ErrorMessage} from './ui';
import {useNavigationProtection} from '../lib/navigationGuard';
import CodeEditor from './CodeEditor';
import {makeCodeHistory} from '../lib/codeHistory';
import {withRequestTimeout} from '../lib/requestTimeout';
import ConversationHistory from './ConversationHistory';
import './ask-ai.css';

const AssistantMarkdown=memo(function AssistantMarkdown({content}:{content:string}){
 const markdown=useDeferredValue(content);
 return <div className="ai-markdown">
      <Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
       code:AssistantCode,
       img:({alt})=><span>{alt}</span>,
       a:({href,children})=>href&&/^https?:\/\//i.test(href)?<a href={href} target="_blank" rel="noopener noreferrer">{children}</a>:<span>{children}</span>,
       table:({children})=><div className="ai-table"><table>{children}</table></div>
      }}>{markdown}</Markdown>
     </div>;
});




const levels={off:'关闭',low:'低',high:'高',xhigh:'极高'};
function EffortPicker({options,value,onChange,disabled}:{options:ReasoningEffort[];value:ReasoningEffort;onChange:(v:ReasoningEffort)=>void;disabled:boolean}){
 const [expanded,setExpanded]=useState(false);
 const root=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null);
 const index=options.indexOf(value);
 useEffect(()=>{
  if(!expanded)return;
  const dismiss=(event:PointerEvent)=>{if(!root.current?.contains(event.target as Node))setExpanded(false);};
  document.addEventListener('pointerdown',dismiss);
  return()=>document.removeEventListener('pointerdown',dismiss);
 },[expanded]);
 return <div ref={root} className="ai-level" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setExpanded(false);}} onKeyDown={e=>{
  if(e.key==='Escape'&&expanded){e.preventDefault();e.stopPropagation();setExpanded(false);trigger.current?.focus();}
 }}>
  <button type="button" ref={trigger} aria-label="思考强度" aria-expanded={expanded} disabled={disabled} onClick={()=>setExpanded(!expanded)}><Brain size={16}/>思考 <b>{levels[value]}</b><ChevronDown size={13}/></button>
  {expanded&&<div className="ai-level-menu">
   <div><strong>思考强度</strong><button type="button" disabled={index===0} onClick={()=>onChange(options[0])}>恢复默认</button></div>
   <input type="range" aria-label="调节思考强度" min={0} max={options.length-1} value={index} aria-valuetext={levels[value]} onChange={e=>onChange(options[Number(e.target.value)])}/>
   <div>{options.map(option=><button key={option} type="button" aria-pressed={option===value} onClick={()=>{onChange(option);setExpanded(false);trigger.current?.focus();}}>{levels[option]}</button>)}</div>
  </div>}
 </div>;
}

type ClassOption={id:string;name:string};
export default function AskAI({classId:fixedClassId,classOptions,itemId,assessmentId,userId}:{classId?:string;classOptions?:ClassOption[];itemId?:string;assessmentId?:string;userId:string}){
 const identity=useContext(CurrentAvatarContext);
 const [chosenClass,setChosenClass]=useState('');
 const classId=fixedClassId??(classOptions?.some(option=>option.id===chosenClass)?chosenClass:classOptions?.length===1?classOptions[0].id:'');
 const [entries,setEntries]=useState<{mobile:HTMLElement|null;desktop:HTMLElement|null}>({mobile:null,desktop:null});
 useEffect(()=>setEntries({mobile:document.getElementById('mobile-ai-entry'),desktop:document.getElementById('desktop-ai-entry')}),[]);
 const [open,setOpen]=useState(false),[mobile,setMobile]=useState(()=>window.matchMedia('(max-width:760px)').matches);
 const windowRef=useRef<HTMLElement>(null),launchRef=useRef<HTMLButtonElement>(null),closeRef=useRef<HTMLButtonElement>(null),wasOpen=useRef(false),capturedSelection=useRef('');
 const [availabilityError,setAvailabilityError]=useState(''),[checkRevision,setCheckRevision]=useState(0);
 const accessBlocked=useRef(false);
 const [historyBusy,setHistoryBusy]=useState(false),historyBusyRef=useRef(false);
 const onHistoryBusyChange=useCallback((active:boolean)=>{historyBusyRef.current=active;setHistoryBusy(active);},[]);
 useEffect(()=>{const query=window.matchMedia('(max-width:760px)');const changed=()=>setMobile(query.matches);query.addEventListener('change',changed);return()=>query.removeEventListener('change',changed);},[]);
 useEffect(()=>{if(open){wasOpen.current=true;closeRef.current?.focus({preventScroll:true});}else if(wasOpen.current){wasOpen.current=false;launchRef.current?.focus({preventScroll:true});}},[open]);
 useEffect(()=>{if(!open)return;const panel=windowRef.current;if(!panel)return;const overflow=document.body.style.overflow;if(mobile){document.body.style.overflow='hidden';if(!panel.contains(document.activeElement))closeRef.current?.focus({preventScroll:true});}
  const keydown=(event:KeyboardEvent)=>{if(event.defaultPrevented||document.querySelector('dialog[open]'))return;
   if(event.key==='Escape'&&panel.contains(document.activeElement)){event.preventDefault();if(!historyBusyRef.current)setOpen(false);return;}
   if(!mobile||event.key!=='Tab')return;
   const targets=Array.from(panel.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),a[href],summary,[tabindex]:not([tabindex="-1"]),[contenteditable="true"]')).filter(element=>element.tabIndex>=0&&element.getClientRects().length>0&&getComputedStyle(element).visibility!=='hidden');
   const first=targets[0],last=targets.at(-1);if(!first||!last)return;
   if(event.shiftKey&&(document.activeElement===first||!panel.contains(document.activeElement))){event.preventDefault();last.focus();}
   else if(!event.shiftKey&&(document.activeElement===last||!panel.contains(document.activeElement))){event.preventDefault();first.focus();}
  };document.addEventListener('keydown',keydown);return()=>{document.removeEventListener('keydown',keydown);if(mobile)document.body.style.overflow=overflow;};
 },[open,mobile]);
 const [available,setAvailable]=useState<boolean|null>(null);
 const [configured,setConfigured]=useState(false);
 const [enabled,setEnabled]=useState(true),[assistantName,setAssistantName]=useState('课程 AI 助教'),[welcome,setWelcome]=useState('');
 const [historyAvailable,setHistoryAvailable]=useState(false),[showHistory,setShowHistory]=useState(false),[conversationTitle,setConversationTitle]=useState(''),[conversationContext,setConversationContext]=useState(''),[hasMore,setHasMore]=useState(false),[historyLoading,setHistoryLoading]=useState(false),[olderLoading,setOlderLoading]=useState(false);
 const storageKey=`smartcourse-ai:${userId}:${classId}:${itemId||assessmentId||'class'}`;
 const [conversation,setConversation]=useState<string|null>(null);
 const [messages,setMessages]=useState<any[]>([]);
 const [effort,setEffort]=useState<ReasoningEffort>('off'),[effortOptions,setEffortOptions]=useState<ReasoningEffort[]|undefined>();
 const selectedEffort=effectiveEffort(effort,effortOptions);
 const [text,setText]=useState('');
 const [selectedText,setSelectedText]=useState('');
 const [errorText,setErrorText]=useState('');
 const [codeText,setCodeText]=useState('');
 const [showContext,setShowContext]=useState(false);
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const canAsk=available===true&&Boolean(classId)&&!historyLoading&&!olderLoading&&!historyBusy;
 const hasDraft=!!(text.trim()||selectedText.trim()||errorText.trim()||codeText.trim());
 const draftMessage='尚有未发送的提问或附加内容，是否放弃？';
 const canDiscard=()=>!hasDraft||window.confirm(draftMessage);
 useNavigationProtection(!busy&&hasDraft,draftMessage);
 const generation=useRef(0),messageSequence=useRef(0),messageList=useRef<HTMLDivElement>(null),keepScroll=useRef<number|null>(null),streamController=useRef<AbortController|null>(null);

 useEffect(()=>{
  let active=true;let checkController:AbortController|null=null;
  setAvailable(null);setHistoryAvailable(false);setEffortOptions(undefined);setEnabled(true);setAssistantName('课程 AI 助教');setWelcome('');setAvailabilityError('');
  const clearUnavailableHistory=()=>{
   generation.current++;streamController.current?.abort();setShowHistory(false);setMessages([]);setConversation(null);
   setConversationTitle('');setConversationContext('');setHasMore(false);setBusy(false);setHistoryLoading(false);setOlderLoading(false);
  };
  const check=()=>{
   if(accessBlocked.current)return;
   checkController?.abort();const controller=new AbortController();checkController=controller;
   void withRequestTimeout(signal=>request(classId?`/classes/${classId}/assistant`:'/assistant/options','GET',undefined,signal),
    {signal:controller.signal,message:'读取助教权限超时，请重试。'}).then(value=>{
   if(!active||controller.signal.aborted)return;
   setAvailabilityError('');setEffortOptions(value.reasoning_efforts);setAvailable(value.available);setConfigured(value.configured);setHistoryAvailable(value.history_available??value.available);setEnabled(value.enabled!==false);setAssistantName(value.name||'课程 AI 助教');setWelcome(value.welcome||'');
   if(value.history_available===false)clearUnavailableHistory();
  }).catch(e=>{if(active&&!controller.signal.aborted){setAvailable(false);setHistoryAvailable(false);clearUnavailableHistory();setAvailabilityError((e as Error).message||'暂时无法读取助教状态。');}});
  };
  const accessChanged=(event:Event)=>{
   const detail=(event as CustomEvent<{connected:boolean;accessMode?:'normal'|'exam'}>).detail;
   if(!detail||typeof detail.connected!=='boolean')return;
   if(!detail.connected||detail.accessMode==='exam'){
    accessBlocked.current=true;checkController?.abort();setAvailable(false);setHistoryAvailable(false);clearUnavailableHistory();
    setAvailabilityError(detail.connected?'考试作答期间暂停 AI 辅导。':'权限连接已中断，正在等待恢复。');return;
   }
   if(detail.accessMode==='normal'){accessBlocked.current=false;check();}
  };
  check();
  window.addEventListener('course-assistant-settings-changed',check);
  window.addEventListener('smartcourse-access-updated',accessChanged);
  return()=>{active=false;checkController?.abort();window.removeEventListener('course-assistant-settings-changed',check);
   window.removeEventListener('smartcourse-access-updated',accessChanged);};
 },[classId,checkRevision]);
 useEffect(()=>()=>{generation.current++;streamController.current?.abort();streamController.current=null;},[]);
 useEffect(()=>{
  streamController.current?.abort();streamController.current=null;
  generation.current++;
  setConversation(null);setMessages([]);setError('');setBusy(false);setText('');
  setSelectedText('');setErrorText('');setCodeText('');setShowContext(false);
  setShowHistory(false);setConversationTitle('');setConversationContext('');setHasMore(false);setHistoryLoading(false);setOlderLoading(false);
  if(!classId)return;
  let id:string|null=null;try{id=localStorage.getItem(storageKey);}catch{}
  if(id){
   const current=generation.current,controller=new AbortController();
   setHistoryLoading(true);
   void request(('/assistant/conversations/'+id) as ApiRequestPath,'GET',undefined,controller.signal).then(value=>{
    if(!controller.signal.aborted&&current===generation.current){setConversation(value.id);setMessages(value.messages);setConversationTitle(value.title||'');setConversationContext(value.context_title||'教学班学习辅导');setHasMore(!!value.has_more);}
   }).catch(e=>{if(controller.signal.aborted||current!==generation.current)return;if(e instanceof ApiError&&[403,404,410].includes(e.status)){try{localStorage.removeItem(storageKey);}catch{}}else setError('暂时无法恢复上次会话，请从历史会话中重新打开。');}).finally(()=>{if(!controller.signal.aborted&&current===generation.current)setHistoryLoading(false);});
   return()=>controller.abort();
  }
 },[classId,itemId,assessmentId,userId]);
 const followAnswer=useRef(true);
 useEffect(()=>{
  if(keepScroll.current!==null&&messageList.current){messageList.current.scrollTop=messageList.current.scrollHeight-keepScroll.current;keepScroll.current=null;}
  else if(followAnswer.current&&messageList.current){
   const box=messageList.current;
   const frame=requestAnimationFrame(()=>{if(followAnswer.current)box.scrollTop=box.scrollHeight;});
   return()=>cancelAnimationFrame(frame);
  }
 },[messages,open,showHistory]);

 function newConversation(){if(!canDiscard())return;resetConversation();}
 function resetConversation(preserveDraft=false){
  followAnswer.current=true;
  generation.current++;streamController.current?.abort();streamController.current=null;
  setConversation(null);setMessages([]);setConversationTitle('');setConversationContext('');setHasMore(false);setError('');setBusy(false);setOlderLoading(false);setHistoryLoading(false);
  if(!preserveDraft){setText('');setSelectedText('');setErrorText('');setCodeText('');setShowContext(false);}setShowHistory(false);
  try{localStorage.removeItem(storageKey);}catch{}
 }
 async function openConversation(id:string,signal:AbortSignal){
  if(id===conversation&&hasDraft){setShowHistory(false);return;}
  if(!canDiscard())return;
  const current=++generation.current;
  const value=await request(('/assistant/conversations/'+id) as ApiRequestPath,'GET',undefined,signal);
  if(signal.aborted||current!==generation.current)return;
  setConversation(id);setMessages(value.messages);setConversationTitle(value.title||'');setConversationContext(value.context_title||'教学班学习辅导');setHasMore(!!value.has_more);setError('');setText('');setSelectedText('');setErrorText('');setCodeText('');setShowContext(false);setShowHistory(false);
  try{if((value.item_id||null)===(itemId||null)&&(value.assessment_id||null)===(assessmentId||null))localStorage.setItem(storageKey,id);else localStorage.removeItem(storageKey);}catch{}
 }
 async function loadOlder(){
  if(!conversation||olderLoading||busy)return;
  const current=generation.current;
  setOlderLoading(true);setError('');
  try{const value=await request(('/assistant/conversations/'+conversation+'?offset='+messages.length) as ApiRequestPath);
   if(current!==generation.current)return;
   if(messageList.current)keepScroll.current=messageList.current.scrollHeight-messageList.current.scrollTop;
   setMessages(previous=>{const known=new Set(previous.map(message=>message.id));return [...value.messages.filter((message:any)=>!known.has(message.id)),...previous];});setHasMore(!!value.has_more);
  }catch(e){if(current===generation.current)setError((e as Error).message);}finally{if(current===generation.current)setOlderLoading(false);}
 }

 function captureSelection(){
  const selection=window.getSelection();
  const current=selection?.anchorNode&&!windowRef.current?.contains(selection.anchorNode)?selection.toString().trim():'';
  const value=current||capturedSelection.current;capturedSelection.current='';
  if(!value){setError('请先在课程正文、题目或其他可选文本中选中需要附带的内容。');return;}
  setSelectedText(value.slice(0,8000));
  setShowContext(true);
  setError('');
 }
 async function send(){
  if(!text.trim()||busy||!canAsk||historyBusyRef.current)return;
  if(codeText.length>30000){setError('附带的代码最多 30000 个字符，请缩短后发送。');return;}
  followAnswer.current=true;setBusy(true);setError('');
  const current=generation.current,content=text.trim();
  const controller=new AbortController();
  streamController.current?.abort();
  streamController.current=controller;
  const context={selected_text:selectedText.trim(),error:errorText.trim(),code:codeText.trim()};
  let completed=false;
  let id=conversation;
  setText('');
  try{
   if(!id){
    id=(await request('/assistant/conversations','POST',{class_id:classId,item_id:itemId||null,assessment_id:assessmentId||null})).id;
    if(current!==generation.current)return;
    setConversation(id);
    try{localStorage.setItem(storageKey,id!);}catch{}
    setConversationTitle(content.slice(0,120));
   }
   const contextCount=[context.selected_text,context.error,context.code].filter(Boolean).length;
   const pendingId=`pending-ai-${current}-${++messageSequence.current}`;
   setMessages(previous=>[...previous,{role:'user',content,context_count:contextCount,context},{id:pendingId,client_id:pendingId,role:'assistant',content:'',sources:[]}]);
   await streamAssistant(`/assistant/conversations/${id}/messages/stream`,{content,context,reasoning_effort:selectedEffort},(event,data)=>{
    if(current!==generation.current)return;
    if(event==='error')throw new Error(data.message||'回复中断，请重试。');
    if(event==='reset'){
     setMessages(previous=>previous.map(message=>message.id===pendingId?{...message,content:'',reasoning:'',sources:[]}:message));
    }else if(event==='meta'){
     setMessages(previous=>previous.map(message=>message.id===pendingId?{...message,server_id:data.id||null,sources:data.sources||[]}:message));
    }else if(event==='reasoning_delta'){
     const delta=String(data?.content||'');
     setMessages(previous=>previous.map(message=>message.id===pendingId?{...message,reasoning:(message.reasoning||'')+delta}:message));
    }else if(event==='delta'){
     const delta=String(data?.content||'');
     setMessages(previous=>previous.map(message=>message.id===pendingId?{...message,content:(message.content||'')+delta}:message));
    }else if(event==='done'){
     completed=true;
     setMessages(previous=>previous.map(message=>message.id===pendingId?{...message,id:data?.id||message.server_id||pendingId,sources:data?.sources??message.sources,server_id:undefined}:message));
    }
   },controller.signal);
   if(!completed&&current===generation.current)throw new Error('回复连接已中断，请重新打开历史会话查看处理结果。');
   if(current===generation.current){
    setSelectedText('');setErrorText('');setCodeText('');setShowContext(false);
    if(id){try{const saved=await request(('/assistant/conversations/'+id) as ApiRequestPath,'GET',undefined,controller.signal);if(current===generation.current){setMessages(previous=>{const known=new Set(saved.messages.map((message:any)=>message.id));const byId=new Map(previous.map(message=>[message.id,message]));return [...previous.filter(message=>message.id&&!known.has(message.id)&&!String(message.id).startsWith('pending-ai-')),...saved.messages.map((message:any)=>({...message,client_id:byId.get(message.id)?.client_id}))];});setConversationTitle(saved.title||'');setHasMore(!!saved.has_more);}}catch(e){if(current===generation.current&&!controller.signal.aborted)setError('回复已完成，但暂时无法刷新历史记录。可重新打开历史会话查看。');}}
   }
  }catch(e){
   if((e as Error).name==='AbortError')return;
   if(current===generation.current){
    setMessages(previous=>previous.filter(message=>!String(message.id||'').startsWith('pending-ai-')||message.content));
    setError((e as Error).message);setText(content);
    if(id&&!controller.signal.aborted){const failedId=id;try{const value=await request(('/assistant/conversations/'+failedId) as ApiRequestPath,'GET',undefined,controller.signal);if(current===generation.current){setMessages(value.messages);setHasMore(!!value.has_more);}}catch{}}
   }
  }finally{
   if(streamController.current===controller)streamController.current=null;
   if(current===generation.current)setBusy(false);
  }
 }

 const question=useRef<HTMLTextAreaElement>(null);
 const attachmentCount=[selectedText,errorText,codeText].filter(v=>v.trim()).length;
 const ready=!!classId&&available&&!availabilityError;
 const entry=mobile?entries.mobile:entries.desktop;
 const docked=!!entry;
 const launch=<button ref={launchRef} type="button" className="ai-toggle" onPointerDown={()=>{capturedSelection.current=window.getSelection()?.toString().trim()||'';}} onClick={()=>{const value=window.getSelection()?.toString().trim();if(value)capturedSelection.current=value;setOpen(true);}} aria-expanded={false} aria-label="问 AI" title="问 AI" aria-haspopup={mobile?'dialog':undefined}><MessageCircle size={20}/><span>问 AI</span></button>;
 return <div className={`ai-widget${open?' ai-open':''}${docked?(mobile?' ai-docked':' ai-desktop-docked'):''}`}>
  {open&&<section ref={windowRef} className="ai-window ai-chat" role={mobile?'dialog':'region'} aria-modal={mobile||undefined} aria-label="问 AI">
   <div className="ai-heading">
    <Sparkles size={19} aria-hidden="true"/>
    <div className="ai-heading-title"><strong>{assistantName}</strong>
     {classOptions?.length?<select aria-label="辅导教学班" value={classId} disabled={busy||historyLoading||olderLoading||historyBusy} onChange={event=>{if(!historyBusyRef.current&&event.target.value!==classId&&canDiscard())setChosenClass(event.target.value);}}><option value="">请选择教学班</option>{classOptions.map(option=><option key={option.id} value={option.id}>{option.name}</option>)}</select>:classId&&<small>{conversationContext||(itemId?'当前课程辅导':assessmentId?'当前作业或实验辅导':'教学班学习辅导')}</small>}
    </div>
    <div className="ai-heading-actions">
     {historyAvailable&&classId&&<>{!showHistory&&<button type="button" className="icon" title="开始新对话" aria-label="开始新对话" disabled={busy||historyLoading||olderLoading||historyBusy} onClick={newConversation}><SquarePen size={18}/></button>}
     <button className="icon" aria-label="历史会话" title="历史会话" disabled={busy||historyLoading||olderLoading||historyBusy} aria-pressed={showHistory} onClick={()=>setShowHistory(v=>!v)}><History size={19}/></button></>}
     <button ref={closeRef} type="button" className="icon" title="关闭 AI" aria-label="关闭 AI" disabled={historyBusy} onClick={()=>{if(!historyBusyRef.current)setOpen(false);}}><X size={19}/></button>
    </div>
   </div>
   {showHistory&&historyAvailable&&classId?<ConversationHistory key={classId} classId={classId} selected={conversation} onBusyChange={onHistoryBusyChange} onSelect={openConversation} onNew={newConversation} onBack={()=>setShowHistory(false)} onRename={(id,title)=>{if(id===conversation)setConversationTitle(title);}} onDelete={id=>{if(id===conversation){resetConversation(true);setShowHistory(true);}}}/>:<>
   <div className="ai-messages" ref={messageList} aria-live="polite" onScroll={event=>{
    const box=event.currentTarget;
    followAnswer.current=box.scrollHeight-box.scrollTop-box.clientHeight<64;
   }}>
    {historyLoading&&<p className="muted" role="status">正在恢复会话…</p>}
    {hasMore&&<button type="button" className="secondary ai-older" disabled={olderLoading||busy||!historyAvailable} onClick={()=>void loadOlder()}>{olderLoading?'正在加载…':'加载更早的消息'}</button>}
    {conversationTitle&&<div className="ai-current-title" title={conversationTitle}>{conversationTitle}</div>}
    {!historyLoading&&!messages.length&&<div className="ai-greeting">
     <span>{classId?<Sparkles size={26}/>:<GraduationCap size={28}/>}</span>
     <strong>{!classId?(classOptions?.length?'想聊哪门课？':'还没有加入教学班'):ready?'今天想学什么？':'课程 AI 助教'}</strong>
     {!classId?<p>{classOptions?.length?'在上方选择教学班，开始提问。':'通过教师分享的邀请链接加入教学班，即可提问。'}</p>:ready&&<>
      <p>{welcome||'一起梳理知识点、分析报错。遇到作业，我会给你提示，留出独立思考的空间。'}</p>
      {['举例解释一个知识点','帮我分析报错','给我一点解题提示'].map((label,i)=><button type="button" key={label} onClick={()=>{setText(old=>old||['请举例解释：','我遇到了这个报错：','请只给我思路提示：'][i]);question.current?.focus();}}>{label}</button>)}
     </>}
    </div>}
    {messages.map((message,index)=><div key={message.client_id||message.id||index} className={'ai-message '+message.role}>
     <small className="ai-message-identity">{message.role==='user'?<UserIdentity name={identity.name} username={identity.username} assetId={identity.assetId} size={24}/>:<>AI 助教</>}</small>
     {message.role==='assistant'&&<ReasoningDisclosure reasoning={message.reasoning}/>}
     {message.role==='assistant'?<AssistantMarkdown content={message.content}/>:<p>{message.content}</p>}
     {message.context_count>0&&<><small className="muted">已附带 {message.context_count} 项上下文</small>{message.context&&[message.context.selected_text,message.context.error,message.context.code].some(Boolean)&&<details className="ai-history-context"><summary>查看附加内容</summary>{([["selected_text","选中文本"],["error","报错"],["code","代码"]] as const).map(([key,label])=>message.context[key]&&<div key={key}><small>{label}</small><pre>{message.context[key]}</pre></div>)}</details>}</>}
     {message.sources?.length>0&&<div className="ai-sources">参考：{message.sources.map((source:any,sourceIndex:number)=><span key={(source.source_id||source.faq_id||source.item_id||source.assessment_id||'source')+'-'+sourceIndex}><strong>{source.title}</strong>{source.location&&<> · {source.location}</>}{source.excerpt&&<small className="muted">{source.excerpt}</small>}</span>)}</div>}
    </div>)}
    {busy&&messages.at(-1)?.role==='assistant'&&messages.at(-1)?.content
     ?<p className="ai-thinking-status muted" role="status">正在回答…</p>
     :<ThinkingStatus active={busy}/>}

   </div>
   {classId&&<div className="ai-compose">
    <ErrorMessage message={error}/>
    {classId&&availabilityError&&<div className="ai-availability-error"><ErrorMessage message={availabilityError}/><button type="button" className="secondary" onClick={()=>setCheckRevision(n=>n+1)}>重新连接助教</button></div>}
    {classId&&!available&&!availabilityError&&<p className="muted">{available===null?'正在连接助教…':!enabled?'教师已暂停本教学班的 AI 助教。':configured?'考试作答期间暂停 AI 辅导。':'机构尚未配置 AI 服务。'}</p>}
    {ready&&<>
    {showContext&&<div className="ai-context" aria-label="附加内容">
     <label>选中文本<textarea rows={3} maxLength={8000} value={selectedText} disabled={!canAsk||busy} onChange={e=>setSelectedText(e.target.value)} placeholder="可通过“附带选中文本”自动填入，也可以手动粘贴。"/></label>
     <label>报错信息<textarea rows={3} maxLength={12000} value={errorText} disabled={!canAsk||busy} onChange={e=>setErrorText(e.target.value)} placeholder="粘贴编译错误、运行错误或其他提示。"/></label>
     <div className="ai-code-context"><div className="section-actions"><strong>我的代码</strong><small className={codeText.length>30000?'error':'muted'}>{codeText.length} / 30000</small></div><CodeEditor label="我的代码" history={makeCodeHistory('ai',conversation?userId:undefined,
      [classId,itemId?'course:'+itemId:assessmentId?'assessment:'+assessmentId:'class',conversation??'temporary'],
      {files:[{name:'代码片段.txt',content:''}]},'清空当前附加代码，不发送任何内容')} value={codeText} onChange={setCodeText} height={320} readOnly={!canAsk||busy}/></div>
    </div>}
    <form className="ai-prompt" onSubmit={e=>{e.preventDefault();void send();}}>
     <textarea ref={question} aria-label="向 AI 提问" rows={2} maxLength={8000} value={text} disabled={!canAsk||busy} onChange={e=>setText(e.target.value)} placeholder="有什么想问的？" onKeyDown={e=>{
      if(e.key==='Enter'&&!mobile&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229){e.preventDefault();e.currentTarget.form?.requestSubmit();}
     }}/>
     <div className="ai-toolbar">

     <button type="button" className="ai-tool" aria-label="附带选中文本" title="附带选中文本" disabled={!canAsk||busy} onPointerDown={()=>{const selection=window.getSelection();if(selection?.anchorNode&&!windowRef.current?.contains(selection.anchorNode)){const value=selection.toString().trim();if(value)capturedSelection.current=value;}}} onClick={captureSelection}><Quote size={17}/></button>
     <button type="button" className="ai-tool" aria-expanded={showContext} aria-label={showContext?'收起附加内容':'附加报错或代码'} title="附加选文、报错或代码" disabled={!canAsk||busy} onClick={()=>setShowContext(value=>!value)}><Paperclip size={18}/>{attachmentCount>0&&<b>{attachmentCount}</b>}</button>

      {effortOptions&&effortOptions.length>1&&<EffortPicker value={selectedEffort} options={effortOptions} onChange={setEffort} disabled={!canAsk||busy}/>}
      <button type="submit" aria-label="发送问题" title="发送问题" disabled={!canAsk||busy||!text.trim()||codeText.length>30000}><ArrowUp size={20}/></button>
     </div>
    </form>
    {!mobile&&<small className="ai-hint">Enter 发送 · Shift + Enter 换行</small>}
    </>}
   </div>}
   </>}
  </section>}
  {!open&&(entry?createPortal(launch,entry):launch)}
 </div>;
}
