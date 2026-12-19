import PlainTextArea from "../components/PlainTextArea";
import {useContext,useEffect,useRef,useState} from 'react';
import {NavigationGuardContext} from '../lib/navigationGuard';
import {BookOpen,FileText,Plus,Search,Upload,ExternalLink} from 'lucide-react';
import {request,type ApiRequestPath} from '../lib/api';
import {Panel,ErrorMessage,Empty,Tabs} from '../components/ui';
import DifySettings from '../components/DifySettings';
import {PageSizeSelect} from '../components/AdminTableTools';
import {usePersistentPageSize} from '../lib/usePersistentPageSize';

type Faq={id:string;question:string;answer:string;keywords:string;published:boolean;updated_at:string};
type FaqDraft=Pick<Faq,'question'|'answer'|'keywords'|'published'>;
type Material={id:string;collection_id:string;title:string;chapter:string;collection_name:string;kind:string;included:boolean;has_text:boolean;has_subtitle:boolean};
type Hit={source_id?:string;item_id?:string;collection_id?:string;faq_id?:string;title:string;location:string;excerpt:string};
type Page<T>={items:T[];has_more:boolean};
const blank=():FaqDraft=>({question:'',answer:'',keywords:'',published:false});

export default function CourseKnowledge({classId,manage,onOpenItem,manageDify=manage,difyReadOnly=false}:{classId:string;manage:boolean;onOpenItem:(collectionId:string,itemId:string)=>Promise<void>;manageDify?:boolean;difyReadOnly?:boolean}){
 const [section,setSection]=useState('faq'),[faq,setFaq]=useState<Faq[]>([]),[publishedCount,setPublishedCount]=useState(0),[total,setTotal]=useState(0),[materials,setMaterials]=useState<Material[]>([]),[difyMode,setDifyMode]=useState<string|null>(null);
 const [filter,setFilter]=useState(''),[applied,setApplied]=useState(''),[offset,setOffset]=useState(0),[more,setMore]=useState(false),[loading,setLoading]=useState(true),[revision,setRevision]=useState(0);
 const [draft,setDraft]=useState<FaqDraft|null>(null),[editing,setEditing]=useState<string|null>(null),[importOpen,setImportOpen]=useState(false),[importText,setImportText]=useState('');
 const [query,setQuery]=useState(''),[searched,setSearched]=useState(false),[hits,setHits]=useState<Hit[]>([]),[difyStatus,setDifyStatus]=useState('');
 const [busy,setBusy]=useState(''),[error,setError]=useState(''),[loadError,setLoadError]=useState(''),[notice,setNotice]=useState('');
 const [faqPageSize,setFaqPageSize]=usePersistentPageSize('course-knowledge-faq',50);
 const [inventoryPageSize,setInventoryPageSize]=usePersistentPageSize('course-knowledge-inventory',50);
 const pageSize=section==='faq'?faqPageSize:inventoryPageSize;
 const editor=useRef<HTMLDivElement>(null),searchGeneration=useRef(0);
 const base='/classes/'+classId;
 const navigation=useContext(NavigationGuardContext);
 const hasDraft=!!draft||(importOpen&&!!importText.trim());
 const canDiscard=()=>!busy&&(!hasDraft||window.confirm('问答有未保存的内容，是否放弃？'));
 useEffect(()=>navigation.register(canDiscard),[navigation,busy,hasDraft]);
 useEffect(()=>{
  if(!hasDraft&&!busy)return;
  const leave=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
  window.addEventListener('beforeunload',leave);
  return()=>window.removeEventListener('beforeunload',leave);
 },[hasDraft,busy]);
 useEffect(()=>{
  if(section!=='faq'&&section!=='inventory')return;
  const controller=new AbortController();
  setLoading(true);setLoadError('');
  const endpoint=(base+(section==='faq'?'/faq':'/knowledge')+'?q='+encodeURIComponent(applied)+'&offset='+offset+'&limit='+pageSize) as ApiRequestPath;
  void request<Page<Faq>&{published_count:number;total:number}&{dify_mode:string|null}>(endpoint,'GET',undefined,controller.signal).then(value=>{
   if(controller.signal.aborted)return;
   if(section==='faq'){setFaq(value.items);setPublishedCount(value.published_count);setTotal(value.total);}
   else{setMaterials(value.items as unknown as Material[]);setDifyMode(value.dify_mode);}
   setMore(value.has_more);if(offset>0&&value.items.length===0)setOffset(v=>Math.max(0,v-pageSize));
  }).catch(e=>{if(!controller.signal.aborted)setLoadError((e as Error).message);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[base,section,applied,offset,pageSize,revision]);
 useEffect(()=>()=>{searchGeneration.current++;},[]);
 function changeSection(value:string){
  if(value===section)return true;
  if(!canDiscard())return false;
  setSection(value);setDraft(null);setEditing(null);setImportOpen(false);setImportText('');setFilter('');setApplied('');setOffset(0);setError('');setLoadError('');setNotice('');setLoading(value==='faq'||value==='inventory');
  return true;
 }
 function begin(item?:Faq){
  if(!canDiscard())return;
  setImportText('');
  setEditing(item?.id||null);setDraft(item?{question:item.question,answer:item.answer,keywords:item.keywords,published:item.published}:blank());setImportOpen(false);setError('');setNotice('');
  requestAnimationFrame(()=>editor.current?.scrollIntoView({behavior:'smooth',block:'start'}));
 }
 async function save(){
  if(!draft||busy)return;
  setBusy('save');setError('');setNotice('');
  try{await request((base+'/faq'+(editing?'/'+editing:'')) as ApiRequestPath,editing?'PATCH':'POST',draft);setDraft(null);setEditing(null);setNotice(draft.published?'问答已发布。':'问答草稿已保存。');setOffset(0);setRevision(v=>v+1);}
  catch(e){setError((e as Error).message);}finally{setBusy('');}
 }
 async function publish(item:Faq){
  if(busy)return;
  setBusy(item.id);setError('');setNotice('');
  try{await request((base+'/faq/'+item.id) as ApiRequestPath,'PATCH',{question:item.question,answer:item.answer,keywords:item.keywords,published:!item.published});setNotice(item.published?'已撤回问答。':'问答已发布。');setRevision(v=>v+1);}
  catch(e){setError((e as Error).message);}finally{setBusy('');}
 }
 async function remove(item:Faq){
  if(busy||!window.confirm('确定将这条问答移入回收站？'))return;
  setBusy(item.id);setError('');setNotice('');
  try{await request((base+'/faq/'+item.id) as ApiRequestPath,'DELETE');if(editing===item.id){setEditing(null);setDraft(null);}setNotice('问答已移入回收站。');setRevision(v=>v+1);}
  catch(e){setError((e as Error).message);}finally{setBusy('');}
 }
 async function importFaq(){
  if(busy)return;
  setBusy('import');setError('');setNotice('');
  try{
   let items:unknown;try{items=JSON.parse(importText);}catch{throw new Error('请输入有效的 JSON 数组。');}
   if(!Array.isArray(items))throw new Error('请输入问答对象组成的 JSON 数组。');
   const result=await request<{count:number}>((base+'/faq/import') as ApiRequestPath,'POST',{items});
   setImportOpen(false);setImportText('');setNotice('已导入 '+result.count+' 条问答草稿，请审核后发布。');setOffset(0);setRevision(v=>v+1);
  }catch(e){setError((e as Error).message);}finally{setBusy('');}
 }
 async function include(item:Material){
  setBusy(item.id);setError('');setNotice('');
  try{await request((base+'/knowledge/items/'+item.id) as ApiRequestPath,'PATCH',{included:!item.included});setNotice(item.included?'资料已移出自动检索范围。':'资料已纳入自动检索范围。');setRevision(v=>v+1);}
  catch(e){setError((e as Error).message);}finally{setBusy('');}
 }
 async function search(){
  if(!query.trim()||busy)return;
  const current=++searchGeneration.current;
  setBusy('search');setSearched(false);setError('');setNotice('');setHits([]);setDifyStatus('');
  try{
   const result=await request<{items:Hit[];dify_status:string}>((base+'/knowledge/search') as ApiRequestPath,'POST',{query:query.trim()});
   if(current===searchGeneration.current){setHits(result.items);setDifyStatus(result.dify_status);setSearched(true);}
  }catch(e){if(current===searchGeneration.current)setError((e as Error).message);}
  finally{if(current===searchGeneration.current)setBusy('');}
 }
 async function openItem(collectionId:string,itemId:string){
  if(!navigation.check())return;
  setBusy(itemId);setError('');
  try{await onOpenItem(collectionId,itemId);}catch(e){setError((e as Error).message);}finally{setBusy('');}
 }
 const filterForm=<form className="knowledge-search" onSubmit={e=>{e.preventDefault();setApplied(filter.trim());setOffset(0);setRevision(v=>v+1);}}><input aria-label={section==='faq'?'搜索问答':'搜索资料清单'} value={filter} maxLength={250} onChange={e=>setFilter(e.target.value)} placeholder={section==='faq'?'搜索问题、关键词或参考答案':'搜索资料名称、集合或章节'}/><button className="secondary" type="submit" disabled={loading||!!busy}><Search size={16}/>搜索</button></form>;
 const pagination=!loadError&&<div className="knowledge-pagination" role="navigation" aria-label={section==='faq'?'高频问答分页':'资料清单分页'}><button type="button" className="secondary" disabled={!offset||loading||!!busy} onClick={()=>setOffset(v=>Math.max(0,v-pageSize))}>上一页</button><span aria-live="polite">第 {Math.floor(offset/pageSize)+1} 页</span><button type="button" className="secondary" disabled={!more||loading||!!busy} onClick={()=>setOffset(v=>v+pageSize)}>下一页</button><PageSizeSelect pageSize={pageSize} disabled={loading||!!busy} onPageSize={size=>{if(section==='faq')setFaqPageSize(size);else setInventoryPageSize(size);setOffset(0);}}/></div>;
 return <div className="course-knowledge">
  <Panel title="课程知识库"><p className="muted">查阅高频问题、检索课程资料，并通过出处定位原始教学内容。</p><Tabs wrap value={section} onChange={changeSection} tabs={[{id:'faq',label:'高频问答'},{id:'search',label:'资料检索'},{id:'inventory',label:'资料清单'},...(manageDify?[{id:'dify',label:'Dify 连接'}]:[])]}/><ErrorMessage message={error}/>{notice&&<p className="notice" role="status">{notice}</p>}
   {section==='faq'&&<>
    {manage&&<div className="knowledge-summary"><div><strong>{publishedCount} / 20</strong><small>已发布高频问题 · 共 {total} 条（含草稿）</small><progress value={Math.min(publishedCount,20)} max={20} aria-label="高频问答建设进度"/></div><div className="knowledge-actions"><button disabled={!!busy} onClick={()=>begin()}><Plus size={16}/>添加问答</button><button className="secondary" disabled={!!busy} onClick={()=>{if(!canDiscard())return;setDraft(null);setEditing(null);setImportText('');setImportOpen(v=>!v);}}><Upload size={16}/>批量导入</button></div></div>}
    {manage&&draft&&<div className="knowledge-editor" ref={editor}><h3>{editing?'编辑高频问答':'新增高频问答'}</h3><form onSubmit={e=>{e.preventDefault();void save();}}>
     <label>高频问题<input aria-label="高频问题" required disabled={!!busy} maxLength={300} value={draft.question} onChange={e=>setDraft({...draft,question:e.target.value})}/></label>
     <PlainTextArea label="参考答案" aria-label="参考答案" rows={6} required disabled={!!busy} maxLength={12000} value={draft.answer} onChange={e=>setDraft({...draft,answer:e.target.value})}/>
     <label>关键词（可选）<input aria-label="问答关键词" disabled={!!busy} maxLength={500} value={draft.keywords} onChange={e=>setDraft({...draft,keywords:e.target.value})} placeholder="例如：循环、终止条件"/></label>
     <label className="checkbox"><input type="checkbox" disabled={!!busy} checked={draft.published} onChange={e=>setDraft({...draft,published:e.target.checked})}/>发布给学生，并纳入 AI 助教检索</label>
     <div className="section-actions"><button type="submit" disabled={!!busy||!draft.question.trim()||!draft.answer.trim()}>保存问答</button><button className="secondary" type="button" disabled={!!busy} onClick={()=>{if(canDiscard()){setDraft(null);setEditing(null);}}}>取消</button></div>
    </form></div>}
    {manage&&importOpen&&<div className="knowledge-editor"><h3>批量导入问答</h3><p className="muted">粘贴 1–100 条 JSON 问答，字段为 question、answer、keywords（可选）。导入后均为草稿。</p><form onSubmit={e=>{e.preventDefault();void importFaq();}}><PlainTextArea label="问答 JSON" aria-label="问答 JSON" rows={6} required disabled={!!busy} value={importText} onChange={e=>setImportText(e.target.value)} placeholder={'[{"question":"什么是循环？","answer":"重复执行一组语句。","keywords":"循环"}]'}/><div className="section-actions"><button type="submit" disabled={!!busy||!importText.trim()}>导入草稿</button><button className="secondary" type="button" onClick={()=>{if(canDiscard()){setImportOpen(false);setImportText('');}}} disabled={!!busy}>取消</button></div></form></div>}
    {filterForm}
    {loading?<p className="muted" role="status">正在读取问答…</p>:loadError?<><ErrorMessage message={loadError}/><button type="button" className="secondary" disabled={!!busy} onClick={()=>setRevision(v=>v+1)}>重新读取问答</button></>:faq.length===0?<Empty>{applied?'没有匹配的问答。':manage?'添加或导入常见问题，审核后发布。':'教师尚未发布高频问答。'}</Empty>:<div className="knowledge-list">{faq.map(item=><article className="knowledge-card" key={item.id}><div className="knowledge-card-heading"><h3>{item.question}</h3>{manage&&<span className={'knowledge-status '+(item.published?'published':'draft')}>{item.published?'已发布':'草稿'}</span>}</div><p className="knowledge-answer">{item.answer}</p>{item.keywords&&<small className="muted">关键词：{item.keywords}</small>}{manage&&<div className="knowledge-actions"><button className="secondary" disabled={!!busy} onClick={()=>begin(item)}>编辑</button><button className="secondary" disabled={!!busy} onClick={()=>void publish(item)}>{item.published?'撤回':'发布'}</button><button className="text-button knowledge-delete" disabled={!!busy} onClick={()=>void remove(item)}>删除</button></div>}</article>)}</div>}
    {pagination}
   </>}
   {section==='search'&&<><h3>检索课程资料与问答</h3><p className="muted">检索本班开放的课程正文、文档文本、视频字幕、已发布问答及已连接的 Dify Dataset 知识库。</p><form className="knowledge-search" onSubmit={e=>{e.preventDefault();void search();}}><input aria-label="资料检索词" value={query} disabled={!!busy} maxLength={250} onChange={e=>{setQuery(e.target.value);setSearched(false);setHits([]);setDifyStatus('');setError('');}} placeholder="输入知识点或问题" required/><button type="submit" disabled={!!busy||!query.trim()}><Search size={16}/>检索资料</button></form>
    {busy==='search'&&<p className="muted" role="status">正在检索课程知识库…</p>}
    {searched&&<div role="status" className="knowledge-search-result"><strong>找到 {hits.length} 条相关资料</strong>{difyStatus==='unavailable'&&<p className="muted">Dify 暂不可用，以下为本地检索结果。</p>}{difyStatus==='chat'&&<p className="muted">Dify 对话应用中的资料可通过 AI 助教问答获取。</p>}{difyStatus==='ok'&&<p className="muted">已检索 Dify 知识库。</p>}</div>}
    {searched&&hits.length===0&&<Empty>没有找到相关内容，请尝试其他关键词。</Empty>}
    <div className="knowledge-list">{hits.map((hit,index)=><article className="knowledge-card" key={(hit.source_id||hit.item_id||hit.faq_id||'hit')+'-'+index}><div className="knowledge-card-heading"><h3>{hit.title||'课程资料'}</h3><FileText size={18}/></div><small className="muted">{hit.location}</small><p className="knowledge-answer">{hit.excerpt||'匹配资料名称。'}</p>{hit.collection_id&&hit.item_id&&<button className="secondary" disabled={!!busy} onClick={()=>void openItem(hit.collection_id!,hit.item_id!)}><ExternalLink size={15}/>查看原资料</button>}{hit.faq_id&&<button className="secondary" disabled={!!busy} onClick={()=>{setSection('faq');setFilter(hit.title);setApplied(hit.title);setOffset(0);setError('');}}>查看完整问答</button>}</article>)}</div>
   </>}
   {section==='inventory'&&<><div className="section-actions"><p className="muted">本班已开放的课程和资料自动同步。{manage?'可单独停用资料的自动检索。':''}</p>{difyMode&&<span className="knowledge-status published">Dify {difyMode==='dataset'?'知识库':'对话应用'}</span>}</div>{filterForm}
    {loading?<p className="muted" role="status">正在读取资料清单…</p>:loadError?<><ErrorMessage message={loadError}/><button type="button" className="secondary" disabled={!!busy} onClick={()=>setRevision(v=>v+1)}>重新读取资料清单</button></>:materials.length===0?<Empty>{applied?'没有匹配的资料。':'暂无已开放资料。'}</Empty>:<div className="knowledge-list">{materials.map(item=><article className="knowledge-card knowledge-material" key={item.id}><BookOpen size={20}/><div><h3>{item.title}</h3><small className="muted">{[item.collection_name,item.chapter].filter(Boolean).join(' · ')}</small><p className="muted">{[item.has_text?'正文或文档文本':'',item.has_subtitle?'视频字幕':''].filter(Boolean).join('、')||'仅资料名称可检索'}</p><span className={'knowledge-status '+(item.included?'published':'draft')}>{item.included?'已纳入检索':'已停用检索'}</span></div><div className="knowledge-actions"><button className="secondary" disabled={!!busy} onClick={()=>void openItem(item.collection_id,item.id)}>查看资料</button>{manage&&<button className="secondary" disabled={!!busy} onClick={()=>void include(item)}>{item.included?'停用检索':'启用检索'}</button>}</div></article>)}</div>}
    {pagination}</>}
   {section==='dify'&&manageDify&&<div className="knowledge-dify"><DifySettings key={classId} classId={classId} readOnly={difyReadOnly}/></div>}
  </Panel>
 </div>;
}
