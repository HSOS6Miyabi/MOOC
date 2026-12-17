import {useEffect,useRef,useState} from 'react';
import type {PDFDocumentProxy} from 'pdfjs-dist';
import {PdfTextCache} from '../lib/pdfTextCache';
import {pdfCanvasSize} from '../lib/pdfCanvas';
import workerURL from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {ErrorMessage} from './ui';
import './pdf-viewer.css';

type SearchMatch={page:number;excerpt:string};
const pageTexts=new WeakMap<PDFDocumentProxy,PdfTextCache>();
function readPageText(pdf:PDFDocumentProxy,page:number){
 let cache=pageTexts.get(pdf);
 if(!cache){cache=new PdfTextCache();pageTexts.set(pdf,cache);}
 return cache.read(page,async()=>{
  const document=await pdf.getPage(page);
  const content=await document.getTextContent();
  return content.items.map((item:any)=>item.str||'').join(' ');
 });
}

function Sheet({pdf,number,width,zoom,active,retry,onError}:{pdf:PDFDocumentProxy;number:number;width:number;zoom:number;active:boolean;retry:number;onError:(message:string)=>void}){
 const canvas=useRef<HTMLCanvasElement>(null);
 const [ratio,setRatio]=useState<number>();
 useEffect(()=>{
  const element=canvas.current;
  if(!element||!active)return;
  let disposed=false,task:ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']>|undefined;
  void pdf.getPage(number).then(async document=>{
   if(disposed)return;
   const original=document.getViewport({scale:1});
   setRatio(original.width/original.height);
   const viewport=document.getViewport({scale:width*zoom/original.width});
   const backing=pdfCanvasSize(viewport.width,viewport.height,devicePixelRatio||1);
   const context=element.getContext('2d');
   if(!context)throw new Error('Canvas unavailable');
   element.width=backing.width;element.height=backing.height;
   task=document.render({canvasContext:context,viewport,transform:backing.transform});
   await task.promise;
  }).catch(()=>{if(!disposed)onError('第 '+number+' 页加载失败，请重试。');});
  return()=>{disposed=true;task?.cancel();element.width=0;element.height=0;};
 },[pdf,number,width,zoom,active,retry,onError]);
 return <div className="pdf-sheet" style={{width:width*zoom,aspectRatio:ratio}}>
  {active&&<canvas ref={canvas} aria-label={`第 ${number} 页`}/>}
 </div>;
}

export default function PdfViewer({url,title}:{url:string;title:string}){
 const scroll=useRef<HTMLDivElement>(null),container=useRef<HTMLDivElement>(null),searchVersion=useRef(0);
 const [pdf,setPdf]=useState<PDFDocumentProxy|null>(null),[page,setPage]=useState(1),[width,setWidth]=useState(600),[zoom,setZoom]=useState(1),[error,setError]=useState(''),[loading,setLoading]=useState(true),[text,setText]=useState(''),[textError,setTextError]=useState(false),[documentRetry,setDocumentRetry]=useState(0),[pageRetry,setPageRetry]=useState(0);
 const [aspect,setAspect]=useState(1);
 const [pageField,setPageField]=useState('1'),[searchError,setSearchError]=useState('');
 const [query,setQuery]=useState(''),[matches,setMatches]=useState<SearchMatch[]>([]),[searching,setSearching]=useState(false),[searchProgress,setSearchProgress]=useState(0),[searched,setSearched]=useState(false);

 useEffect(()=>{
  let disposed=false,task:any;
  searchVersion.current++;
  setPdf(null);setError('');setPage(1);setPageField('1');setText('');setTextError(false);setLoading(true);setQuery('');setSearchError('');setMatches([]);setSearched(false);setSearching(false);setSearchProgress(0);
  void import('pdfjs-dist').then(async api=>{
   if(disposed)return;
   api.GlobalWorkerOptions.workerSrc=workerURL;
   const load=async (source:string)=>{task=api.getDocument({url:source,withCredentials:false,isEvalSupported:false});return await task.promise as PDFDocumentProxy;};
   let document:PDFDocumentProxy;
   try{document=await load(url);}catch(error){if(disposed||!url.startsWith('/api/v1/assets/')||url.includes('proxy=1'))throw error;await task?.destroy();if(disposed)return;document=await load(url+(url.includes('?')?'&':'?')+'proxy=1');}
   if(disposed)return;
   const first=(await document.getPage(1)).getViewport({scale:1});
   if(!disposed){setAspect(first.width/first.height);setPdf(document);setLoading(false);}
  }).catch(()=>{if(!disposed){setError('文档预览加载失败，请稍后重试。');setLoading(false);}});
  return()=>{disposed=true;searchVersion.current++;void task?.destroy();};
 },[url,documentRetry]);

 useEffect(()=>{
  if(!container.current)return;
  const observer=new ResizeObserver(entries=>setWidth(Math.max(200,entries[0].contentRect.width-24)));
  observer.observe(container.current);
  return()=>observer.disconnect();
 },[]);

 function navigatePage(next:number){
  setPage(next);setPageField(String(next));
  const box=scroll.current,sheet=box?.children[next-1] as HTMLElement|undefined;
  if(box&&sheet)box.scrollTop=sheet.offsetTop-12;
 }
 useEffect(()=>{
  if(!pdf)return;
  let disposed=false;
  setText('');setTextError(false);
  void readPageText(pdf,page).then(value=>{if(!disposed)setText(value);})
   .catch(()=>{if(!disposed)setTextError(true);});
  return()=>{disposed=true;};
 },[pdf,page,pageRetry]);
 useEffect(()=>{
  if(pdf)navigatePage(page);
 },[pdf,width,zoom]);
 function trackScroll(){
  const box=scroll.current;
  if(!box||!pdf)return;
  const atEnd=box.scrollTop>0&&box.scrollTop+box.clientHeight>=box.scrollHeight-1;
  const marker=atEnd?box.scrollHeight:box.scrollTop+Math.min(box.clientHeight/2,box.clientWidth*zoom/aspect/2);
  let low=0,high=box.children.length-1;
  while(low<high){
   const mid=Math.ceil((low+high)/2);
   if((box.children[mid] as HTMLElement).offsetTop<=marker)low=mid;
   else high=mid-1;
  }
  if(low+1!==page){setPage(low+1);setPageField(String(low+1));}
 }

 async function searchDocument(){
  if(!pdf||searching||!query.trim())return;
  const token=++searchVersion.current,needle=query.trim().replace(/\s+/g,' ').toLocaleLowerCase();
  setSearching(true);setSearched(false);setMatches([]);setSearchProgress(0);setSearchError('');
  const found:SearchMatch[]=[];
  try{
   for(let index=1;index<=pdf.numPages;index++){
    if(token!==searchVersion.current)return;
    const content=await readPageText(pdf,index);
    if(token!==searchVersion.current)return;
    const pageText=content.replace(/\s+/g,' ').trim();
    const lowered=pageText.toLocaleLowerCase(),position=lowered.indexOf(needle);
    if(position>=0){
     const from=Math.max(0,position-45),to=Math.min(pageText.length,position+needle.length+75);
     found.push({page:index,excerpt:(from>0?'…':'')+pageText.slice(from,to)+(to<pageText.length?'…':'')});
    }
    setSearchProgress(Math.ceil(index/pdf.numPages*100));
   }
   if(token===searchVersion.current){setMatches(found);setSearched(true);}
  }catch{
   if(token===searchVersion.current)setSearchError('文档搜索失败，请稍后重试。');
  }finally{
   if(token===searchVersion.current)setSearching(false);
  }
 }

 return <section className="pdf-viewer" ref={container} aria-label={`${title}文档预览`}>
  <div className="pdf-toolbar"><div className="pdf-pagination">
   <button className="secondary" disabled={!pdf||page<=1} onClick={()=>navigatePage(page-1)}>上一页</button>
   <label>第 <input aria-label="文档页码" type="number" min={1} max={pdf?.numPages||1} step={1} style={{width:`calc(${Math.max(4,String(pdf?.numPages||1).length)}ch + 2rem)`}} disabled={!pdf} value={pageField} onChange={e=>{const raw=e.target.value;setPageField(raw);const n=Number(raw);if(pdf&&Number.isInteger(n)&&n>=1&&n<=pdf.numPages)navigatePage(n);}} onBlur={()=>{const n=Number(pageField);const next=pdf&&pageField.trim()&&Number.isInteger(n)?Math.max(1,Math.min(pdf.numPages,n)):page;navigatePage(next);}} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();e.currentTarget.blur();}}}/> / {pdf?.numPages||'—'} 页</label>
   <button className="secondary" disabled={!pdf||page>=pdf.numPages} onClick={()=>navigatePage(page+1)}>下一页</button></div>
   <select aria-label="文档缩放" value={zoom} onChange={e=>setZoom(Number(e.target.value))}><option value={0.75}>75%</option><option value={1}>适应宽度</option><option value={1.25}>125%</option><option value={1.5}>150%</option></select>
  </div>
  <form className="pdf-search" onSubmit={e=>{e.preventDefault();void searchDocument();}}>
   <label>全文搜索<input type="search" value={query} placeholder="输入关键词" onChange={e=>{searchVersion.current++;setQuery(e.target.value);setSearching(false);setSearched(false);setMatches([]);setSearchProgress(0);setSearchError('');}}/></label>
   <button type="submit" className="secondary" disabled={!pdf||searching||!query.trim()}>{searching?'正在搜索…':'搜索'}</button>
   {searching&&<span className="muted" role="status">已搜索 {Math.ceil(searchProgress)}%</span>}
  </form>
  <ErrorMessage message={searchError}/>
  {searched&&<div className="pdf-search-results" aria-live="polite">{matches.length===0?<p className="muted">未找到匹配内容。</p>:<><p className="muted">找到 {matches.length} 个包含该关键词的页面。</p>{matches.map(match=><button type="button" className="text-button" key={match.page} onClick={()=>navigatePage(match.page)}>第 {match.page} 页 · {match.excerpt}</button>)}</>}</div>}
  <ErrorMessage message={error}/>
  {error&&<button type="button" className="secondary" onClick={()=>{if(pdf){setError('');setPageRetry(n=>n+1);}else setDocumentRetry(n=>n+1);}}>重新加载{pdf?'页面':'文档'}</button>}
  {loading&&<p className="muted" role="status">正在加载文档页面…</p>}
  <div className="pdf-page" ref={scroll} onScroll={trackScroll} style={{['--sheet-ratio' as string]:aspect}}>
   {pdf&&Array.from({length:pdf.numPages},(_,i)=><Sheet key={url+':'+i} pdf={pdf} number={i+1} width={width} zoom={zoom}
    active={Math.abs(i+1-page)<=Math.max(2,Math.ceil(1000*aspect/(width*zoom)))} retry={pageRetry} onError={setError}/>)}
  </div>
  {textError&&<p className="muted" role="status">当前页面无法提取文本，仍可查看文档图像。</p>}
  {text&&<details className="pdf-text"><summary>查看本页文本</summary><p>{text}</p></details>}
 </section>;
}
